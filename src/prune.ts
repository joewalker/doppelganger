import { errorMessage } from './cli/runtime.js';
import type { RawCache } from './raw-cache.js';
import { evaluateRules } from './rules.js';
import { loadState, saveState } from './state.js';
import { classifyUnclaimed, removePath, type SyncProblem } from './sync.js';
import type { Config, FileEntry, GoogleApi } from './types.js';

export interface PruneOptions {
  readonly api: GoogleApi;
  readonly config: Config;
  readonly dryRun?: boolean;
  readonly log?: (line: string) => void;
  readonly now: Date;
  readonly rawCache: RawCache;
  readonly workingDirectory: string;
}

export interface PruneReport {
  /** True when a rule failed, so nothing was pruned. */
  readonly degraded: boolean;
  readonly dryRun: boolean;
  /**
   * Orphans that could not be removed. Each stays in the state file so a
   * later prune can retry it; the other orphans are still pruned.
   */
  readonly problems: ReadonlyArray<SyncProblem>;
  /** The orphaned entries removed (or, on a dry run, that would be). */
  readonly pruned: ReadonlyArray<{
    readonly entry: FileEntry;
    readonly fileId: string;
  }>;
  readonly removedPaths: ReadonlyArray<string>;
  readonly ruleFailures: ReadonlyArray<{
    readonly error: string;
    readonly rule: string;
  }>;
  readonly stateChanged: boolean;
}

/**
 * Remove every orphaned entry: files whose claiming rule left the config
 * (including remove:"manual" rules, which sync never removes). Their owned
 * output paths, raw cache entry and state entry are deleted. Orphan status
 * depends on what the current rules claim, so rules are re-evaluated first;
 * if any rule fails nothing is pruned, since the failed rule may still
 * claim the file. An orphan that cannot be removed is reported and kept in
 * state, and the state file is still saved for the orphans that were.
 */
export async function runPrune(options: PruneOptions): Promise<PruneReport> {
  const { api, config, now, rawCache, workingDirectory } = options;
  const log = options.log ?? ((): void => {});
  const dryRun = options.dryRun === true;
  const state = await loadState(config.statePath);
  const evaluation = await evaluateRules(api, config.rules, state, now);
  if (evaluation.failures.length > 0) {
    return {
      degraded: true,
      dryRun,
      problems: [],
      pruned: [],
      removedPaths: [],
      ruleFailures: evaluation.failures,
      stateChanged: false,
    };
  }

  const { orphaned } = classifyUnclaimed(
    state,
    evaluation.claims,
    config.rules,
  );
  const orphans = [...orphaned].sort().map(fileId => ({
    entry: state.files[fileId] as FileEntry,
    fileId,
  }));
  if (dryRun) {
    return {
      degraded: false,
      dryRun,
      problems: [],
      pruned: orphans,
      removedPaths: [],
      ruleFailures: [],
      stateChanged: false,
    };
  }

  // Each orphan is removed on its own. One that fails (for example a path
  // recorded under an earlier output root) keeps its whole state entry so a
  // later prune can retry it; removal tolerates already-missing files, so
  // any paths it did delete are harmless to list again.
  const problems: Array<SyncProblem> = [];
  const pruned: Array<{ entry: FileEntry; fileId: string }> = [];
  const removedPaths: Array<string> = [];
  const files = { ...state.files };
  for (const orphan of orphans) {
    const { entry, fileId } = orphan;
    try {
      for (const path of entry.paths) {
        await removePath(workingDirectory, config.output, path);
        removedPaths.push(path);
        log(`removed ${path}`);
      }
      await rawCache.remove(fileId);
    } catch (error) {
      const problem = {
        error: errorMessage(error),
        fileId,
        title: entry.title,
      };
      problems.push(problem);
      log(`problem: ${problem.title}: ${problem.error}`);
      continue;
    }
    delete files[fileId];
    pruned.push(orphan);
  }
  // With nothing pruned the state is unchanged, so leave the file alone
  // rather than creating or rewriting it.
  const stateChanged =
    pruned.length > 0 &&
    (await saveState(config.statePath, { files, version: 1 }));
  return {
    degraded: false,
    dryRun,
    problems,
    pruned,
    removedPaths,
    ruleFailures: [],
    stateChanged,
  };
}
