import { mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { errorMessage } from './cli/runtime.js';
import { renderCsv } from './csv.js';
import { renderFrontmatter } from './frontmatter.js';
import { ApiError } from './google-client.js';
import { rewriteLinks } from './links.js';
import {
  DrivePathResolver,
  assertInsideRoot,
  docLocalPaths,
  sheetLocalPaths,
  type LocalTarget,
} from './paths.js';
import type { RawCache, RawFileMeta, RawTabContent } from './raw-cache.js';
import { evaluateRules } from './rules.js';
import { loadState, saveState } from './state.js';
import { transformDocMarkdown, transformHeadings } from './transform.js';
import type {
  Config,
  CorpusDocTab,
  CorpusEntry,
  DriveFileMeta,
  FileEntry,
  FileStatus,
  GoogleApi,
  Rule,
  SyncState,
} from './types.js';

const docMime = 'application/vnd.google-apps.document';
const sheetMime = 'application/vnd.google-apps.spreadsheet';

export interface SyncOptions {
  readonly api: GoogleApi;
  readonly config: Config;
  readonly dryRun?: boolean;
  readonly force?: boolean;
  readonly log?: (line: string) => void;
  readonly now: Date;
  readonly rawCache: RawCache;
  readonly workingDirectory: string;
}

export interface SyncProblem {
  readonly error: string;
  readonly fileId: string;
  readonly title: string;
}

export interface SyncReport {
  readonly cached: number;
  readonly degraded: boolean;
  readonly dryRun?: {
    readonly wouldFetch: ReadonlyArray<string>;
    readonly wouldRemove: ReadonlyArray<string>;
  };
  readonly fetched: number;
  readonly orphaned: ReadonlyArray<string>;
  readonly problems: ReadonlyArray<SyncProblem>;
  readonly removedPaths: ReadonlyArray<string>;
  readonly ruleFailures: ReadonlyArray<{
    readonly error: string;
    readonly rule: string;
  }>;
  readonly skipped: ReadonlyArray<{
    readonly fileId: string;
    readonly mimeType: string;
    readonly title: string;
  }>;
  /** Sheet tabs absent from the output because they exceed maxSheetRows. */
  readonly skippedTabs: ReadonlyArray<{
    readonly fileId: string;
    readonly tabs: ReadonlyArray<string>;
    readonly title: string;
  }>;
  readonly stateChanged: boolean;
  readonly unchanged: number;
  readonly written: number;
}

type GoneStatus = 'trashed' | 'forbidden' | 'notfound';

interface ProcessedFile {
  readonly fileId: string;
  readonly entry: FileEntry;
  /** Present when output files should be derived from the raw cache. */
  readonly raw?: RawFileMeta;
  readonly gone?: GoneStatus;
}

function repoRelative(workingDirectory: string, absolute: string): string {
  return relative(workingDirectory, absolute).split(sep).join('/');
}

function goneStatusOf(error: unknown): GoneStatus | undefined {
  if (error instanceof ApiError) {
    if (error.status === 403) {
      return 'forbidden';
    }
    if (error.status === 404) {
      return 'notfound';
    }
  }
  return undefined;
}

/**
 * A cached fetch is reusable when Drive's modifiedTime matches and, for
 * spreadsheets, the row limit that selected the cached tab set is still
 * in force; a changed limit alters which tabs belong in the output.
 */
function cacheHit(
  cached: RawFileMeta | undefined,
  meta: DriveFileMeta,
  maxSheetRows: number,
): cached is RawFileMeta {
  return (
    cached != null &&
    cached.modifiedTime === meta.modifiedTime &&
    (cached.kind !== 'spreadsheet' || cached.maxSheetRows === maxSheetRows)
  );
}

async function writeIfChanged(path: string, content: string): Promise<boolean> {
  try {
    if ((await readFile(path, 'utf8')) === content) {
      return false;
    }
  } catch {
    // Missing file: fall through to the write.
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
  return true;
}

/**
 * Delete one owned output file, then remove any directories it leaves empty
 * up to (but not including) the output root.
 */
export async function removePath(
  workingDirectory: string,
  outputRoot: string,
  relPath: string,
): Promise<void> {
  const absolute = resolve(workingDirectory, relPath);
  assertInsideRoot(outputRoot, absolute);
  await rm(absolute, { force: true });
  // Prune now-empty directories up to the output root.
  let dir = dirname(absolute);
  while (resolve(dir) !== resolve(outputRoot)) {
    try {
      await rmdir(dir);
    } catch {
      break;
    }
    dir = dirname(dir);
  }
}

/**
 * Split the state entries that no current rule claims. Entries whose prior
 * rules are all known auto rules are removable by sync; the rest are
 * orphaned: kept, reported, and removable only by prune. A known manual
 * rule would have sticky-claimed the entry, so an unclaimed non-removable
 * entry always has a rule that left the config.
 */
export function classifyUnclaimed(
  state: SyncState,
  claims: ReadonlyMap<string, ReadonlySet<string>>,
  rules: ReadonlyArray<Rule>,
): {
  readonly orphaned: ReadonlyArray<string>;
  readonly unclaimedRemovable: ReadonlyArray<string>;
} {
  const knownAutoRules = new Set(
    rules.filter(rule => rule.remove === 'auto').map(rule => rule.name),
  );
  const unclaimedRemovable: Array<string> = [];
  const orphaned: Array<string> = [];
  for (const [fileId, entry] of Object.entries(state.files)) {
    if (claims.has(fileId)) {
      continue;
    }
    if (entry.rules.every(rule => knownAutoRules.has(rule))) {
      unclaimedRemovable.push(fileId);
    } else {
      orphaned.push(fileId);
    }
  }
  return { orphaned, unclaimedRemovable };
}

/**
 * One-way sync of the configured Drive selection into the output tree. See
 * docs/spec.md; the phases are select, fetch raw, build corpus, derive
 * output (pure), write-if-changed, remove, persist.
 */
export async function runSync(options: SyncOptions): Promise<SyncReport> {
  const { api, config, now, rawCache, workingDirectory } = options;
  const log = options.log ?? ((): void => {});
  const state = await loadState(config.statePath);
  const evaluation = await evaluateRules(api, config.rules, state, now);
  const degraded = evaluation.failures.length > 0;
  const desired = [...evaluation.claims.keys()].sort();

  const { orphaned, unclaimedRemovable } = classifyUnclaimed(
    state,
    evaluation.claims,
    config.rules,
  );

  if (options.dryRun === true) {
    const dryProblems: Array<SyncProblem> = [];
    const wouldFetch: Array<string> = [];
    const goneDesired: Array<string> = [];
    let dryTransientFailure = false;
    for (const fileId of desired) {
      let meta = evaluation.metas.get(fileId);
      if (meta == null) {
        // Sticky manual claims lack listing metadata; look the file up the
        // way a real sync would, so staleness and gone-ness surface here.
        const sticky = state.files[fileId] as FileEntry;
        try {
          meta = await api.getFile(fileId);
        } catch (error) {
          if (goneStatusOf(error) == null) {
            dryTransientFailure = true;
            dryProblems.push({
              error: errorMessage(error),
              fileId,
              title: sticky.title,
            });
          } else {
            goneDesired.push(fileId);
          }
          continue;
        }
      }
      if (meta.trashed) {
        if (state.files[fileId] != null) {
          goneDesired.push(fileId);
        }
        continue;
      }
      if (meta.mimeType !== docMime && meta.mimeType !== sheetMime) {
        continue;
      }
      const cached = await rawCache.read(fileId);
      if (
        options.force === true ||
        !cacheHit(cached, meta, config.maxSheetRows)
      ) {
        wouldFetch.push(fileId);
      }
    }
    // A real sync suppresses every removal on a degraded run or after a
    // transient failure, so a dry run must not claim them either.
    const wouldRemove =
      degraded || dryTransientFailure
        ? []
        : [
            ...new Set([
              ...unclaimedRemovable,
              ...goneDesired,
              ...[...evaluation.gone.keys()].filter(
                fileId => state.files[fileId] != null,
              ),
            ]),
          ].sort();
    return {
      cached: 0,
      degraded,
      dryRun: { wouldFetch, wouldRemove },
      fetched: 0,
      orphaned,
      problems: dryProblems,
      removedPaths: [],
      ruleFailures: evaluation.failures,
      skipped: [],
      skippedTabs: [],
      stateChanged: false,
      unchanged: 0,
      written: 0,
    };
  }

  const resolver = new DrivePathResolver(async id => api.getFolder(id));
  const problems: Array<SyncProblem> = [];
  const skipped: Array<{ fileId: string; mimeType: string; title: string }> =
    [];
  const skippedTabs: Array<{
    fileId: string;
    tabs: ReadonlyArray<string>;
    title: string;
  }> = [];
  const processed: Array<ProcessedFile> = [];
  let transientFailure = false;
  let fetched = 0;
  let cachedCount = 0;

  const fetchDoc = async (
    fileId: string,
    meta: DriveFileMeta,
    drivePath: string,
  ): Promise<RawFileMeta> => {
    const tabs = await api.getDocumentTabs(fileId);
    const contents: Array<RawTabContent> = [];
    for (const tab of tabs) {
      contents.push({
        content: await api.exportDocTab(fileId, tab.tabId),
        ext: 'md',
        tabId: tab.tabId,
      });
    }
    const raw: RawFileMeta = {
      drivePath,
      kind: 'document',
      modifiedTime: meta.modifiedTime,
      owners: meta.owners,
      skippedTabs: [],
      tabs,
      title: meta.name,
      url: meta.webViewLink,
    };
    await rawCache.write(fileId, raw, contents);
    return raw;
  };

  const fetchSheet = async (
    fileId: string,
    meta: DriveFileMeta,
    drivePath: string,
  ): Promise<RawFileMeta> => {
    const allTabs = await api.getSheetTabs(fileId);
    const oversized = allTabs
      .filter(
        tab => config.maxSheetRows > 0 && tab.rowCount > config.maxSheetRows,
      )
      .map(tab => tab.title);
    const wanted = allTabs.filter(tab => !oversized.includes(tab.title));
    const values = await api.batchGetValues(
      fileId,
      wanted.map(tab => tab.title),
    );
    const contents: Array<RawTabContent> = wanted.map((tab, index) => ({
      content: renderCsv(values[index] ?? []),
      ext: 'csv',
      tabId: tab.gid,
    }));
    const raw: RawFileMeta = {
      drivePath,
      kind: 'spreadsheet',
      maxSheetRows: config.maxSheetRows,
      modifiedTime: meta.modifiedTime,
      owners: meta.owners,
      skippedTabs: oversized,
      tabs: wanted.map(tab => ({
        headings: {},
        tabId: tab.gid,
        title: tab.title,
      })),
      title: meta.name,
      url: meta.webViewLink,
    };
    await rawCache.write(fileId, raw, contents);
    return raw;
  };

  for (const fileId of desired) {
    const rules = [
      ...(evaluation.claims.get(fileId) as ReadonlySet<string>),
    ].sort();
    const prev = state.files[fileId];
    let meta = evaluation.metas.get(fileId);
    if (meta == null) {
      // Only sticky manual claims lack listing metadata, and sticky claims
      // come from the state file, so a prior entry always exists here.
      const sticky = state.files[fileId] as FileEntry;
      try {
        meta = await api.getFile(fileId);
      } catch (error) {
        const gone = goneStatusOf(error);
        if (gone == null) {
          transientFailure = true;
          problems.push({
            error: errorMessage(error),
            fileId,
            title: sticky.title,
          });
          processed.push({
            entry: { ...sticky, rules, status: 'exportfail' },
            fileId,
          });
        } else {
          processed.push({
            entry: { ...sticky, rules, status: gone },
            fileId,
            gone,
          });
        }
        continue;
      }
    }
    if (meta.trashed) {
      if (prev != null) {
        processed.push({
          entry: { ...prev, rules, status: 'trashed' },
          fileId,
          gone: 'trashed',
        });
      }
      continue;
    }

    const kind =
      meta.mimeType === docMime
        ? 'document'
        : meta.mimeType === sheetMime
          ? 'spreadsheet'
          : 'other';
    if (kind === 'other') {
      skipped.push({ fileId, mimeType: meta.mimeType, title: meta.name });
      log(`skipping ${meta.name} (${meta.mimeType})`);
      processed.push({
        entry: {
          drivePath: '',
          kind,
          modifiedTime: meta.modifiedTime,
          paths: [],
          rules,
          status: 'skipped',
          title: meta.name,
          url: meta.webViewLink,
        },
        fileId,
      });
      continue;
    }

    // A failed folder lookup must not fall back to a shorter drive path:
    // that would relocate the output and delete the old paths as a
    // migration, bypassing the no-removals-on-error guard.
    let drivePath: string;
    try {
      drivePath = await resolver.pathFor(meta.parents);
    } catch (error) {
      transientFailure = true;
      problems.push({ error: errorMessage(error), fileId, title: meta.name });
      if (prev != null) {
        processed.push({
          entry: { ...prev, rules, status: 'exportfail' },
          fileId,
        });
      }
      continue;
    }
    const cached = await rawCache.read(fileId);
    let raw: RawFileMeta;
    let status: FileStatus = 'ok';
    if (options.force !== true && cacheHit(cached, meta, config.maxSheetRows)) {
      raw = { ...cached, drivePath };
      cachedCount += 1;
    } else {
      try {
        raw =
          kind === 'document'
            ? await fetchDoc(fileId, meta, drivePath)
            : await fetchSheet(fileId, meta, drivePath);
        fetched += 1;
      } catch (error) {
        const gone = goneStatusOf(error);
        if (gone != null) {
          if (prev != null) {
            processed.push({
              entry: { ...prev, rules, status: gone },
              fileId,
              gone,
            });
          }
          continue;
        }
        transientFailure = true;
        problems.push({ error: errorMessage(error), fileId, title: meta.name });
        if (cached == null) {
          if (prev != null) {
            processed.push({
              entry: { ...prev, rules, status: 'exportfail' },
              fileId,
            });
          }
          continue;
        }
        // Stale cache: derive output from it so links elsewhere stay local.
        raw = { ...cached, drivePath };
        status = 'exportfail';
      }
    }

    // Report absent oversized tabs on every run, not just at fetch time:
    // the output is missing them whether or not the cache was hit.
    if (raw.skippedTabs.length > 0) {
      skippedTabs.push({ fileId, tabs: raw.skippedTabs, title: raw.title });
      for (const tab of raw.skippedTabs) {
        log(`skipping ${raw.title} tab ${tab} (over maxSheetRows)`);
      }
    }

    processed.push({
      entry: {
        drivePath,
        kind,
        modifiedTime: meta.modifiedTime,
        paths: [],
        rules,
        status,
        title: raw.title,
        url: raw.url,
      },
      fileId,
      raw,
    });
  }

  // Corpus: every desired file with raw content, so link rewriting sees the
  // whole sync set regardless of what was fetched this run.
  const corpus = new Map<string, CorpusEntry>();
  const targetsByFile = new Map<string, ReadonlyArray<LocalTarget>>();
  for (const file of processed) {
    if (file.raw == null || file.gone != null) {
      continue;
    }
    const raw = file.raw;
    const targets =
      raw.kind === 'document'
        ? docLocalPaths(raw.drivePath, raw.title, file.fileId, raw.tabs)
        : sheetLocalPaths(raw.drivePath, raw.title, file.fileId, raw.tabs);
    targetsByFile.set(file.fileId, targets);
    const corpusTabs: Array<CorpusDocTab> = [];
    for (const [index, tab] of raw.tabs.entries()) {
      const target = targets[index] as LocalTarget;
      // Fragments must match the destination's transformed bytes, so
      // heading text is rewritten against the tab's actual markdown.
      const headings =
        raw.kind === 'document'
          ? transformHeadings(
              await rawCache.readTab(file.fileId, tab.tabId, 'md'),
              tab.headings,
              config.tweaks,
            )
          : tab.headings;
      corpusTabs.push({ headings, path: target.path, tabId: target.tabId });
    }
    corpus.set(file.fileId, { kind: raw.kind, tabs: corpusTabs });
  }

  // Derive and write output, then migrate any paths the file no longer owns.
  let written = 0;
  let unchanged = 0;
  const files: Record<string, FileEntry> = {};
  for (const file of processed) {
    const targets = targetsByFile.get(file.fileId);
    const raw = file.raw;
    if (raw == null || targets == null || file.gone != null) {
      files[file.fileId] = file.entry;
      continue;
    }
    const paths: Array<string> = [];
    for (const [index, tab] of raw.tabs.entries()) {
      const target = targets[index] as LocalTarget;
      const rawContent = await rawCache.readTab(
        file.fileId,
        target.tabId,
        raw.kind === 'document' ? 'md' : 'csv',
      );
      let content: string;
      if (raw.kind === 'document') {
        const transformed = transformDocMarkdown(rawContent, config.tweaks);
        content =
          renderFrontmatter({
            drivePath: raw.drivePath,
            id: file.fileId,
            modified: raw.modifiedTime,
            owners: raw.owners,
            title: raw.title,
            url: raw.url,
            ...(targets.length > 1 ? { tab: tab.title } : {}),
          }) + rewriteLinks(transformed, target.path, corpus, file.fileId);
      } else {
        content = rawContent;
      }
      const absolute = join(config.output, target.path);
      assertInsideRoot(config.output, absolute);
      if (await writeIfChanged(absolute, content)) {
        written += 1;
      } else {
        unchanged += 1;
      }
      paths.push(repoRelative(workingDirectory, absolute));
    }
    for (const stale of state.files[file.fileId]?.paths ?? []) {
      if (!paths.includes(stale)) {
        await removePath(workingDirectory, config.output, stale);
      }
    }
    files[file.fileId] = { ...file.entry, paths };
  }

  // Removals: gone-from-Drive entries and unclaimed auto-rule entries, but
  // never when this run is degraded or hit a transient error.
  const removalsAllowed = !degraded && !transientFailure;
  const removedPaths: Array<string> = [];
  const removeEntry = async (
    fileId: string,
    entry: FileEntry,
  ): Promise<void> => {
    for (const path of entry.paths) {
      await removePath(workingDirectory, config.output, path);
      removedPaths.push(path);
      log(`removed ${path}`);
    }
    await rawCache.remove(fileId);
  };

  for (const file of processed) {
    if (file.gone == null) {
      continue;
    }
    if (removalsAllowed) {
      await removeEntry(file.fileId, file.entry);
      delete files[file.fileId];
    } else {
      files[file.fileId] = file.entry;
    }
  }

  for (const [fileId, entry] of Object.entries(state.files)) {
    if (evaluation.claims.has(fileId)) {
      continue;
    }
    const gone = evaluation.gone.get(fileId);
    const removable = gone != null || unclaimedRemovable.includes(fileId);
    if (removable && removalsAllowed) {
      await removeEntry(fileId, entry);
    } else if (gone != null) {
      files[fileId] = { ...entry, status: gone };
    } else {
      files[fileId] = entry;
    }
  }

  const newState: SyncState = { files, version: 1 };
  const stateChanged = await saveState(config.statePath, newState);

  for (const problem of problems) {
    log(`problem: ${problem.title}: ${problem.error}`);
  }

  return {
    cached: cachedCount,
    degraded,
    fetched,
    orphaned,
    problems,
    removedPaths,
    ruleFailures: evaluation.failures,
    skipped,
    skippedTabs,
    stateChanged,
    unchanged,
    written,
  };
}
