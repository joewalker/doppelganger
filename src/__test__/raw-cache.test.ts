import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { RawCache, type RawFileMeta } from '../raw-cache.js';

const meta: RawFileMeta = {
  drivePath: '/Team/Notes',
  kind: 'document',
  modifiedTime: '2026-08-01T00:00:00.000Z',
  owners: ['a@example.com'],
  skippedTabs: [],
  tabs: [
    { headings: { 'h.a': 'Alpha' }, tabId: 't.one', title: 'One' },
    { headings: {}, tabId: 't.two', title: 'Two' },
  ],
  title: 'Roadmap',
  url: 'https://docs.google.com/document/d/file-1',
};

describe('RawCache', () => {
  let dir: string;
  let cache: RawCache;

  beforeEach(async () => {
    dir = await mkdtemp(resolve('cache/tmp/raw-'));
    cache = new RawCache(dir);
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  it('returns undefined for uncached files', async () => {
    expect(await cache.read('file-1')).toBeUndefined();
  });

  it('round-trips meta and tab content', async () => {
    await cache.write('file-1', meta, [
      { content: '# One\n', ext: 'md', tabId: 't.one' },
      { content: '# Two\n', ext: 'md', tabId: 't.two' },
    ]);

    expect(await cache.read('file-1')).toEqual(meta);
    expect(await cache.readTab('file-1', 't.one', 'md')).toBe('# One\n');
    expect(await cache.readTab('file-1', 't.two', 'md')).toBe('# Two\n');
  });

  it('wipes stale tabs when rewriting a file', async () => {
    await cache.write('file-1', meta, [
      { content: 'old', ext: 'md', tabId: 't.gone' },
    ]);
    await cache.write('file-1', meta, [
      { content: 'new', ext: 'md', tabId: 't.one' },
    ]);

    const entries = await readdir(join(dir, 'file-1'));
    expect(entries.sort()).toEqual(['meta.json', 't.one.md']);
  });

  it('treats corrupt meta as a cache miss', async () => {
    await cache.write('file-1', meta, []);
    await writeFile(join(dir, 'file-1', 'meta.json'), 'not json');

    expect(await cache.read('file-1')).toBeUndefined();
  });

  it('removes cached files', async () => {
    await cache.write('file-1', meta, [
      { content: 'x', ext: 'md', tabId: 't.one' },
    ]);
    await cache.remove('file-1');

    expect(await cache.read('file-1')).toBeUndefined();
    expect(await readdir(dir)).toEqual([]);
  });

  it('removing an uncached file is a no-op', async () => {
    await expect(cache.remove('missing')).resolves.toBeUndefined();
  });
});
