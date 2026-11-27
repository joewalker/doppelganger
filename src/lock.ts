import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * Whether a process with this pid exists. EPERM means it exists but belongs
 * to someone else, which still counts as alive.
 */
function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Where the run lock lives: beside the raw cache, which is gitignored, so a
 * lock left by a crash never shows up in the committed output or state.
 */
export function lockPath(workingDirectory: string): string {
  return join(workingDirectory, 'cache', 'doppelganger.lock');
}

export interface LockOptions {
  /** Override the liveness check for a recorded pid; used by tests. */
  readonly isAlive?: (pid: number) => boolean;
}

/**
 * Take an exclusive lock by creating `path` with our pid in it, so two runs
 * that mutate the same state file, output directory and raw cache cannot
 * overlap. Fails if another live process holds the lock. A lock left behind
 * by a dead process (or with unreadable contents) is replaced. Returns a
 * function that releases the lock, which removes it only if it is still
 * ours.
 *
 * The pid is written to a temporary file that is then hard linked into
 * place, so the lock appears atomically with its contents. Creating the lock
 * file directly would leave a moment where it exists but is empty, and a
 * second run starting then would take it for stale and replace it.
 *
 * Replacing a stale lock is not atomic: two runs that both find the same
 * stale lock at the same instant could both proceed. That needs a crash
 * plus a simultaneous start, which this guard does not try to defend against.
 */
export async function acquireLock(
  path: string,
  options: LockOptions = {},
): Promise<() => Promise<void>> {
  const isAlive = options.isAlive ?? processIsAlive;
  const contents = `${process.pid}\n`;
  await mkdir(dirname(path), { recursive: true });
  // A short fixed-length name, so any problem with the lock's own name
  // surfaces at the link rather than here.
  const temporary = join(dirname(path), `.lock-${randomUUID()}.tmp`);
  await writeFile(temporary, contents, { flag: 'wx' });
  try {
    for (;;) {
      try {
        await link(temporary, path);
        return async (): Promise<void> => {
          if ((await readOwner(path)) === contents) {
            await rm(path, { force: true });
          }
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw error;
        }
      }
      const owner = Number.parseInt(await readOwner(path), 10);
      if (Number.isInteger(owner) && owner > 0 && isAlive(owner)) {
        throw new Error(
          `another doppelganger run is in progress (pid ${owner}); ` +
            `if it is not, delete ${path}`,
        );
      }
      await rm(path, { force: true });
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

/**
 * Run `action` while holding the lock at `path`, releasing it afterwards
 * whether the action succeeds or throws.
 */
export async function withLock<T>(
  path: string,
  action: () => Promise<T>,
  options: LockOptions = {},
): Promise<T> {
  const release = await acquireLock(path, options);
  try {
    return await action();
  } finally {
    await release();
  }
}

/**
 * Read the lock file's contents, or an empty string if it cannot be read
 * (for example because it vanished between our failed create and this read).
 * Either way there is no live owner to report.
 */
async function readOwner(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return '';
  }
}
