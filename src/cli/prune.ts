import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { loadConfig } from '../config.js';
import { createGoogleApi } from '../google-sdk.js';
import { lockPath, withLock } from '../lock.js';
import { runPrune, type PruneReport } from '../prune.js';
import { RawCache } from '../raw-cache.js';
import type { GoogleApi } from '../types.js';
import { errorMessage, processIo, type CliIo } from './runtime.js';
import { defaultConfigPath } from './sync.js';

export interface ParsedPruneArguments {
  readonly config: string;
  readonly dryRun: boolean;
  readonly help: boolean;
}

const pruneOptions = {
  config: { type: 'string' },
  'dry-run': { type: 'boolean' },
  help: { short: 'h', type: 'boolean' },
} as const;

/**
 * Parse doppelganger prune command-line arguments.
 */
export function parsePruneArguments(
  args: ReadonlyArray<string>,
): ParsedPruneArguments {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...args],
    options: pruneOptions,
    strict: true,
  });
  if (positionals.length > 0) {
    throw new Error('positional arguments are not supported');
  }
  return {
    config: values.config ?? defaultConfigPath,
    dryRun: values['dry-run'] ?? false,
    help: values.help ?? false,
  };
}

export const pruneCommandHelp = `Usage:
  doppelganger prune [options]

Remove orphaned files: files whose claiming rule has been deleted from the
configuration (renaming a rule counts as deleting it). Sync never removes
these (and never removes files claimed by a remove:"manual" rule), so they
are kept and reported until pruned. Prune deletes their output files, raw
cache entries and state entries. Rules are evaluated against Drive first; if
any rule fails nothing is pruned. An orphan that cannot be removed is
reported and kept for a later run.

To drop only the files a remove:"manual" rule no longer matches while
keeping the rule, set it to remove:"auto", run sync, check that it reported
no problems, then set it back to remove:"manual".

Options:
  --config PATH              Configuration file; defaults to ${defaultConfigPath}
  --dry-run                  List what would be pruned, change nothing
  -h, --help                 Show this help
`;

function renderReport(report: PruneReport): string {
  const lines: Array<string> = [];
  for (const failure of report.ruleFailures) {
    lines.push(`rule ${failure.rule} failed: ${failure.error}`);
  }
  if (report.degraded) {
    lines.push(
      'nothing pruned: a rule failed, so orphans may still be claimed',
    );
  } else if (report.dryRun) {
    const list = report.pruned
      .map(({ entry, fileId }) => {
        const paths =
          entry.paths.length > 0 ? ` (${entry.paths.join(', ')})` : '';
        return `\n  ${fileId}${paths}`;
      })
      .join('');
    lines.push(`would prune:${list === '' ? ' none' : list}`);
  } else {
    lines.push(`pruned ${report.pruned.length}`);
    for (const path of report.removedPaths) {
      lines.push(`removed: ${path}`);
    }
  }
  for (const problem of report.problems) {
    lines.push(`problem: ${problem.title}: ${problem.error}`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Run doppelganger prune and return a process exit code.
 */
export async function runPruneCommand(
  args: ReadonlyArray<string>,
  io: CliIo = processIo,
  _environment: NodeJS.ProcessEnv = process.env,
  workingDirectory = process.cwd(),
  createApi: () => GoogleApi | Promise<GoogleApi> = createGoogleApi,
): Promise<number> {
  try {
    const parsed = parsePruneArguments(args);
    if (parsed.help) {
      io.stdout(pruneCommandHelp);
      return 0;
    }
    const config = await loadConfig(parsed.config, workingDirectory);
    const run = async (): Promise<PruneReport> =>
      runPrune({
        api: await createApi(),
        config,
        dryRun: parsed.dryRun,
        log: line => {
          io.stderr(`${line}\n`);
        },
        now: new Date(),
        rawCache: new RawCache(join(workingDirectory, 'cache', 'raw')),
        workingDirectory,
      });
    // A dry run changes nothing, so it may overlap a real run.
    const report = parsed.dryRun
      ? await run()
      : await withLock(lockPath(workingDirectory), run);
    io.stdout(renderReport(report));
    return report.problems.length > 0 || report.degraded ? 1 : 0;
  } catch (error) {
    io.stderr(`doppelganger prune: ${errorMessage(error)}\n`);
    return 1;
  }
}
