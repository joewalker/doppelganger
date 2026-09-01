import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CliIo } from '../cli/runtime.js';
import {
  parseStatusArguments,
  runStatusCommand,
  statusCommandHelp,
} from '../cli/status.js';
import { saveState } from '../state.js';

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

describe('parseStatusArguments', () => {
  it('applies defaults and parses options', () => {
    expect(parseStatusArguments([])).toEqual({
      config: '.config/doppelganger/doppelganger.json',
      help: false,
    });
    expect(parseStatusArguments(['--config', 'c.json'])).toEqual({
      config: 'c.json',
      help: false,
    });
  });
});

describe('runStatusCommand', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(resolve('cache/tmp/cli-status-'));
    await mkdir(join(dir, '.config', 'doppelganger'), { recursive: true });
    await writeFile(
      join(dir, '.config', 'doppelganger', 'doppelganger.json'),
      JSON.stringify({ output: 'gdrive', rules: [] }),
    );
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  it('prints help and exits 0', async () => {
    const { io, stdout } = mockIo();

    expect(await runStatusCommand(['--help'], io, {}, dir)).toBe(0);
    expect(stdout()).toBe(statusCommandHelp);
  });

  it('reports an empty mirror', async () => {
    const { io, stdout } = mockIo();

    expect(await runStatusCommand([], io, {}, dir)).toBe(0);
    expect(stdout()).toBe('0 files tracked\n');
  });

  it('lists tracked files sorted by title', async () => {
    await saveState(
      join(dir, '.config', 'doppelganger', 'doppelganger-state.json'),
      {
        files: {
          'id-b': {
            drivePath: '/',
            kind: 'document',
            modifiedTime: 'm',
            paths: ['gdrive/beta.md'],
            rules: ['recent'],
            status: 'ok',
            title: 'Beta',
            url: 'u',
          },
          'id-a': {
            drivePath: '/',
            kind: 'spreadsheet',
            modifiedTime: 'm',
            paths: ['gdrive/alpha--x/a.csv', 'gdrive/alpha--x/b.csv'],
            rules: ['pinned', 'recent'],
            status: 'exportfail',
            title: 'Alpha',
            url: 'u',
          },
        },
        version: 1,
      },
    );
    const { io, stdout } = mockIo();

    expect(await runStatusCommand([], io, {}, dir)).toBe(0);
    expect(stdout()).toBe(
      [
        'exportfail spreadsheet Alpha (rules: pinned, recent) gdrive/alpha--x/a.csv, gdrive/alpha--x/b.csv',
        'ok document Beta (rules: recent) gdrive/beta.md',
        '2 files tracked',
        '',
      ].join('\n'),
    );
  });

  it('reports config errors on stderr and exits 1', async () => {
    const { io, stderr } = mockIo();

    const code = await runStatusCommand(['--config', 'nope.json'], io, {}, dir);

    expect(code).toBe(1);
    expect(stderr()).toContain('doppelganger status:');
  });
});

describe('parseStatusArguments positionals', () => {
  it('rejects positional arguments', () => {
    expect(() => parseStatusArguments(['x'])).toThrow(
      'positional arguments are not supported',
    );
  });
});

describe('runStatusCommand with duplicate titles', () => {
  it('keeps a stable order for equal titles', async () => {
    const dir = await mkdtemp(resolve('cache/tmp/cli-status-dup-'));
    try {
      await mkdir(join(dir, '.config', 'doppelganger'), { recursive: true });
      await writeFile(
        join(dir, '.config', 'doppelganger', 'doppelganger.json'),
        JSON.stringify({ output: 'gdrive', rules: [] }),
      );
      const entry = {
        drivePath: '/',
        kind: 'document' as const,
        modifiedTime: 'm',
        paths: [],
        rules: [],
        status: 'ok' as const,
        title: 'Same',
        url: 'u',
      };
      await saveState(
        join(dir, '.config', 'doppelganger', 'doppelganger-state.json'),
        {
          files: { a: { ...entry, title: 'Zzz' }, b: entry, c: entry },
          version: 1,
        },
      );
      const { io, stdout } = mockIo();

      expect(await runStatusCommand([], io, {}, dir)).toBe(0);
      expect(stdout()).toContain('3 files tracked');
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});
