import { isAbsolute, relative, resolve } from 'node:path';

export interface LocalTarget {
  readonly path: string;
  readonly tabId: string;
}

export interface TabName {
  readonly tabId: string;
  readonly title: string;
}

/**
 * Reduce a title to a lowercase hyphenated slug for use in file names.
 */
export function slugify(name: string, limit = 60): string {
  const slug = name
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, limit)
    .replace(/-+$/, '');
  return slug === '' ? 'untitled' : slug;
}

/**
 * Make one Drive folder name safe to use as a single path segment while
 * keeping it human readable.
 */
export function safeSegment(name: string): string {
  const segment = name
    .replace(/[/\\:]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[. ]+|[. ]+$/g, '')
    .slice(0, 80);
  return segment === '' ? 'unnamed' : segment;
}

function driveSegments(drivePath: string): ReadonlyArray<string> {
  return drivePath.split('/').filter(Boolean).map(safeSegment);
}

function tabFileNames(
  tabs: ReadonlyArray<TabName>,
  extension: string,
): ReadonlyArray<LocalTarget> {
  const used = new Set<string>();
  return tabs.map(tab => {
    let slug = slugify(tab.title, 40);
    if (used.has(slug)) {
      slug = `${slug}--${tab.tabId}`;
    }
    used.add(slug);
    return { path: `${slug}${extension}`, tabId: tab.tabId };
  });
}

/**
 * Compute output-root-relative paths for a document's tabs: a single file
 * for single-tab documents, a directory with one file per tab otherwise.
 * Paths always use forward slashes so the committed state is portable.
 */
export function docLocalPaths(
  drivePath: string,
  title: string,
  fileId: string,
  tabs: ReadonlyArray<TabName>,
): ReadonlyArray<LocalTarget> {
  const segments = driveSegments(drivePath);
  const base = `${slugify(title)}--${fileId.slice(0, 8)}`;
  if (tabs.length === 1) {
    const only = tabs[0] as TabName;
    return [{ path: [...segments, `${base}.md`].join('/'), tabId: only.tabId }];
  }
  return tabFileNames(tabs, '.md').map(target => ({
    path: [...segments, base, target.path].join('/'),
    tabId: target.tabId,
  }));
}

/**
 * Compute output-root-relative paths for a spreadsheet's tabs: always a
 * directory with one CSV per tab.
 */
export function sheetLocalPaths(
  drivePath: string,
  title: string,
  fileId: string,
  tabs: ReadonlyArray<TabName>,
): ReadonlyArray<LocalTarget> {
  const segments = driveSegments(drivePath);
  const base = `${slugify(title)}--${fileId.slice(0, 8)}`;
  return tabFileNames(tabs, '.csv').map(target => ({
    path: [...segments, base, target.path].join('/'),
    tabId: target.tabId,
  }));
}

/**
 * Guard every write and delete: the resolved path must be strictly inside
 * the output root.
 */
export function assertInsideRoot(root: string, path: string): void {
  const rel = relative(resolve(root), resolve(path));
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`path escapes the output root: ${path}`);
  }
}

const fileIdPattern = /^[A-Za-z0-9_-]+$/;

/**
 * Drive file IDs use only letters, digits, '-' and '_'. Checking this before
 * an ID becomes a path segment rules out values such as '..' or a path
 * separator, which would point outside the directory the ID is joined to.
 */
export function isFileId(value: string): boolean {
  return fileIdPattern.test(value);
}

export interface FolderInfo {
  readonly name?: string;
  readonly parent?: string;
}

export type FolderLookup = (id: string) => Promise<FolderInfo | undefined>;

/**
 * Resolve a file's Drive folder path from its parent chain, caching folder
 * lookups for the run. The lookup implementation supplies folder metadata
 * and the shared-drive-root fallback.
 */
export class DrivePathResolver {
  readonly #lookup: FolderLookup;
  readonly #cache = new Map<string, FolderInfo | undefined>();

  constructor(lookup: FolderLookup) {
    this.#lookup = lookup;
  }

  async pathFor(parents: ReadonlyArray<string> | undefined): Promise<string> {
    let node = parents?.[0];
    const parts: Array<string> = [];
    for (let depth = 0; node != null && depth < 20; depth += 1) {
      let info: FolderInfo | undefined;
      if (this.#cache.has(node)) {
        info = this.#cache.get(node);
      } else {
        info = await this.#lookup(node);
        this.#cache.set(node, info);
      }
      if (info?.name == null) {
        break;
      }
      parts.push(info.name);
      node = info.parent;
    }
    return `/${parts.reverse().join('/')}`;
  }
}
