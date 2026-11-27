import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { acquireLock, withLock } from '../lock.js';

describe('acquireLock', () => {
  let dir: string;
  let path: string;

  beforeEach(async () => {
    dir = await mkdtemp(resolve('cache/tmp/lock-'));
    path = join(dir, 'nested', 'doppelganger.lock');
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  it('creates the lock file holding our pid, and release removes it', async () => {
    const release = await acquireLock(path);
    expect(await readFile(path, 'utf8')).toBe(`${process.pid}\n`);
    await release();
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses a second lock while the owner is alive', async () => {
    const release = await acquireLock(path);
    await expect(acquireLock(path)).rejects.toThrow(
      `another doppelganger run is in progress (pid ${process.pid})`,
    );
    await release();
    await (
      await acquireLock(path)
    )();
  });

  it('replaces a lock whose owner is gone', async () => {
    await acquireLock(path);
    await writeFile(path, '4000000\n');
    const release = await acquireLock(path, { isAlive: () => false });
    expect(await readFile(path, 'utf8')).toBe(`${process.pid}\n`);
    await release();
  });

  it('replaces a lock with unparseable contents', async () => {
    await acquireLock(path);
    await writeFile(path, 'garbage');
    const release = await acquireLock(path);
    expect(await readFile(path, 'utf8')).toBe(`${process.pid}\n`);
    await release();
  });

  it('treats a process we may not signal as alive', async () => {
    await acquireLock(path);
    await writeFile(path, '1\n');
    await expect(acquireLock(path)).rejects.toThrow('pid 1');
  });

  it('grants the lock to exactly one of two simultaneous attempts', async () => {
    // A lock file that appeared before its pid was written could be read as
    // empty, taken for stale and replaced, letting both attempts proceed.
    // That window is narrow, so try many times.
    for (let trial = 0; trial < 2000; trial++) {
      const results = await Promise.allSettled([
        acquireLock(path),
        acquireLock(path),
      ]);
      const winners = results.filter(result => result.status === 'fulfilled');
      expect(winners).toHaveLength(1);
      await (winners[0] as PromiseFulfilledResult<() => Promise<void>>).value();
    }
  });

  it('release tolerates the lock file already being gone', async () => {
    const release = await acquireLock(path);
    await rm(path);
    await release();
  });

  it('release leaves alone a lock that another run has since taken', async () => {
    const release = await acquireLock(path);
    await writeFile(path, '4000000\n');
    await release();
    expect(await readFile(path, 'utf8')).toBe('4000000\n');
  });

  it('leaves no temporary files beside the lock', async () => {
    const release = await acquireLock(path);
    await expect(acquireLock(path)).rejects.toThrow('in progress');
    expect(await readdir(dirname(path))).toEqual(['doppelganger.lock']);
    await release();
    expect(await readdir(dirname(path))).toEqual([]);
  });

  it('rethrows unexpected errors linking the lock file into place', async () => {
    // The temporary file has a short name of its own, so a lock name too
    // long for the file system fails only at the link.
    await expect(acquireLock(join(dir, 'x'.repeat(300)))).rejects.toMatchObject(
      { code: 'ENAMETOOLONG' },
    );
    expect(await readdir(dir)).toEqual([]);
  });

  it('rethrows unexpected errors creating the lock file', async () => {
    await mkdir(join(dir, 'locked'));
    await chmod(join(dir, 'locked'), 0o500);
    try {
      await expect(
        acquireLock(join(dir, 'locked', 'doppelganger.lock')),
      ).rejects.toMatchObject({ code: 'EACCES' });
    } finally {
      await chmod(join(dir, 'locked'), 0o700);
    }
  });

  it('fails rather than looping when a stale lock cannot be removed', async () => {
    await mkdir(path, { recursive: true });
    await expect(acquireLock(path)).rejects.toThrow();
  });

  it('withLock holds the lock during the action and releases it after', async () => {
    const result = await withLock(path, async () => {
      await expect(acquireLock(path)).rejects.toThrow('in progress');
      return 42;
    });
    expect(result).toBe(42);
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('withLock releases the lock when the action throws', async () => {
    await expect(
      withLock(path, () => Promise.reject(new Error('boom'))),
    ).rejects.toThrow('boom');
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
