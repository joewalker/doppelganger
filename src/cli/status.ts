import { parseArgs } from 'node:util';

import { loadConfig } from '../config.js';
import { loadState } from '../state.js';
import { errorMessage, processIo, type CliIo } from './runtime.js';
import { defaultConfigPath } from './sync.js';

export interface ParsedStatusArguments {
  readonly config: string;
  readonly help: boolean;
}

const statusOptions = {
  config: { type: 'string' },
  help: { short: 'h', type: 'boolean' },
} as const;

/**
 * Parse doppelganger status command-line arguments.
 */
export function parseStatusArguments(
  args: ReadonlyArray<string>,
): ParsedStatusArguments {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...args],
    options: statusOptions,
    strict: true,
  });
  if (positionals.length > 0) {
    throw new Error('positional arguments are not supported');
  }
  return {
    config: values.config ?? defaultConfigPath,
    help: values.help ?? false,
  };
}

export const statusCommandHelp = `Usage:
  doppelganger status [options]

List every tracked file from the committed state without touching the
network: status, kind, title, claiming rules, and local paths.

Options:
  --config PATH              Configuration file; defaults to ${defaultConfigPath}
  -h, --help                 Show this help
`;

function compareStrings(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

/**
 * Run doppelganger status and return a process exit code.
 */
export async function runStatusCommand(
  args: ReadonlyArray<string>,
  io: CliIo = processIo,
  _environment: NodeJS.ProcessEnv = process.env,
  workingDirectory = process.cwd(),
): Promise<number> {
  try {
    const parsed = parseStatusArguments(args);
    if (parsed.help) {
      io.stdout(statusCommandHelp);
      return 0;
    }
    const config = await loadConfig(parsed.config, workingDirectory);
    const state = await loadState(config.statePath);
    const entries = Object.values(state.files).sort((left, right) => {
      return compareStrings(left.title, right.title);
    });
    const lines = entries.map(entry => {
      const rules = entry.rules.join(', ');
      const paths = entry.paths.join(', ');
      return `${entry.status} ${entry.kind} ${entry.title} (rules: ${rules}) ${paths}`.trimEnd();
    });
    lines.push(`${entries.length} files tracked`);
    io.stdout(`${lines.join('\n')}\n`);
    return 0;
  } catch (error) {
    io.stderr(`doppelganger status: ${errorMessage(error)}\n`);
    return 1;
  }
}
