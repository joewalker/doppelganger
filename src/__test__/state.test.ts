import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { emptyState, loadState, saveState } from '../state.js';
import type { SyncState } from '../types.js';

const state: SyncState = {
  files: {
    'id-b': {
      drivePath: '/Team/Notes',
      kind: 'document',
      modifiedTime: '2026-08-01T12:00:00.000Z',
      paths: ['gdrive/team/notes/roadmap--id-b/overview.md'],
      rules: ['recent'],
      status: 'ok',
      title: 'Roadmap',
      url: 'https://docs.google.com/document/d/id-b',
    },
    'id-a': {
      drivePath: '/Team',
      kind: 'spreadsheet',
      modifiedTime: '2026-07-01T00:00:00.000Z',
      paths: ['gdrive/team/budget--id-a/summary.csv'],
      rules: ['pinned', 'recent'],
      status: 'ok',
      title: 'Budget',
      url: 'https://docs.google.com/spreadsheets/d/id-a',
    },
  },
  version: 1,
};

describe('state', () => {
  let dir: string;
  let path: string;

  beforeEach(async () => {
    dir = await mkdtemp(resolve('cache/tmp/state-'));
    path = join(dir, 'nested', 'doppelganger-state.json');
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  it('returns an empty state when the file is missing', async () => {
    expect(await loadState(path)).toEqual(emptyState);
  });

  it('round-trips state, creating parent directories', async () => {
    expect(await saveState(path, state)).toBe(true);
    expect(await loadState(path)).toEqual(state);
  });

  it('writes formatted json with sorted keys and a trailing newline', async () => {
    await saveState(path, state);
    const text = await readFile(path, 'utf8');

    expect(text.endsWith('}\n')).toBe(true);
    expect(text.startsWith('{\n  "files": {\n    "id-a": {\n')).toBe(true);
    const drivePathIndex = text.indexOf('"drivePath"');
    const kindIndex = text.indexOf('"kind"');
    expect(drivePathIndex).toBeGreaterThan(-1);
    expect(drivePathIndex).toBeLessThan(kindIndex);
    expect(text.indexOf('"version"')).toBeGreaterThan(text.indexOf('"files"'));
  });

  it('skips the write when the content is unchanged', async () => {
    expect(await saveState(path, state)).toBe(true);
    expect(await saveState(path, state)).toBe(false);
  });

  it('rejects invalid json', async () => {
    await saveState(path, state);
    await writeFile(path, 'not json');

    await expect(loadState(path)).rejects.toThrow(
      `state file is not valid JSON: ${path}`,
    );
  });

  it('rejects unsupported versions', async () => {
    await writeFile(
      join(dir, 'v2.json'),
      JSON.stringify({ files: {}, version: 2 }),
    );

    await expect(loadState(join(dir, 'v2.json'))).rejects.toThrow(
      'unsupported state version: 2',
    );
  });

  it('rejects non-object state', async () => {
    await writeFile(join(dir, 'arr.json'), '[]');

    await expect(loadState(join(dir, 'arr.json'))).rejects.toThrow(
      'state file must contain a JSON object',
    );
  });

  it('rejects state without a files object', async () => {
    for (const files of [undefined, null, [], 'x']) {
      await writeFile(
        join(dir, 'no-files.json'),
        JSON.stringify({ files, version: 1 }),
      );

      await expect(loadState(join(dir, 'no-files.json'))).rejects.toThrow(
        `state file must contain a files object: ${join(dir, 'no-files.json')}`,
      );
    }
  });

  it('rejects file ids that are not Drive IDs', async () => {
    // The state file is committed to git, so it may come from someone else;
    // a key like this would steer raw cache removal outside the cache.
    await writeFile(
      join(dir, 'crafted.json'),
      JSON.stringify({
        files: { '../victim': state.files['id-a'] },
        version: 1,
      }),
    );

    await expect(loadState(join(dir, 'crafted.json'))).rejects.toThrow(
      `state file has an invalid file id "../victim": ${join(dir, 'crafted.json')}`,
    );
  });
});

describe('loadState error passthrough', () => {
  it('rethrows non-ENOENT errors', async () => {
    const dir = await mkdtemp(resolve('cache/tmp/state-err-'));
    try {
      await expect(loadState(dir)).rejects.toThrow(/EISDIR|directory/);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});
