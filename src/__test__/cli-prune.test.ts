import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  parsePruneArguments,
  pruneCommandHelp,
  runPruneCommand,
} from '../cli/prune.js';
import type { CliIo } from '../cli/runtime.js';
import { loadState, saveState } from '../state.js';
import type { FileEntry, GoogleApi } from '../types.js';

function mockIo(): { io: CliIo; stdout: () => string; stderr: () => string } {
  const out: Array<string> = [];
  const err: Array<string> = [];
  return {
    io: {
      stderr: text => {
        err.push(text);
      },
      stdout: text => {
        out.push(text);
      },
    },
    stderr: () => err.join(''),
    stdout: () => out.join(''),
  };
}

function fakeApi(overrides: Partial<GoogleApi> = {}): GoogleApi {
  return {
    batchGetValues: vi.fn().mockResolvedValue([]),
    exportDocTab: vi.fn().mockResolvedValue(''),
    getDocumentTabs: vi.fn().mockResolvedValue([]),
    getFile: vi.fn().mockResolvedValue(undefined),
    getFolder: vi.fn().mockResolvedValue(undefined),
    getSheetTabs: vi.fn().mockResolvedValue([]),
    listFiles: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

const orphan: FileEntry = {
  drivePath: '/',
  kind: 'document',
  modifiedTime: '2026-08-20T00:00:00.000Z',
  paths: ['gdrive/orphan.md'],
  rules: ['removed-rule'],
  status: 'ok',
  title: 'Orphan',
  url: 'https://docs.google.com/d/orphan',
};

describe('parsePruneArguments', () => {
  it('applies defaults and parses options', () => {
    expect(parsePruneArguments([])).toEqual({
      config: '.config/doppelganger/doppelganger.json',
      dryRun: false,
      help: false,
    });
    expect(
      parsePruneArguments(['--config', 'c.json', '--dry-run', '-h']),
    ).toEqual({ config: 'c.json', dryRun: true, help: true });
  });

  it('rejects positional arguments', () => {
    expect(() => parsePruneArguments(['x'])).toThrow(
      'positional arguments are not supported',
    );
  });
});

describe('runPruneCommand', () => {
  let dir: string;
  const statePath = (): string =>
    join(dir, '.config', 'doppelganger', 'doppelganger-state.json');

  beforeEach(async () => {
    dir = await mkdtemp(resolve('cache/tmp/cli-prune-'));
    await mkdir(join(dir, '.config', 'doppelganger'), { recursive: true });
    await mkdir(join(dir, 'gdrive'), { recursive: true });
    await writeFile(
      join(dir, '.config', 'doppelganger', 'doppelganger.json'),
      JSON.stringify({ output: 'gdrive', rules: [] }),
    );
    await writeFile(join(dir, 'gdrive', 'orphan.md'), 'x\n');
    await saveState(statePath(), { files: { orphan }, version: 1 });
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  it('prints help and exits 0', async () => {
    const { io, stdout } = mockIo();

    expect(
      await runPruneCommand(['--help'], io, {}, dir, () => fakeApi()),
    ).toBe(0);
    expect(stdout()).toBe(pruneCommandHelp);
  });

  it('prunes orphans and reports them', async () => {
    const { io, stdout, stderr } = mockIo();

    expect(await runPruneCommand([], io, {}, dir, () => fakeApi())).toBe(0);
    expect(stdout()).toBe('pruned 1\nremoved: gdrive/orphan.md\n');
    expect(stderr()).toBe('removed gdrive/orphan.md\n');
    await expect(stat(join(dir, 'gdrive', 'orphan.md'))).rejects.toThrow();
    expect((await loadState(statePath())).files).toEqual({});
  });

  it('refuses to prune while another run holds the lock', async () => {
    const { io, stderr } = mockIo();
    await mkdir(join(dir, 'cache'), { recursive: true });
    await writeFile(
      join(dir, 'cache', 'doppelganger.lock'),
      `${process.pid}\n`,
    );

    expect(await runPruneCommand([], io, {}, dir, () => fakeApi())).toBe(1);
    expect(stderr()).toContain('another doppelganger run is in progress');
    await stat(join(dir, 'gdrive', 'orphan.md'));
  });

  it('releases the lock after pruning', async () => {
    await runPruneCommand([], mockIo().io, {}, dir, () => fakeApi());
    await expect(
      stat(join(dir, 'cache', 'doppelganger.lock')),
    ).rejects.toThrow();
  });

  it('lets a dry run proceed while another run holds the lock', async () => {
    const { io } = mockIo();
    await mkdir(join(dir, 'cache'), { recursive: true });
    await writeFile(
      join(dir, 'cache', 'doppelganger.lock'),
      `${process.pid}\n`,
    );

    expect(
      await runPruneCommand(['--dry-run'], io, {}, dir, () => fakeApi()),
    ).toBe(0);
  });

  it('lists what would be pruned on a dry run', async () => {
    const { io, stdout } = mockIo();

    expect(
      await runPruneCommand(['--dry-run'], io, {}, dir, () => fakeApi()),
    ).toBe(0);
    expect(stdout()).toBe('would prune:\n  orphan (gdrive/orphan.md)\n');
    await stat(join(dir, 'gdrive', 'orphan.md'));
  });

  it('lists an orphan with no output files on a dry run', async () => {
    await saveState(statePath(), {
      files: {
        orphan: { ...orphan, kind: 'other', paths: [], status: 'skipped' },
      },
      version: 1,
    });
    const { io, stdout } = mockIo();

    expect(
      await runPruneCommand(['--dry-run'], io, {}, dir, () => fakeApi()),
    ).toBe(0);
    expect(stdout()).toBe('would prune:\n  orphan\n');
  });

  it('says so on a dry run with nothing to prune', async () => {
    await saveState(statePath(), { files: {}, version: 1 });
    const { io, stdout } = mockIo();

    expect(
      await runPruneCommand(['--dry-run'], io, {}, dir, () => fakeApi()),
    ).toBe(0);
    expect(stdout()).toBe('would prune: none\n');
  });

  it('says so when there is nothing to prune', async () => {
    await saveState(statePath(), { files: {}, version: 1 });
    const { io, stdout } = mockIo();

    expect(await runPruneCommand([], io, {}, dir, () => fakeApi())).toBe(0);
    expect(stdout()).toBe('pruned 0\n');
  });

  it('exits 1 and reports an orphan it could not remove', async () => {
    await saveState(statePath(), {
      files: { orphan: { ...orphan, paths: ['old-gdrive/orphan.md'] } },
      version: 1,
    });
    const { io, stdout } = mockIo();

    expect(await runPruneCommand([], io, {}, dir, () => fakeApi())).toBe(1);
    expect(stdout()).toBe(
      'pruned 0\nproblem: Orphan: path escapes the output root: ' +
        `${join(dir, 'old-gdrive', 'orphan.md')}\n`,
    );
    expect((await loadState(statePath())).files['orphan']).toBeDefined();
  });

  it('exits 1 and prunes nothing when a rule failed', async () => {
    await writeFile(
      join(dir, '.config', 'doppelganger', 'doppelganger.json'),
      JSON.stringify({
        output: 'gdrive',
        rules: [{ name: 'r', remove: 'auto', select: { fullText: 'x' } }],
      }),
    );
    const api = fakeApi({
      listFiles: vi.fn().mockRejectedValue(new Error('quota')),
    });
    const { io, stdout } = mockIo();

    expect(await runPruneCommand([], io, {}, dir, () => api)).toBe(1);
    expect(stdout()).toBe(
      'rule r failed: quota\nnothing pruned: a rule failed, so orphans may still be claimed\n',
    );
    await stat(join(dir, 'gdrive', 'orphan.md'));
  });

  it('exits 1 on invalid arguments', async () => {
    const { io, stderr } = mockIo();

    expect(await runPruneCommand(['x'], io, {}, dir)).toBe(1);
    expect(stderr()).toBe(
      'doppelganger prune: positional arguments are not supported\n',
    );
  });
});
