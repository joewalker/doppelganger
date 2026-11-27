import { describe, expect, it, vi } from 'vitest';

import { ApiError } from '../google-client.js';
import { evaluateRules } from '../rules.js';
import { emptyState } from '../state.js';
import type { DriveFileMeta, GoogleApi, Rule, SyncState } from '../types.js';

const now = new Date('2026-08-28T12:00:00.000Z');

function fileMeta(
  id: string,
  overrides: Partial<DriveFileMeta> = {},
): DriveFileMeta {
  return {
    id,
    mimeType: 'application/vnd.google-apps.document',
    modifiedTime: '2026-08-01T00:00:00.000Z',
    name: `File ${id}`,
    owners: [],
    parents: [],
    trashed: false,
    webViewLink: `https://docs.google.com/document/d/${id}`,
    ...overrides,
  };
}

const folderMime = 'application/vnd.google-apps.folder';

function makeApi(overrides: Partial<GoogleApi> = {}): GoogleApi {
  return {
    batchGetValues: vi.fn(),
    exportDocTab: vi.fn(),
    getDocumentTabs: vi.fn(),
    getFile: vi.fn(),
    getFolder: vi.fn(),
    getSheetTabs: vi.fn(),
    listFiles: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

function rule(
  name: string,
  select: Rule['select'],
  remove: Rule['remove'] = 'auto',
): Rule {
  return { name, remove, select };
}

describe('evaluateRules', () => {
  it('builds a recency query from the injected clock', async () => {
    const listFiles = vi.fn().mockResolvedValue([fileMeta('a')]);
    const api = makeApi({ listFiles });

    const result = await evaluateRules(
      api,
      [rule('recent', { accessedWithinDays: 7 })],
      emptyState,
      now,
    );

    expect(listFiles).toHaveBeenCalledWith(
      "viewedByMeTime > '2026-08-21T12:00:00.000Z' and trashed = false",
      undefined,
    );
    expect(result.claims.get('a')).toEqual(new Set(['recent']));
    expect(result.metas.get('a')).toEqual(fileMeta('a'));
    expect(result.failures).toEqual([]);
  });

  it('escapes quotes in fullText queries', async () => {
    const listFiles = vi.fn().mockResolvedValue([]);
    const api = makeApi({ listFiles });

    await evaluateRules(
      api,
      [rule('mentions', { fullText: "O'Brien" })],
      emptyState,
      now,
    );

    expect(listFiles).toHaveBeenCalledWith(
      "fullText contains 'O\\'Brien' and trashed = false",
      undefined,
    );
  });

  it('walks folders recursively without claiming the folders themselves', async () => {
    const listFiles = vi.fn(async (query: string) => {
      if (query.includes("'top'")) {
        return [fileMeta('doc-1'), fileMeta('sub', { mimeType: folderMime })];
      }
      if (query.includes("'sub'")) {
        return [fileMeta('doc-2'), fileMeta('top', { mimeType: folderMime })];
      }
      return [];
    });
    const api = makeApi({ listFiles });

    const result = await evaluateRules(
      api,
      [rule('team', { folder: 'top' })],
      emptyState,
      now,
    );

    expect([...result.claims.keys()].sort()).toEqual(['doc-1', 'doc-2']);
    expect(listFiles).toHaveBeenCalledTimes(2);
    expect(listFiles).toHaveBeenCalledWith(
      "'top' in parents and trashed = false",
      undefined,
    );
  });

  it('scopes drive rules to the shared drive', async () => {
    const listFiles = vi.fn().mockResolvedValue([fileMeta('a')]);
    const api = makeApi({ listFiles });

    await evaluateRules(
      api,
      [rule('all', { drive: 'drive-1' })],
      emptyState,
      now,
    );

    expect(listFiles).toHaveBeenCalledWith('trashed = false', 'drive-1');
  });

  it('fetches ids individually and records gone files', async () => {
    const getFile = vi.fn(async (id: string) => {
      if (id === 'gone') {
        throw new ApiError(404, 'not found');
      }
      if (id === 'secret') {
        throw new ApiError(403, 'forbidden', ['insufficientFilePermissions']);
      }
      return fileMeta(id);
    });
    const api = makeApi({ getFile });

    const result = await evaluateRules(
      api,
      [rule('pinned', { ids: ['keep', 'gone', 'secret'] }, 'manual')],
      emptyState,
      now,
    );

    expect(result.claims.get('keep')).toEqual(new Set(['pinned']));
    expect(result.metas.get('keep')).toEqual(fileMeta('keep'));
    expect(result.gone.get('gone')).toBe('notfound');
    expect(result.gone.get('secret')).toBe('forbidden');
    expect(result.failures).toEqual([]);
  });

  it('fails an ids rule on a 403 that is not about the file', async () => {
    const getFile = vi.fn(async () => {
      throw new ApiError(403, 'insufficient scopes', [
        'insufficientPermissions',
      ]);
    });
    const api = makeApi({ getFile });

    const result = await evaluateRules(
      api,
      [rule('pinned', { ids: ['keep', 'secret'] }, 'manual')],
      emptyState,
      now,
    );

    expect(result.gone.size).toBe(0);
    expect(result.failures).toEqual([
      { error: 'insufficient scopes', rule: 'pinned' },
    ]);
  });

  it('fails an ids rule on a 403 with no reason', async () => {
    const api = makeApi({
      getFile: vi.fn().mockRejectedValue(new ApiError(403, 'denied')),
    });

    const result = await evaluateRules(
      api,
      [rule('pinned', { ids: ['secret'] }, 'manual')],
      emptyState,
      now,
    );

    expect(result.gone.size).toBe(0);
    expect(result.failures).toHaveLength(1);
  });

  it('merges claims across rules', async () => {
    const api = makeApi({
      listFiles: vi.fn().mockResolvedValue([fileMeta('shared')]),
    });

    const result = await evaluateRules(
      api,
      [rule('one', { accessedWithinDays: 7 }), rule('two', { fullText: 'x' })],
      emptyState,
      now,
    );

    expect(result.claims.get('shared')).toEqual(new Set(['one', 'two']));
  });

  it('keeps sticky claims for manual rules from prior state', async () => {
    const state: SyncState = {
      files: {
        'old-file': {
          drivePath: '/',
          kind: 'document',
          modifiedTime: '2026-01-01T00:00:00.000Z',
          paths: ['old-file.md'],
          rules: ['project', 'recent'],
          status: 'ok',
          title: 'Old',
          url: 'u',
        },
      },
      version: 1,
    };
    const api = makeApi({ listFiles: vi.fn().mockResolvedValue([]) });

    const result = await evaluateRules(
      api,
      [
        rule('project', { fullText: 'Project X' }, 'manual'),
        rule('recent', { accessedWithinDays: 7 }, 'auto'),
      ],
      state,
      now,
    );

    expect(result.claims.get('old-file')).toEqual(new Set(['project']));
    expect(result.metas.has('old-file')).toBe(false);
  });

  it('drops sticky claims for rules removed from the config', async () => {
    const state: SyncState = {
      files: {
        'old-file': {
          drivePath: '/',
          kind: 'document',
          modifiedTime: '2026-01-01T00:00:00.000Z',
          paths: ['old-file.md'],
          rules: ['retired'],
          status: 'ok',
          title: 'Old',
          url: 'u',
        },
      },
      version: 1,
    };
    const api = makeApi();

    const result = await evaluateRules(
      api,
      [rule('recent', { accessedWithinDays: 7 })],
      state,
      now,
    );

    expect(result.claims.has('old-file')).toBe(false);
  });

  it('records failures per rule and keeps evaluating the rest', async () => {
    const listFiles = vi.fn(async (query: string) => {
      if (query.startsWith('fullText')) {
        throw new ApiError(500, 'backend error');
      }
      return [fileMeta('a')];
    });
    const api = makeApi({ listFiles });

    const result = await evaluateRules(
      api,
      [
        rule('broken', { fullText: 'x' }),
        rule('recent', { accessedWithinDays: 7 }),
      ],
      emptyState,
      now,
    );

    expect(result.failures).toEqual([
      { error: 'backend error', rule: 'broken' },
    ]);
    expect(result.claims.get('a')).toEqual(new Set(['recent']));
  });
});

describe('evaluateRules id failures', () => {
  it('records non-gone id errors as rule failures', async () => {
    const getFile = vi.fn().mockRejectedValue(new ApiError(500, 'flaky'));
    const api = makeApi({ getFile });

    const result = await evaluateRules(
      api,
      [rule('pinned', { ids: ['x'] })],
      emptyState,
      now,
    );

    expect(result.failures).toEqual([{ error: 'flaky', rule: 'pinned' }]);
    expect(result.claims.size).toBe(0);
  });
});
