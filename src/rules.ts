import { errorMessage } from './cli/runtime.js';
import { goneStatusOf } from './google-client.js';
import type { DriveFileMeta, GoogleApi, Rule, SyncState } from './types.js';

export interface RuleEvaluation {
  /** fileId to the names of the rules that currently claim it. */
  readonly claims: ReadonlyMap<string, ReadonlySet<string>>;
  /** Listing metadata for claimed files, when a query returned it. */
  readonly metas: ReadonlyMap<string, DriveFileMeta>;
  /** Files an ids rule named that are gone from Drive. */
  readonly gone: ReadonlyMap<string, 'forbidden' | 'notfound'>;
  /** Rules whose queries failed; a non-empty list degrades the run. */
  readonly failures: ReadonlyArray<{
    readonly error: string;
    readonly rule: string;
  }>;
}

const folderMime = 'application/vnd.google-apps.folder';

function escapeQueryValue(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
}

async function selectFiles(
  api: GoogleApi,
  rule: Rule,
  now: Date,
  gone: Map<string, 'forbidden' | 'notfound'>,
): Promise<ReadonlyArray<DriveFileMeta>> {
  const select = rule.select;
  if ('accessedWithinDays' in select) {
    const cutoff = new Date(
      now.getTime() - select.accessedWithinDays * 24 * 60 * 60 * 1000,
    ).toISOString();
    return api.listFiles(
      `viewedByMeTime > '${cutoff}' and trashed = false`,
      undefined,
    );
  }
  if ('fullText' in select) {
    return api.listFiles(
      `fullText contains '${escapeQueryValue(select.fullText)}' and trashed = false`,
      undefined,
    );
  }
  if ('drive' in select) {
    return api.listFiles('trashed = false', select.drive);
  }
  if ('folder' in select) {
    const files: Array<DriveFileMeta> = [];
    const queue = [select.folder];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const folderId = queue.shift() as string;
      if (visited.has(folderId)) {
        continue;
      }
      visited.add(folderId);
      const children = await api.listFiles(
        `'${escapeQueryValue(folderId)}' in parents and trashed = false`,
        undefined,
      );
      for (const child of children) {
        if (child.mimeType === folderMime) {
          queue.push(child.id);
        } else {
          files.push(child);
        }
      }
    }
    return files;
  }

  const files: Array<DriveFileMeta> = [];
  for (const id of select.ids) {
    try {
      files.push(await api.getFile(id));
    } catch (error) {
      // Only per-file failures mean the file is gone. An account-level 403
      // (such as a token without the Drive scope) fails the rule instead,
      // which degrades the run and blocks every removal.
      const status = goneStatusOf(error);
      if (status == null) {
        throw error;
      }
      gone.set(id, status);
    }
  }
  return files;
}

/**
 * Run every rule's Drive selection and merge the results into per-file
 * claims. Files previously claimed by a remove:"manual" rule keep that
 * claim even when the rule's query no longer matches them; that is what
 * "remove only manually" means. A rule whose query throws is recorded as
 * a failure and degrades the run (no removals), but other rules still
 * evaluate.
 */
export async function evaluateRules(
  api: GoogleApi,
  rules: ReadonlyArray<Rule>,
  state: SyncState,
  now: Date,
): Promise<RuleEvaluation> {
  const claims = new Map<string, Set<string>>();
  const metas = new Map<string, DriveFileMeta>();
  const gone = new Map<string, 'forbidden' | 'notfound'>();
  const failures: Array<{ error: string; rule: string }> = [];

  const claim = (fileId: string, ruleName: string): void => {
    const set = claims.get(fileId) ?? new Set<string>();
    set.add(ruleName);
    claims.set(fileId, set);
  };

  for (const rule of rules) {
    try {
      for (const file of await selectFiles(api, rule, now, gone)) {
        claim(file.id, rule.name);
        metas.set(file.id, file);
      }
    } catch (error) {
      failures.push({ error: errorMessage(error), rule: rule.name });
    }
  }

  const manualRules = new Set(
    rules.filter(rule => rule.remove === 'manual').map(rule => rule.name),
  );
  for (const [fileId, entry] of Object.entries(state.files)) {
    for (const ruleName of entry.rules) {
      if (manualRules.has(ruleName)) {
        claim(fileId, ruleName);
      }
    }
  }

  return { claims, failures, gone, metas };
}
