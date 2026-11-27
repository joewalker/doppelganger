import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const commandMocks = vi.hoisted(() => ({
  help: 'combined command help\n',
  runPruneCommand: vi.fn().mockResolvedValue(30),
  runStatusCommand: vi.fn().mockResolvedValue(20),
  runSyncCommand: vi.fn().mockResolvedValue(10),
}));

vi.mock('../cli/help.js', () => ({
  help: commandMocks.help,
}));

vi.mock('../cli/sync.js', () => ({
  runSyncCommand: commandMocks.runSyncCommand,
}));

vi.mock('../cli/prune.js', () => ({
  runPruneCommand: commandMocks.runPruneCommand,
}));

vi.mock('../cli/status.js', () => ({
  runStatusCommand: commandMocks.runStatusCommand,
}));

const originalArgv = process.argv;
const originalExitCode = process.exitCode;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  process.exitCode = undefined;
});

afterAll(() => {
  process.argv = originalArgv;
  process.exitCode = originalExitCode;
});

describe('doppelganger dispatcher', () => {
  it.each([[[]], [['--help']], [['-h']]])(
    'prints usage for arguments %j',
    async args => {
      process.argv = ['node', 'doppelganger', ...args];
      const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);

      await import('../bin/doppelganger.js');

      expect(stdout).toHaveBeenCalledWith(expect.stringContaining('Usage:'));
      expect(process.exitCode).toBe(0);
    },
  );

  it('prints the combined command help', async () => {
    process.argv = ['node', 'doppelganger', 'help'];
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);

    await import('../bin/doppelganger.js');

    expect(stdout).toHaveBeenCalledWith(commandMocks.help);
    expect(process.exitCode).toBe(0);
  });

  it('dispatches sync arguments', async () => {
    process.argv = ['node', 'doppelganger', 'sync', '--dry-run'];

    await import('../bin/doppelganger.js');

    expect(commandMocks.runSyncCommand).toHaveBeenCalledWith(['--dry-run']);
    expect(process.exitCode).toBe(10);
  });

  it('dispatches status arguments', async () => {
    process.argv = ['node', 'doppelganger', 'status', '--config', 'c.json'];

    await import('../bin/doppelganger.js');

    expect(commandMocks.runStatusCommand).toHaveBeenCalledWith([
      '--config',
      'c.json',
    ]);
    expect(process.exitCode).toBe(20);
  });

  it('dispatches prune arguments', async () => {
    process.argv = ['node', 'doppelganger', 'prune', '--dry-run'];

    await import('../bin/doppelganger.js');

    expect(commandMocks.runPruneCommand).toHaveBeenCalledWith(['--dry-run']);
    expect(process.exitCode).toBe(30);
  });

  it('reports unknown commands', async () => {
    process.argv = ['node', 'doppelganger', 'unknown'];
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);

    await import('../bin/doppelganger.js');

    expect(stderr).toHaveBeenCalledWith(
      expect.stringContaining('doppelganger: unknown command unknown'),
    );
    expect(process.exitCode).toBe(1);
  });
});
