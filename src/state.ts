import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { isFileId } from './paths.js';
import type { SyncState } from './types.js';

export const emptyState: SyncState = { files: {}, version: 1 };

/**
 * Recursively sort object keys so the serialized state is stable regardless
 * of insertion order. Arrays keep their existing order.
 */
function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortValue);
  }
  if (typeof value === 'object' && value != null) {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = sortValue(record[key]);
    }
    return sorted;
  }
  return value;
}

/**
 * Load the sync state file, returning an empty state when it does not exist.
 */
export async function loadState(statePath: string): Promise<SyncState> {
  let text: string;
  try {
    text = await readFile(statePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return emptyState;
    }
    throw error;
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`state file is not valid JSON: ${statePath}`);
  }
  if (typeof raw !== 'object' || raw == null || Array.isArray(raw)) {
    throw new Error(`state file must contain a JSON object: ${statePath}`);
  }
  const record = raw as Record<string, unknown>;
  if (record['version'] !== 1) {
    throw new Error(`unsupported state version: ${String(record['version'])}`);
  }
  const files = record['files'];
  if (typeof files !== 'object' || files == null || Array.isArray(files)) {
    throw new Error(`state file must contain a files object: ${statePath}`);
  }
  // The state file is committed to git and may come from someone else.
  // File IDs become raw cache directory names, so refuse anything that
  // could point outside the cache.
  for (const fileId of Object.keys(files)) {
    if (!isFileId(fileId)) {
      throw new Error(
        `state file has an invalid file id ${JSON.stringify(fileId)}: ${statePath}`,
      );
    }
  }
  return record as unknown as SyncState;
}

/**
 * Save the sync state as formatted JSON with sorted keys and a trailing
 * newline. Returns false without writing when the file already holds the
 * identical bytes, so mtimes stay stable across no-op syncs.
 */
export async function saveState(
  statePath: string,
  state: SyncState,
): Promise<boolean> {
  const text = `${JSON.stringify(sortValue(state), null, 2)}\n`;
  try {
    if ((await readFile(statePath, 'utf8')) === text) {
      return false;
    }
  } catch {
    // Missing or unreadable existing file: fall through to the write.
  }
  await mkdir(dirname(statePath), { recursive: true });
  await writeFile(statePath, text);
  return true;
}
