import { describe, expect, it, vi } from 'vitest';

import {
  DrivePathResolver,
  assertInsideRoot,
  docLocalPaths,
  isFileId,
  safeSegment,
  sheetLocalPaths,
  slugify,
} from '../paths.js';

describe('isFileId', () => {
  it.each(['file-1', 'doc_A-9', '1aBcD-efGh_IJ'])('accepts %j', id => {
    expect(isFileId(id)).toBe(true);
  });

  it.each(['', '.', '..', '../x', 'a/b', 'a\\b', 'a.b', 'a b'])(
    'rejects %j',
    id => {
      expect(isFileId(id)).toBe(false);
    },
  );
});

describe('slugify', () => {
  it.each([
    ['Roadmap 2026', 'roadmap-2026'],
    ['  Weird -- Name!! (v2)  ', 'weird-name-v2'],
    ['under_scores and-dashes', 'under-scores-and-dashes'],
    ['', 'untitled'],
    ['!!!', 'untitled'],
    ['a'.repeat(80), 'a'.repeat(60)],
    [`${'b'.repeat(59)}-suffix`, 'b'.repeat(59)],
  ])('slugify(%j) -> %j', (input, expected) => {
    expect(slugify(input)).toBe(expected);
  });

  it('honors a custom length limit', () => {
    expect(slugify('one two three', 7)).toBe('one-two');
  });
});

describe('safeSegment', () => {
  it.each([
    ['Team Drive', 'Team Drive'],
    ['a/b\\c:d', 'a-b-c-d'],
    ['  spaced   out  ', 'spaced out'],
    ['trailing dots.. ', 'trailing dots'],
    ['', 'unnamed'],
    ['x'.repeat(100), 'x'.repeat(80)],
  ])('safeSegment(%j) -> %j', (input, expected) => {
    expect(safeSegment(input)).toBe(expected);
  });
});

describe('docLocalPaths', () => {
  it('maps a single-tab document to one file', () => {
    const paths = docLocalPaths('/Drive/Team Notes', 'My Doc', '1AbCdEfGhIj', [
      { tabId: 't.1', title: 'Tab 1' },
    ]);

    expect(paths).toEqual([
      { path: 'Drive/Team Notes/my-doc--1AbCdEfG.md', tabId: 't.1' },
    ]);
  });

  it('maps a multi-tab document to a directory with one file per tab', () => {
    const paths = docLocalPaths('/', 'My Doc', '1AbCdEfGhIj', [
      { tabId: 't.1', title: 'Overview' },
      { tabId: 't.2', title: 'Details' },
    ]);

    expect(paths).toEqual([
      { path: 'my-doc--1AbCdEfG/overview.md', tabId: 't.1' },
      { path: 'my-doc--1AbCdEfG/details.md', tabId: 't.2' },
    ]);
  });

  it('disambiguates colliding tab slugs with the tab id', () => {
    const paths = docLocalPaths('/', 'Doc', '1AbCdEfGhIj', [
      { tabId: 't.1', title: 'Same Name' },
      { tabId: 't.2', title: 'Same  name' },
    ]);

    expect(paths).toEqual([
      { path: 'doc--1AbCdEfG/same-name.md', tabId: 't.1' },
      { path: 'doc--1AbCdEfG/same-name--t.2.md', tabId: 't.2' },
    ]);
  });
});

describe('sheetLocalPaths', () => {
  it('maps every sheet tab to a csv in the sheet directory', () => {
    const paths = sheetLocalPaths('/Finance', 'Budget 2026', '9ZyXwVuTsR', [
      { tabId: '0', title: 'Summary' },
      { tabId: '812', title: 'Q1 Detail' },
    ]);

    expect(paths).toEqual([
      { path: 'Finance/budget-2026--9ZyXwVuT/summary.csv', tabId: '0' },
      { path: 'Finance/budget-2026--9ZyXwVuT/q1-detail.csv', tabId: '812' },
    ]);
  });
});

describe('assertInsideRoot', () => {
  it('accepts contained paths', () => {
    expect(() => {
      assertInsideRoot('/repo/gdrive', '/repo/gdrive/a/b.md');
    }).not.toThrow();
  });

  it.each([
    '/repo/gdrive/../secrets.txt',
    '/elsewhere/b.md',
    '/repo/gdrive2/x',
  ])('rejects %s', path => {
    expect(() => {
      assertInsideRoot('/repo/gdrive', path);
    }).toThrow('path escapes the output root');
  });
});

describe('DrivePathResolver', () => {
  it('resolves and caches folder chains', async () => {
    const lookup = vi.fn(async (id: string) => {
      if (id === 'child') {
        return { name: 'Child', parent: 'root' };
      }
      return { name: 'Shared Drive' };
    });
    const resolver = new DrivePathResolver(lookup);

    expect(await resolver.pathFor(['child'])).toBe('/Shared Drive/Child');
    expect(await resolver.pathFor(['child'])).toBe('/Shared Drive/Child');
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('returns / for files with no parents', async () => {
    const resolver = new DrivePathResolver(vi.fn());

    expect(await resolver.pathFor([])).toBe('/');
    expect(await resolver.pathFor(undefined)).toBe('/');
  });

  it('stops on unresolvable nodes', async () => {
    const lookup = vi.fn(async (id: string) => {
      return id === 'a' ? { name: 'A', parent: 'gone' } : undefined;
    });
    const resolver = new DrivePathResolver(lookup);

    expect(await resolver.pathFor(['a'])).toBe('/A');
  });

  it('gives up on parent cycles', async () => {
    const lookup = vi.fn(async (id: string) => {
      return { name: id, parent: id === 'x' ? 'y' : 'x' };
    });
    const resolver = new DrivePathResolver(lookup);

    const path = await resolver.pathFor(['x']);
    expect(path.startsWith('/')).toBe(true);
    expect(lookup.mock.calls.length).toBeLessThan(30);
  });

  it('propagates lookup failures without caching them', async () => {
    let calls = 0;
    const resolver = new DrivePathResolver(async () => {
      calls += 1;
      if (calls === 1) {
        throw new Error('flaky');
      }
      return { name: 'Team' };
    });

    await expect(resolver.pathFor(['f1'])).rejects.toThrow('flaky');
    expect(await resolver.pathFor(['f1'])).toBe('/Team');
  });
});
