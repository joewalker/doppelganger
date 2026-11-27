#!/usr/bin/env node

import { help } from '../cli/help.js';
import { runPruneCommand } from '../cli/prune.js';
import { processIo } from '../cli/runtime.js';
import { runStatusCommand } from '../cli/status.js';
import { runSyncCommand } from '../cli/sync.js';

const dispatcherHelp = `Usage:
  doppelganger sync [options]
  doppelganger status [options]
  doppelganger prune [options]
  doppelganger help
`;

const [command, ...args] = process.argv.slice(2);
if (command == null || command === '--help' || command === '-h') {
  processIo.stdout(dispatcherHelp);
  process.exitCode = 0;
} else if (command === 'sync') {
  process.exitCode = await runSyncCommand(args);
} else if (command === 'status') {
  process.exitCode = await runStatusCommand(args);
} else if (command === 'prune') {
  process.exitCode = await runPruneCommand(args);
} else if (command === 'help') {
  processIo.stdout(help);
  process.exitCode = 0;
} else {
  processIo.stderr(
    `doppelganger: unknown command ${command}\n\n${dispatcherHelp}`,
  );
  process.exitCode = 1;
}
