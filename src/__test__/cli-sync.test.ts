import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CliIo } from '../cli/runtime.js';
import {
  parseSyncArguments,
  runSyncCommand,
  syncCommandHelp,
} from '../cli/sync.js';
import type { DocTabMeta, DriveFileMeta, GoogleApi } from '../types.js';

const docId = 'doc-aaaa-000000000000001';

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
  const meta: DriveFileMeta = {
    id: docId,
    mimeType: 'application/vnd.google-apps.document',
    modifiedTime: '2026-08-20T00:00:00.000Z',
    name: 'My Doc',
    owners: [],
    parents: [],
    trashed: false,
    webViewLink: `https://docs.google.com/document/d/${docId}`,
  };
  const tabs: Array<DocTabMeta> = [
    { headings: {}, tabId: 't.1', title: 'Main' },
  ];
  return {
    batchGetValues: vi.fn().mockResolvedValue([]),
    exportDocTab: vi.fn().mockResolvedValue('# Hello\n'),
    getDocumentTabs: vi.fn().mockResolvedValue(tabs),
    getFile: vi.fn().mockResolvedValue(meta),
    getFolder: vi.fn().mockResolvedValue(undefined),
    getSheetTabs: vi.fn().mockResolvedValue([]),
    listFiles: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

describe('parseSyncArguments', () => {
  it('applies defaults', () => {
    expect(parseSyncArguments([])).toEqual({
      config: '.config/doppelganger/doppelganger.json',
      dryRun: false,
      force: false,
      help: false,
    });
  });

  it('parses all options', () => {
    expect(
      parseSyncArguments(['--config', 'x.json', '--dry-run', '--force']),
    ).toEqual({ config: 'x.json', dryRun: true, force: true, help: false });
  });

  it('rejects positionals and unknown options', () => {
    expect(() => parseSyncArguments(['stray'])).toThrow(
      'positional arguments are not supported',
    );
    expect(() => parseSyncArguments(['--nope'])).toThrow();
  });
});

describe('runSyncCommand', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(resolve('cache/tmp/cli-sync-'));
    await mkdir(join(dir, '.config', 'doppelganger'), { recursive: true });
    await writeFile(
      join(dir, '.config', 'doppelganger', 'doppelganger.json'),
      JSON.stringify({
        output: 'gdrive',
        rules: [{ name: 'pinned', remove: 'manual', select: { ids: [docId] } }],
      }),
    );
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  it('prints help and exits 0', async () => {
    const { io, stdout } = mockIo();

    expect(await runSyncCommand(['--help'], io, {}, dir, fakeApi)).toBe(0);
    expect(stdout()).toBe(syncCommandHelp);
  });

  it('syncs using the configured rules and reports counts', async () => {
    const { io, stdout } = mockIo();

    const code = await runSyncCommand([], io, {}, dir, fakeApi);

    expect(code).toBe(0);
    expect(stdout()).toContain('fetched 1');
    expect(stdout()).toContain('written 1');
    expect(
      await readFile(join(dir, 'gdrive', 'my-doc--doc-aaaa.md'), 'utf8'),
    ).toContain('# Hello');
  });

  it('reports a missing config file and exits 1', async () => {
    const { io, stderr } = mockIo();

    const code = await runSyncCommand(
      ['--config', 'missing.json'],
      io,
      {},
      dir,
      fakeApi,
    );

    expect(code).toBe(1);
    expect(stderr()).toContain('configuration file not found');
  });

  it('exits 1 when the sync hits problems', async () => {
    const { io, stdout } = mockIo();
    const api = fakeApi({
      exportDocTab: vi.fn().mockRejectedValue(new Error('boom')),
    });

    const code = await runSyncCommand([], io, {}, dir, () => api);

    expect(code).toBe(1);
    expect(stdout()).toContain('problem: My Doc: boom');
  });

  it('refuses to run while another run holds the lock', async () => {
    const { io, stderr } = mockIo();
    const lock = join(dir, 'cache', 'doppelganger.lock');
    await mkdir(join(dir, 'cache'), { recursive: true });
    await writeFile(lock, `${process.pid}\n`);
    const api = fakeApi();

    const code = await runSyncCommand([], io, {}, dir, () => api);

    expect(code).toBe(1);
    expect(stderr()).toContain('another doppelganger run is in progress');
    expect(api.getFile).not.toHaveBeenCalled();
    expect(await readFile(lock, 'utf8')).toBe(`${process.pid}\n`);
  });

  it('releases the lock after a run, even a failed one', async () => {
    const lock = join(dir, 'cache', 'doppelganger.lock');
    const failing = fakeApi({
      getFile: vi.fn().mockRejectedValue(new Error('boom')),
    });

    await runSyncCommand([], mockIo().io, {}, dir, () => failing);
    await expect(stat(lock)).rejects.toThrow();

    await runSyncCommand([], mockIo().io, {}, dir, fakeApi);
    await expect(stat(lock)).rejects.toThrow();
  });

  it('lets a dry run proceed while another run holds the lock', async () => {
    const { io, stdout } = mockIo();
    await mkdir(join(dir, 'cache'), { recursive: true });
    await writeFile(
      join(dir, 'cache', 'doppelganger.lock'),
      `${process.pid}\n`,
    );

    expect(await runSyncCommand(['--dry-run'], io, {}, dir, fakeApi)).toBe(0);
    expect(stdout()).toContain('would fetch');
  });

  it('reports dry runs without touching the filesystem', async () => {
    const { io, stdout } = mockIo();

    const code = await runSyncCommand(['--dry-run'], io, {}, dir, fakeApi);

    expect(code).toBe(0);
    expect(stdout()).toContain(`would fetch:\n  ${docId}`);
    await expect(
      readFile(join(dir, 'gdrive', 'my-doc--doc-aaaa.md'), 'utf8'),
    ).rejects.toThrow();
  });

  it('reports argument errors on stderr', async () => {
    const { io, stderr } = mockIo();

    const code = await runSyncCommand(['--bad-flag'], io, {}, dir, fakeApi);

    expect(code).toBe(1);
    expect(stderr()).toContain('doppelganger sync:');
  });
});

describe('runSyncCommand report rendering', () => {
  const pdfId = 'pdf-dddd-000000000000004';
  let dir: string;
  let configPath: string;

  beforeEach(async () => {
    dir = await mkdtemp(resolve('cache/tmp/cli-sync-render-'));
    configPath = join(dir, '.config', 'doppelganger', 'doppelganger.json');
    await mkdir(join(dir, '.config', 'doppelganger'), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        output: 'gdrive',
        rules: [
          { name: 'pin', remove: 'auto', select: { ids: [docId, pdfId] } },
        ],
      }),
    );
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  function twoKindApi(): GoogleApi {
    return fakeApi({
      getFile: vi.fn(async (id: string) => {
        if (id === pdfId) {
          return {
            id: pdfId,
            mimeType: 'application/pdf',
            modifiedTime: 'm',
            name: 'Some PDF',
            owners: [],
            parents: [],
            trashed: false,
            webViewLink: 'w',
          };
        }
        return {
          id: docId,
          mimeType: 'application/vnd.google-apps.document',
          modifiedTime: '2026-08-20T00:00:00.000Z',
          name: 'My Doc',
          owners: [],
          parents: [],
          trashed: false,
          webViewLink: `https://docs.google.com/document/d/${docId}`,
        };
      }),
    });
  }

  it('renders skipped, removed and orphaned lines across runs', async () => {
    const api = twoKindApi();
    const first = mockIo();
    await runSyncCommand([], first.io, {}, dir, () => api);
    expect(first.stdout()).toContain('skipped: Some PDF (application/pdf)');

    await writeFile(
      configPath,
      JSON.stringify({
        output: 'gdrive',
        rules: [{ name: 'pin', remove: 'auto', select: { ids: [pdfId] } }],
      }),
    );
    const second = mockIo();
    await runSyncCommand([], second.io, {}, dir, () => api);
    expect(second.stdout()).toContain('removed: gdrive/my-doc--doc-aaaa.md');

    await writeFile(
      configPath,
      JSON.stringify({
        output: 'gdrive',
        rules: [{ name: 'renamed', remove: 'auto', select: { ids: [docId] } }],
      }),
    );
    const third = mockIo();
    await runSyncCommand([], third.io, {}, dir, () => api);
    expect(third.stdout()).toContain(
      `orphaned (claimed by no current rule; see doppelganger prune): ${pdfId}`,
    );
  });

  it('renders skipped oversized sheet tabs', async () => {
    const sheetId = 'sheet-ee-000000000000005';
    await writeFile(
      configPath,
      JSON.stringify({
        maxSheetRows: 100,
        output: 'gdrive',
        rules: [{ name: 'pin', remove: 'auto', select: { ids: [sheetId] } }],
      }),
    );
    const api = fakeApi({
      batchGetValues: vi.fn().mockResolvedValue([[['a']]]),
      getFile: vi.fn().mockResolvedValue({
        id: sheetId,
        mimeType: 'application/vnd.google-apps.spreadsheet',
        modifiedTime: '2026-08-20T00:00:00.000Z',
        name: 'Budget',
        owners: [],
        parents: [],
        trashed: false,
        webViewLink: 'w',
      }),
      getSheetTabs: vi.fn().mockResolvedValue([
        { gid: '0', rowCount: 2, title: 'Data' },
        { gid: '99', rowCount: 50000, title: 'Huge' },
      ]),
    });
    const { io, stderr, stdout } = mockIo();

    const code = await runSyncCommand([], io, {}, dir, () => api);

    expect(code).toBe(0);
    expect(stdout()).toContain('skipped oversized tabs in Budget: Huge');
    expect(stderr()).toContain('skipping Budget tab Huge (over maxSheetRows)');
  });

  it('reports rule failures and exits 1', async () => {
    await writeFile(
      configPath,
      JSON.stringify({
        output: 'gdrive',
        rules: [{ name: 'search', remove: 'auto', select: { fullText: 'x' } }],
      }),
    );
    const api = fakeApi({
      listFiles: vi.fn().mockRejectedValue(new Error('down')),
    });
    const { io, stdout } = mockIo();

    const code = await runSyncCommand([], io, {}, dir, () => api);

    expect(code).toBe(1);
    expect(stdout()).toContain('rule search failed: down');
  });

  it('renders empty dry runs as none', async () => {
    const api = twoKindApi();
    const first = mockIo();
    await runSyncCommand([], first.io, {}, dir, () => api);

    const { io, stdout } = mockIo();
    const code = await runSyncCommand(['--dry-run'], io, {}, dir, () => api);

    expect(code).toBe(0);
    expect(stdout()).toContain('would fetch: none');
    expect(stdout()).toContain('would remove: none');
  });

  it('lists dry-run removals', async () => {
    const api = twoKindApi();
    const first = mockIo();
    await runSyncCommand([], first.io, {}, dir, () => api);

    await writeFile(
      configPath,
      JSON.stringify({
        output: 'gdrive',
        rules: [{ name: 'pin', remove: 'auto', select: { ids: [pdfId] } }],
      }),
    );
    const { io, stdout } = mockIo();
    const code = await runSyncCommand(['--dry-run'], io, {}, dir, () => api);

    expect(code).toBe(0);
    expect(stdout()).toContain(`would remove:\n  ${docId}`);
  });
});
