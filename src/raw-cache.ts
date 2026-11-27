import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { isFileId } from './paths.js';
import type { DocTabMeta } from './types.js';

/**
 * The metadata cached beside a file's raw exports. Tab entries double as
 * the corpus data for link rewriting; sheets record gid as the tabId with
 * an empty heading map, plus the row limit that selected their tabs so a
 * config change invalidates the cache.
 */
export interface RawFileMeta {
  readonly drivePath: string;
  readonly kind: 'document' | 'spreadsheet';
  readonly maxSheetRows?: number;
  readonly modifiedTime: string;
  readonly owners: ReadonlyArray<string>;
  readonly skippedTabs: ReadonlyArray<string>;
  readonly tabs: ReadonlyArray<DocTabMeta>;
  readonly title: string;
  readonly url: string;
}

export interface RawTabContent {
  readonly content: string;
  readonly ext: 'md' | 'csv';
  readonly tabId: string;
}

/**
 * The gitignored cache of raw exports under cache/raw/<fileId>/. Output
 * files are re-derived from this cache every run, so link rewriting can
 * self-heal when the sync set changes without refetching unchanged files.
 */
export class RawCache {
  readonly #root: string;

  constructor(root: string) {
    this.#root = root;
  }

  /**
   * The cache directory for one file. The ID must look like a Drive ID so
   * the directory is always a direct child of the root: callers pass IDs
   * from the state file, and remove() deletes the directory recursively.
   */
  #dir(fileId: string): string {
    if (!isFileId(fileId)) {
      throw new Error(`invalid file id: ${JSON.stringify(fileId)}`);
    }
    return join(this.#root, fileId);
  }

  async read(fileId: string): Promise<RawFileMeta | undefined> {
    let text: string;
    try {
      text = await readFile(join(this.#dir(fileId), 'meta.json'), 'utf8');
    } catch {
      return undefined;
    }
    try {
      return JSON.parse(text) as RawFileMeta;
    } catch {
      return undefined;
    }
  }

  async readTab(
    fileId: string,
    tabId: string,
    ext: 'md' | 'csv',
  ): Promise<string> {
    return readFile(join(this.#dir(fileId), `${tabId}.${ext}`), 'utf8');
  }

  /**
   * Replace the cached copy of one file: wipe the directory, then write
   * every tab and the metadata.
   */
  async write(
    fileId: string,
    meta: RawFileMeta,
    tabs: ReadonlyArray<RawTabContent>,
  ): Promise<void> {
    const dir = this.#dir(fileId);
    await rm(dir, { force: true, recursive: true });
    await mkdir(dir, { recursive: true });
    for (const tab of tabs) {
      await writeFile(join(dir, `${tab.tabId}.${tab.ext}`), tab.content);
    }
    await writeFile(
      join(dir, 'meta.json'),
      `${JSON.stringify(meta, null, 2)}\n`,
    );
  }

  async remove(fileId: string): Promise<void> {
    await rm(this.#dir(fileId), { force: true, recursive: true });
  }
}
