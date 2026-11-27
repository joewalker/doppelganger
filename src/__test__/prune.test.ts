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

import { runPrune } from '../prune.js';
import { RawCache } from '../raw-cache.js';
import { loadState, saveState } from '../state.js';
import type {
  Config,
  DriveFileMeta,
  FileEntry,
  GoogleApi,
  Rule,
} from '../types.js';

const now = new Date('2026-08-28T12:00:00.000Z');
const keptId = 'doc-kept-000000000000001';
const orphanId = 'doc-orph-000000000000002';
const orphanTwoId = 'doc-orph-000000000000003';
const autoId = 'doc-auto-000000000000004';

const keepRule: Rule = {
  name: 'keep',
  remove: 'auto',
  select: { fullText: 'keep' },
};

function entry(rules: ReadonlyArray<string>, path: string): FileEntry {
  return {
    drivePath: '/',
    kind: 'document',
    modifiedTime: '2026-08-20T00:00:00.000Z',
    paths: [path],
    rules,
    status: 'ok',
    title: path,
    url: `https://docs.google.com/d/${path}`,
  };
}

function meta(id: string): DriveFileMeta {
  return {
    id,
    mimeType: 'application/vnd.google-apps.document',
    modifiedTime: '2026-08-20T00:00:00.000Z',
    name: id,
    owners: [],
    parents: [],
    trashed: false,
    webViewLink: `https://docs.google.com/d/${id}`,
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
    listFiles: vi.fn(async (query: string) => {
      return query.includes("'keep'") ? [meta(keptId)] : [];
    }),
    ...overrides,
  };
}

describe('runPrune', () => {
  let dir: string;
  let rawCache: RawCache;
  let config: Config;

  async function exists(path: string): Promise<boolean> {
    try {
      await stat(join(dir, path));
      return true;
    } catch {
      return false;
    }
  }

  function prune(
    api: GoogleApi,
    extra: { dryRun?: boolean; log?: (line: string) => void } = {},
  ): ReturnType<typeof runPrune> {
    return runPrune({
      api,
      config,
      now,
      rawCache,
      workingDirectory: dir,
      ...extra,
    });
  }

  beforeEach(async () => {
    dir = await mkdtemp(resolve('cache/tmp/prune-'));
    rawCache = new RawCache(join(dir, 'cache', 'raw'));
    config = {
      maxSheetRows: 0,
      output: join(dir, 'gdrive'),
      rules: [keepRule],
      statePath: join(dir, 'state.json'),
      tweaks: [],
    };
    await mkdir(join(dir, 'gdrive', 'sub'), { recursive: true });
    for (const path of [
      'gdrive/kept.md',
      'gdrive/orphan.md',
      'gdrive/sub/orphan-two.md',
      'gdrive/auto.md',
    ]) {
      await writeFile(join(dir, path), 'content\n');
    }
    for (const id of [keptId, orphanId]) {
      await rawCache.write(id, {} as never, []);
    }
    await saveState(config.statePath, {
      files: {
        [autoId]: entry(['keep'], 'gdrive/auto.md'),
        [keptId]: entry(['keep'], 'gdrive/kept.md'),
        [orphanId]: entry(['removed-rule'], 'gdrive/orphan.md'),
        [orphanTwoId]: entry(['removed-rule'], 'gdrive/sub/orphan-two.md'),
      },
      version: 1,
    });
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  it('removes orphaned files, raw cache entries and state entries', async () => {
    const lines: Array<string> = [];

    const report = await prune(fakeApi(), {
      log: line => {
        lines.push(line);
      },
    });

    expect(report.pruned.map(item => item.fileId)).toEqual([
      orphanId,
      orphanTwoId,
    ]);
    expect([...report.removedPaths].sort()).toEqual([
      'gdrive/orphan.md',
      'gdrive/sub/orphan-two.md',
    ]);
    expect(report.problems).toEqual([]);
    expect(report.stateChanged).toBe(true);
    expect(lines).toContain('removed gdrive/orphan.md');
    expect(await exists('gdrive/orphan.md')).toBe(false);
    expect(await exists('gdrive/sub/orphan-two.md')).toBe(false);
    expect(await exists('gdrive/sub')).toBe(false);
    expect(await rawCache.read(orphanId)).toBeUndefined();
    const state = await loadState(config.statePath);
    expect(Object.keys(state.files).sort()).toEqual([autoId, keptId].sort());
  });

  it('keeps an orphan it cannot remove and still prunes the rest', async () => {
    // orphanId sorts first and records a path under an output root the
    // config no longer uses, so removing it throws before orphanTwoId.
    await saveState(config.statePath, {
      files: {
        [keptId]: entry(['keep'], 'gdrive/kept.md'),
        [orphanId]: entry(['removed-rule'], 'old-gdrive/orphan.md'),
        [orphanTwoId]: entry(['removed-rule'], 'gdrive/sub/orphan-two.md'),
      },
      version: 1,
    });
    const lines: Array<string> = [];

    const report = await prune(fakeApi(), {
      log: line => {
        lines.push(line);
      },
    });

    expect(report.problems).toEqual([
      {
        error: expect.stringContaining('path escapes the output root'),
        fileId: orphanId,
        title: 'old-gdrive/orphan.md',
      },
    ]);
    expect(report.pruned.map(item => item.fileId)).toEqual([orphanTwoId]);
    expect(report.removedPaths).toEqual(['gdrive/sub/orphan-two.md']);
    expect(lines).toContainEqual(
      expect.stringMatching(
        /^problem: old-gdrive\/orphan\.md: path escapes the output root/,
      ),
    );
    expect(await exists('gdrive/sub/orphan-two.md')).toBe(false);
    expect(await rawCache.read(orphanId)).toBeDefined();
    const state = await loadState(config.statePath);
    expect(state.files[orphanId]).toEqual(
      entry(['removed-rule'], 'old-gdrive/orphan.md'),
    );
    expect(state.files[orphanTwoId]).toBeUndefined();
  });

  it('leaves claimed files and unclaimed auto-rule files to sync', async () => {
    await prune(fakeApi());

    expect(await exists('gdrive/kept.md')).toBe(true);
    expect(await exists('gdrive/auto.md')).toBe(true);
    expect(await rawCache.read(keptId)).toBeDefined();
  });

  it('prunes a manual-rule file once its rule leaves the config', async () => {
    const manual: Rule = {
      name: 'manual-rule',
      remove: 'manual',
      select: { fullText: 'other' },
    };
    config = { ...config, rules: [keepRule, manual] };
    await saveState(config.statePath, {
      files: { [orphanId]: entry(['manual-rule'], 'gdrive/orphan.md') },
      version: 1,
    });

    const sticky = await prune(fakeApi());
    expect(sticky.pruned.map(item => item.fileId)).toEqual([]);
    expect(await exists('gdrive/orphan.md')).toBe(true);

    config = { ...config, rules: [keepRule] };
    const report = await prune(fakeApi());

    expect(report.pruned.map(item => item.fileId)).toEqual([orphanId]);
    expect(await exists('gdrive/orphan.md')).toBe(false);
  });

  it('prunes a file whose remaining auto rule stopped matching and other rule is gone', async () => {
    const mixedId = 'doc-mixd-000000000000005';
    await writeFile(join(dir, 'gdrive', 'mixed.md'), 'content\n');
    await saveState(config.statePath, {
      files: {
        [keptId]: entry(['keep'], 'gdrive/kept.md'),
        [mixedId]: entry(['keep', 'removed-rule'], 'gdrive/mixed.md'),
      },
      version: 1,
    });

    const report = await prune(fakeApi());

    expect(report.pruned.map(item => item.fileId)).toEqual([mixedId]);
    expect(await exists('gdrive/mixed.md')).toBe(false);
    expect(await exists('gdrive/kept.md')).toBe(true);
  });

  it('refuses a state file whose file ids could escape the raw cache', async () => {
    // The raw cache lives at dir/cache/raw, so this key would name
    // dir/cache/victim and prune would delete it recursively.
    await mkdir(join(dir, 'cache', 'victim'), { recursive: true });
    await writeFile(join(dir, 'cache', 'victim', 'keep.txt'), 'x');
    await saveState(config.statePath, {
      files: { '../victim': entry(['removed-rule'], 'gdrive/orphan.md') },
      version: 1,
    });

    await expect(prune(fakeApi())).rejects.toThrow('invalid file id');
    expect(await exists('cache/victim/keep.txt')).toBe(true);
    expect(await exists('gdrive/orphan.md')).toBe(true);
  });

  it('changes nothing on a dry run', async () => {
    const before = await readFile(config.statePath, 'utf8');

    const report = await prune(fakeApi(), { dryRun: true });

    expect(report.dryRun).toBe(true);
    expect(report.pruned.map(item => item.fileId)).toEqual([
      orphanId,
      orphanTwoId,
    ]);
    expect(report.removedPaths).toEqual([]);
    expect(report.stateChanged).toBe(false);
    expect(await exists('gdrive/orphan.md')).toBe(true);
    expect(await rawCache.read(orphanId)).toBeDefined();
    expect(await readFile(config.statePath, 'utf8')).toBe(before);
  });

  it('prunes nothing when a rule failed, since it may still claim files', async () => {
    const api = fakeApi({
      listFiles: vi.fn().mockRejectedValue(new Error('quota')),
    });

    const report = await prune(api);

    expect(report.degraded).toBe(true);
    expect(report.ruleFailures).toEqual([{ error: 'quota', rule: 'keep' }]);
    expect(report.pruned.map(item => item.fileId)).toEqual([]);
    expect(report.removedPaths).toEqual([]);
    expect(await exists('gdrive/orphan.md')).toBe(true);
    expect((await loadState(config.statePath)).files[orphanId]).toBeDefined();
  });

  it('is a no-op when there are no orphans', async () => {
    await saveState(config.statePath, {
      files: { [keptId]: entry(['keep'], 'gdrive/kept.md') },
      version: 1,
    });

    const report = await prune(fakeApi());

    expect(report.pruned.map(item => item.fileId)).toEqual([]);
    expect(report.stateChanged).toBe(false);
    expect(await exists('gdrive/kept.md')).toBe(true);
  });

  it('does not create a state file when there is nothing to prune', async () => {
    await rm(config.statePath);

    const report = await prune(fakeApi());

    expect(report.pruned).toEqual([]);
    expect(report.stateChanged).toBe(false);
    expect(await exists('state.json')).toBe(false);
  });
});
