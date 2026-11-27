import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ApiError } from '../google-client.js';
import { RawCache } from '../raw-cache.js';
import { loadState } from '../state.js';
import { runSync, type SyncOptions, type SyncReport } from '../sync.js';
import type { Config, DriveFileMeta, GoogleApi, Rule } from '../types.js';

const now = new Date('2026-08-28T12:00:00.000Z');

const docMime = 'application/vnd.google-apps.document';
const sheetMime = 'application/vnd.google-apps.spreadsheet';

interface FakeDocTab {
  readonly tabId: string;
  readonly title: string;
  readonly headings: Readonly<Record<string, string>>;
  content: string;
}

interface FakeDoc {
  readonly id: string;
  title: string;
  matches: Array<string>;
  parents: Array<string>;
  modifiedTime: string;
  trashed: boolean;
  tabs: Array<FakeDocTab>;
  exportError?: Error;
}

interface FakeSheetTab {
  readonly gid: string;
  readonly title: string;
  readonly rowCount: number;
  readonly values: Array<Array<string>>;
}

interface FakeSheet {
  readonly id: string;
  title: string;
  matches: Array<string>;
  parents: Array<string>;
  modifiedTime: string;
  trashed: boolean;
  tabs: Array<FakeSheetTab>;
}

interface FakeOther {
  readonly id: string;
  readonly title: string;
  readonly mimeType: string;
  matches: Array<string>;
}

class FakeDrive {
  docs: Array<FakeDoc> = [];
  sheets: Array<FakeSheet> = [];
  others: Array<FakeOther> = [];
  folders: Record<string, { name: string; parent?: string }> = {};
  listError: Error | undefined;
  getFileErrors: Record<string, Error> = {};
  getFolderErrors: Record<string, Error> = {};

  #meta(
    file: FakeDoc | FakeSheet | FakeOther,
    mimeType: string,
  ): DriveFileMeta {
    const timed = file as { modifiedTime?: string; parents?: Array<string> };
    return {
      id: file.id,
      mimeType,
      modifiedTime: timed.modifiedTime ?? '2026-08-20T00:00:00.000Z',
      name: file.title,
      owners: ['owner@example.com'],
      parents: timed.parents ?? [],
      trashed: (file as { trashed?: boolean }).trashed ?? false,
      webViewLink: `https://docs.google.com/d/${file.id}`,
    };
  }

  #all(): Array<{ file: FakeDoc | FakeSheet | FakeOther; mimeType: string }> {
    return [
      ...this.docs.map(file => ({ file, mimeType: docMime })),
      ...this.sheets.map(file => ({ file, mimeType: sheetMime })),
      ...this.others.map(file => ({ file, mimeType: file.mimeType })),
    ];
  }

  readonly api: GoogleApi = {
    batchGetValues: async (spreadsheetId, titles) => {
      const sheet = this.sheets.find(entry => entry.id === spreadsheetId);
      if (sheet == null) {
        throw new ApiError(404, 'sheet not found');
      }
      return titles.map(title => {
        const quoted = /^'(.*)'$/.exec(title)?.[1] ?? title;
        const tab = sheet.tabs.find(
          entry => entry.title === quoted.replaceAll("''", "'"),
        );
        return tab?.values ?? [];
      });
    },
    exportDocTab: async (documentId, tabId) => {
      const doc = this.docs.find(entry => entry.id === documentId);
      if (doc == null) {
        throw new ApiError(404, 'doc not found');
      }
      if (doc.exportError != null) {
        throw doc.exportError;
      }
      const tab = doc.tabs.find(entry => entry.tabId === tabId);
      if (tab == null) {
        throw new ApiError(404, 'tab not found');
      }
      return tab.content;
    },
    getDocumentTabs: async documentId => {
      const doc = this.docs.find(entry => entry.id === documentId);
      if (doc == null) {
        throw new ApiError(404, 'doc not found');
      }
      return doc.tabs.map(tab => ({
        headings: tab.headings,
        tabId: tab.tabId,
        title: tab.title,
      }));
    },
    getFile: async fileId => {
      const injected = this.getFileErrors[fileId];
      if (injected != null) {
        throw injected;
      }
      const found = this.#all().find(entry => entry.file.id === fileId);
      if (found == null) {
        throw new ApiError(404, 'file not found');
      }
      return this.#meta(found.file, found.mimeType);
    },
    getFolder: async folderId => {
      const injected = this.getFolderErrors[folderId];
      if (injected != null) {
        throw injected;
      }
      const folder = this.folders[folderId];
      if (folder == null) {
        return undefined;
      }
      return folder.parent == null
        ? { name: folder.name }
        : { name: folder.name, parent: folder.parent };
    },
    getSheetTabs: async spreadsheetId => {
      const sheet = this.sheets.find(entry => entry.id === spreadsheetId);
      if (sheet == null) {
        throw new ApiError(404, 'sheet not found');
      }
      return sheet.tabs.map(tab => ({
        gid: tab.gid,
        rowCount: tab.rowCount,
        title: tab.title,
      }));
    },
    listFiles: async query => {
      if (this.listError != null) {
        throw this.listError;
      }
      const token = /contains '(.+?)'/.exec(query)?.[1];
      return this.#all()
        .filter(entry => !('trashed' in entry.file && entry.file.trashed))
        .filter(entry =>
          token == null
            ? false
            : ((entry.file as { matches?: Array<string> }).matches?.includes(
                token,
              ) ?? false),
        )
        .map(entry => this.#meta(entry.file, entry.mimeType));
    },
  };
}

const docAId = 'doc-aaaa-000000000000001';
const docBId = 'doc-bbbb-000000000000002';
const sheetId = 'sheet-cc-000000000000003';

function makeDrive(): FakeDrive {
  const drive = new FakeDrive();
  drive.folders = { 'folder-1': { name: 'Team Notes' } };
  drive.docs = [
    {
      id: docAId,
      matches: ['alpha'],
      modifiedTime: '2026-08-20T00:00:00.000Z',
      parents: ['folder-1'],
      tabs: [
        {
          content:
            '## **Overview Heading**\n\n' +
            `See [target](https://docs.google.com/document/d/${docBId}/edit#heading=h.x) ` +
            `and [data](https://docs.google.com/spreadsheets/d/${sheetId}/edit?gid=0#gid=0) ` +
            'plus [details](?tab=t.2) and [overview]()\n',
          headings: {},
          tabId: 't.1',
          title: 'Overview',
        },
        {
          content: '# Details\n\nBody\n',
          headings: {},
          tabId: 't.2',
          title: 'Details',
        },
      ],
      title: 'My Doc',
      trashed: false,
    },
    {
      id: docBId,
      matches: ['alpha'],
      modifiedTime: '2026-08-20T00:00:00.000Z',
      parents: [],
      tabs: [
        {
          content: '# Target\n\n## Target Heading\n\nBody\n',
          headings: { 'h.x': 'Target Heading' },
          tabId: 't.1',
          title: 'Main',
        },
      ],
      title: 'Target Doc',
      trashed: false,
    },
  ];
  drive.sheets = [
    {
      id: sheetId,
      matches: ['alpha'],
      modifiedTime: '2026-08-20T00:00:00.000Z',
      parents: [],
      tabs: [
        {
          gid: '0',
          rowCount: 2,
          title: 'Data',
          values: [
            ['Name', 'Count'],
            ['a', '1'],
          ],
        },
      ],
      title: 'Budget',
      trashed: false,
    },
  ];
  return drive;
}

describe('runSync', () => {
  let dir: string;
  let drive: FakeDrive;

  beforeEach(async () => {
    dir = await mkdtemp(resolve('cache/tmp/sync-'));
    drive = makeDrive();
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  function makeConfig(rules: ReadonlyArray<Rule>): Config {
    return {
      maxSheetRows: 20000,
      output: join(dir, 'gdrive'),
      rules,
      statePath: join(dir, 'state.json'),
      tweaks: [],
    };
  }

  async function sync(
    rules: ReadonlyArray<Rule>,
    extras: Partial<SyncOptions> = {},
  ): Promise<SyncReport> {
    return runSync({
      api: drive.api,
      config: makeConfig(rules),
      now,
      rawCache: new RawCache(join(dir, 'cache', 'raw')),
      workingDirectory: dir,
      ...extras,
    });
  }

  const alphaAuto: Rule = {
    name: 'alpha',
    remove: 'auto',
    select: { fullText: 'alpha' },
  };
  const alphaManual: Rule = { ...alphaAuto, remove: 'manual' };

  const overviewPath = 'gdrive/Team Notes/my-doc--doc-aaaa/overview.md';
  const targetPath = 'gdrive/target-doc--doc-bbbb.md';
  const csvPath = 'gdrive/budget--sheet-cc/data.csv';

  it('writes documents, sheets, links, frontmatter and state on first sync', async () => {
    const report = await sync([alphaAuto]);

    expect(report.fetched).toBe(3);
    expect(report.problems).toEqual([]);

    const overview = await readFile(join(dir, overviewPath), 'utf8');
    expect(overview).toContain('title: My Doc');
    expect(overview).toContain('tab: Overview');
    expect(overview).toContain('drivePath: /Team Notes');
    // Drive's modifiedTime is document-wide, so carrying it in every tab
    // file would rewrite all of them whenever any one tab changes.
    expect(overview).not.toContain('modified:');
    expect(overview).toContain('## Overview Heading');
    expect(overview).toContain(
      '[target](<../../target-doc--doc-bbbb.md#:~:text=Target Heading>)',
    );
    expect(overview).toContain('[data](<../../budget--sheet-cc/data.csv>)');
    expect(overview).toContain('[details](<details.md>)');
    expect(overview).toContain('[overview](<overview.md>)');

    const target = await readFile(join(dir, targetPath), 'utf8');
    expect(target).toContain('title: Target Doc');
    expect(target).not.toContain('tab:');

    expect(await readFile(join(dir, csvPath), 'utf8')).toBe(
      'Name,Count\na,1\n',
    );

    const state = await loadState(join(dir, 'state.json'));
    expect(state.files[docAId]).toMatchObject({
      kind: 'document',
      paths: [overviewPath, 'gdrive/Team Notes/my-doc--doc-aaaa/details.md'],
      rules: ['alpha'],
      status: 'ok',
    });
    expect(state.files[sheetId]).toMatchObject({ kind: 'spreadsheet' });
  });

  it('reruns as a no-op with stable mtimes', async () => {
    await sync([alphaAuto]);
    const before = await stat(join(dir, overviewPath));

    const report = await sync([alphaAuto]);

    expect(report.fetched).toBe(0);
    expect(report.cached).toBe(3);
    expect(report.written).toBe(0);
    expect(report.unchanged).toBe(4);
    expect(report.stateChanged).toBe(false);
    const after = await stat(join(dir, overviewPath));
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });

  it('refetches only modified files', async () => {
    await sync([alphaAuto]);
    const docA = drive.docs[0] as FakeDoc;
    docA.modifiedTime = '2026-08-27T00:00:00.000Z';
    (docA.tabs[1] as FakeDocTab).content = '# Details\n\nNew body\n';

    const report = await sync([alphaAuto]);

    expect(report.fetched).toBe(1);
    expect(report.cached).toBe(2);
    expect(
      await readFile(
        join(dir, 'gdrive/Team Notes/my-doc--doc-aaaa/details.md'),
        'utf8',
      ),
    ).toContain('New body');
  });

  it('migrates paths on rename and re-points links without refetching', async () => {
    await sync([alphaAuto]);
    const docB = drive.docs[1] as FakeDoc;
    docB.title = 'Renamed Doc';
    docB.modifiedTime = '2026-08-27T00:00:00.000Z';

    const report = await sync([alphaAuto]);

    expect(report.fetched).toBe(1);
    await expect(readFile(join(dir, targetPath), 'utf8')).rejects.toThrow();
    const renamed = await readFile(
      join(dir, 'gdrive/renamed-doc--doc-bbbb.md'),
      'utf8',
    );
    expect(renamed).toContain('title: Renamed Doc');
    const overview = await readFile(join(dir, overviewPath), 'utf8');
    expect(overview).toContain(
      '[target](<../../renamed-doc--doc-bbbb.md#:~:text=Target Heading>)',
    );
  });

  it('removes files no auto rule claims and restores original links', async () => {
    await sync([alphaAuto]);
    (drive.docs[1] as FakeDoc).matches = [];

    const report = await sync([alphaAuto]);

    expect(report.removedPaths).toEqual([targetPath]);
    await expect(readFile(join(dir, targetPath), 'utf8')).rejects.toThrow();
    const state = await loadState(join(dir, 'state.json'));
    expect(state.files[docBId]).toBeUndefined();
    const overview = await readFile(join(dir, overviewPath), 'utf8');
    expect(overview).toContain(
      `[target](https://docs.google.com/document/d/${docBId}/edit#heading=h.x)`,
    );
  });

  it('keeps files under manual rules when they stop matching', async () => {
    await sync([alphaManual]);
    (drive.docs[1] as FakeDoc).matches = [];

    const report = await sync([alphaManual]);

    expect(report.removedPaths).toEqual([]);
    expect(await readFile(join(dir, targetPath), 'utf8')).toContain('Target');
    const state = await loadState(join(dir, 'state.json'));
    expect(state.files[docBId]).toMatchObject({
      rules: ['alpha'],
      status: 'ok',
    });
  });

  it('drops only the files a manual rule no longer matches when switched to auto', async () => {
    // The documented way to clear out a manual rule without deleting it:
    // set it to auto, sync, then set it back.
    await sync([alphaManual]);
    (drive.docs[1] as FakeDoc).matches = [];
    await sync([alphaManual]);

    const asAuto = await sync([alphaAuto]);

    expect(asAuto.removedPaths).toEqual([targetPath]);
    expect(asAuto.fetched).toBe(0);
    expect(await readFile(join(dir, overviewPath), 'utf8')).toContain(
      'title: My Doc',
    );

    const backToManual = await sync([alphaManual]);

    expect(backToManual.removedPaths).toEqual([]);
    expect(backToManual.fetched).toBe(0);
    const state = await loadState(join(dir, 'state.json'));
    expect(Object.keys(state.files).sort()).toEqual([docAId, sheetId].sort());
  });

  it('removes trashed files even under manual rules', async () => {
    await sync([alphaManual]);
    const docB = drive.docs[1] as FakeDoc;
    docB.matches = [];
    docB.trashed = true;

    const report = await sync([alphaManual]);

    expect(report.removedPaths).toEqual([targetPath]);
    const state = await loadState(join(dir, 'state.json'));
    expect(state.files[docBId]).toBeUndefined();
  });

  it('blocks all removals when any fetch fails transiently', async () => {
    await sync([alphaAuto]);
    const docA = drive.docs[0] as FakeDoc;
    const docB = drive.docs[1] as FakeDoc;
    docA.modifiedTime = '2026-08-27T00:00:00.000Z';
    docA.exportError = new ApiError(500, 'backend blew up');
    docB.matches = [];

    const report = await sync([alphaAuto]);

    expect(report.problems).toEqual([
      { error: 'backend blew up', fileId: docAId, title: 'My Doc' },
    ]);
    expect(report.removedPaths).toEqual([]);
    expect(await readFile(join(dir, targetPath), 'utf8')).toContain('Target');
    const state = await loadState(join(dir, 'state.json'));
    expect(state.files[docAId]?.status).toBe('exportfail');
    expect(state.files[docAId]?.paths.length).toBeGreaterThan(0);
  });

  it('keeps paths and blocks removals when a folder lookup fails transiently', async () => {
    await sync([alphaAuto]);
    drive.getFolderErrors['folder-1'] = new ApiError(500, 'folder down');
    (drive.docs[1] as FakeDoc).matches = [];

    const report = await sync([alphaAuto]);

    expect(report.problems).toEqual([
      { error: 'folder down', fileId: docAId, title: 'My Doc' },
    ]);
    expect(report.removedPaths).toEqual([]);
    expect(await readFile(join(dir, overviewPath), 'utf8')).toContain(
      'Overview',
    );
    expect(await readFile(join(dir, targetPath), 'utf8')).toContain('Target');
    const state = await loadState(join(dir, 'state.json'));
    expect(state.files[docAId]).toMatchObject({
      paths: [overviewPath, 'gdrive/Team Notes/my-doc--doc-aaaa/details.md'],
      status: 'exportfail',
    });
  });

  it('keeps paths when a parent folder cannot be resolved', async () => {
    await sync([alphaAuto]);
    drive.getFolderErrors['folder-1'] = new ApiError(404, 'parent hidden');

    const report = await sync([alphaAuto]);

    expect(report.problems).toEqual([
      { error: 'parent hidden', fileId: docAId, title: 'My Doc' },
    ]);
    expect(await readFile(join(dir, overviewPath), 'utf8')).toContain(
      'Overview',
    );
    const state = await loadState(join(dir, 'state.json'));
    expect(state.files[docAId]?.paths).toEqual([
      overviewPath,
      'gdrive/Team Notes/my-doc--doc-aaaa/details.md',
    ]);
  });

  it('records a problem without a state entry when a folder lookup fails for a new file', async () => {
    drive.getFolderErrors['folder-1'] = new ApiError(500, 'folder down');

    const report = await sync([alphaAuto]);

    expect(report.problems).toEqual([
      { error: 'folder down', fileId: docAId, title: 'My Doc' },
    ]);
    const state = await loadState(join(dir, 'state.json'));
    expect(state.files[docAId]).toBeUndefined();
    expect(state.files[docBId]?.status).toBe('ok');
  });

  it('blocks removals when a rule query fails', async () => {
    await sync([alphaAuto]);
    drive.listError = new ApiError(500, 'search down');

    const report = await sync([alphaAuto]);

    expect(report.degraded).toBe(true);
    expect(report.ruleFailures).toEqual([
      { error: 'search down', rule: 'alpha' },
    ]);
    expect(report.removedPaths).toEqual([]);
    expect(await readFile(join(dir, targetPath), 'utf8')).toContain('Target');
  });

  it('logs skipped kinds without failing the run', async () => {
    drive.others = [
      {
        id: 'pdf-dddd-000000000000004',
        matches: ['alpha'],
        mimeType: 'application/pdf',
        title: 'Some PDF',
      },
    ];

    const report = await sync([alphaAuto]);

    expect(report.skipped).toEqual([
      {
        fileId: 'pdf-dddd-000000000000004',
        mimeType: 'application/pdf',
        title: 'Some PDF',
      },
    ]);
    const state = await loadState(join(dir, 'state.json'));
    expect(state.files['pdf-dddd-000000000000004']).toMatchObject({
      kind: 'other',
      paths: [],
      status: 'skipped',
    });
  });

  it('keeps files whose rules are gone from the config and reports them', async () => {
    await sync([alphaAuto]);

    const report = await sync([
      { name: 'beta', remove: 'auto', select: { fullText: 'beta' } },
    ]);

    expect(report.removedPaths).toEqual([]);
    expect([...report.orphaned].sort()).toEqual(
      [docAId, docBId, sheetId].sort(),
    );
    expect(await readFile(join(dir, targetPath), 'utf8')).toContain('Target');
  });

  it('keeps a file when its remaining auto rule stops matching and its other rule is gone', async () => {
    const betaAuto: Rule = {
      name: 'beta',
      remove: 'auto',
      select: { fullText: 'beta' },
    };
    (drive.docs[1] as FakeDoc).matches = ['alpha', 'beta'];
    await sync([alphaAuto, betaAuto]);
    (drive.docs[1] as FakeDoc).matches = [];

    const report = await sync([alphaAuto]);

    expect(report.removedPaths).toEqual([]);
    expect(report.orphaned).toEqual([docBId]);
    expect(await readFile(join(dir, targetPath), 'utf8')).toContain('Target');
  });

  it('reports and logs oversized sheet tabs on every run', async () => {
    (drive.sheets[0] as FakeSheet).tabs.push({
      gid: '99',
      rowCount: 50000,
      title: 'Huge',
      values: [['x']],
    });
    const config = { ...makeConfig([alphaAuto]), maxSheetRows: 100 };
    const lines: Array<string> = [];

    const report = await sync([alphaAuto], {
      config,
      log: line => {
        lines.push(line);
      },
    });

    expect(report.skippedTabs).toEqual([
      { fileId: sheetId, tabs: ['Huge'], title: 'Budget' },
    ]);
    expect(lines).toContain('skipping Budget tab Huge (over maxSheetRows)');

    const rerun = await sync([alphaAuto], { config });

    expect(rerun.cached).toBe(3);
    expect(rerun.skippedTabs).toEqual([
      { fileId: sheetId, tabs: ['Huge'], title: 'Budget' },
    ]);
  });

  it('skips sheet tabs over maxSheetRows', async () => {
    (drive.sheets[0] as FakeSheet).tabs.push({
      gid: '99',
      rowCount: 50000,
      title: 'Huge',
      values: [['x']],
    });

    await sync([alphaAuto], {
      config: { ...makeConfig([alphaAuto]), maxSheetRows: 100 },
    });

    await expect(
      readFile(join(dir, 'gdrive/budget--sheet-cc/huge.csv'), 'utf8'),
    ).rejects.toThrow();
    expect(await readFile(join(dir, csvPath), 'utf8')).toBe(
      'Name,Count\na,1\n',
    );
  });

  it('points heading fragments at tweaked destination text', async () => {
    const config: Config = {
      ...makeConfig([alphaAuto]),
      tweaks: [{ regExp: /Target Heading/g, replacement: 'Public Heading' }],
    };

    await sync([alphaAuto], { config });

    expect(await readFile(join(dir, targetPath), 'utf8')).toContain(
      '## Public Heading',
    );
    const overview = await readFile(join(dir, overviewPath), 'utf8');
    expect(overview).toContain(
      '[target](<../../target-doc--doc-bbbb.md#:~:text=Public Heading>)',
    );
  });

  it('matches anchored heading tweaks against the destination markdown', async () => {
    const config: Config = {
      ...makeConfig([alphaAuto]),
      tweaks: [{ regExp: /^## Target/gm, replacement: '## Known' }],
    };

    await sync([alphaAuto], { config });

    expect(await readFile(join(dir, targetPath), 'utf8')).toContain(
      '## Known Heading',
    );
    const overview = await readFile(join(dir, overviewPath), 'utf8');
    expect(overview).toContain(
      '[target](<../../target-doc--doc-bbbb.md#:~:text=Known Heading>)',
    );
  });

  it('drops heading fragments a tweak deletes entirely', async () => {
    const config: Config = {
      ...makeConfig([alphaAuto]),
      tweaks: [{ regExp: /Target Heading/g, replacement: '' }],
    };

    await sync([alphaAuto], { config });

    const overview = await readFile(join(dir, overviewPath), 'utf8');
    expect(overview).toContain('[target](<../../target-doc--doc-bbbb.md>)');
  });

  it('refetches sheets when a raised maxSheetRows admits skipped tabs', async () => {
    (drive.sheets[0] as FakeSheet).tabs.push({
      gid: '99',
      rowCount: 500,
      title: 'Huge',
      values: [['x']],
    });
    await sync([alphaAuto], {
      config: { ...makeConfig([alphaAuto]), maxSheetRows: 100 },
    });
    const hugePath = join(dir, 'gdrive/budget--sheet-cc/huge.csv');
    await expect(readFile(hugePath, 'utf8')).rejects.toThrow();

    const report = await sync([alphaAuto]);

    expect(report.fetched).toBe(1);
    expect(await readFile(hugePath, 'utf8')).toBe('x\n');
  });

  it('refetches sheets when a lowered maxSheetRows drops tabs', async () => {
    (drive.sheets[0] as FakeSheet).tabs.push({
      gid: '99',
      rowCount: 500,
      title: 'Huge',
      values: [['x']],
    });
    await sync([alphaAuto]);
    const hugePath = join(dir, 'gdrive/budget--sheet-cc/huge.csv');
    expect(await readFile(hugePath, 'utf8')).toBe('x\n');

    const report = await sync([alphaAuto], {
      config: { ...makeConfig([alphaAuto]), maxSheetRows: 100 },
    });

    expect(report.fetched).toBe(1);
    await expect(readFile(hugePath, 'utf8')).rejects.toThrow();
    expect(await readFile(join(dir, csvPath), 'utf8')).toBe(
      'Name,Count\na,1\n',
    );
  });

  it('reports sheets as would-fetch in a dry run when maxSheetRows changed', async () => {
    await sync([alphaAuto]);

    const report = await sync([alphaAuto], {
      config: { ...makeConfig([alphaAuto]), maxSheetRows: 100 },
      dryRun: true,
    });

    expect(report.dryRun?.wouldFetch).toEqual([sheetId]);
  });

  it('reports a dry run without writing anything', async () => {
    const report = await sync([alphaAuto], { dryRun: true });

    expect([...(report.dryRun?.wouldFetch ?? [])].sort()).toEqual(
      [docAId, docBId, sheetId].sort(),
    );
    await expect(readFile(join(dir, 'state.json'), 'utf8')).rejects.toThrow();
    await expect(readFile(join(dir, overviewPath), 'utf8')).rejects.toThrow();
  });

  it('reports removals in a dry run without deleting', async () => {
    await sync([alphaAuto]);
    (drive.docs[1] as FakeDoc).matches = [];

    const report = await sync([alphaAuto], { dryRun: true });

    expect(report.dryRun?.wouldRemove).toEqual([docBId]);
    expect(await readFile(join(dir, targetPath), 'utf8')).toContain('Target');
  });

  it('reports no removals in a degraded dry run', async () => {
    await sync([alphaAuto]);
    drive.listError = new ApiError(500, 'search down');

    const report = await sync([alphaAuto], { dryRun: true });

    expect(report.degraded).toBe(true);
    expect(report.dryRun?.wouldRemove).toEqual([]);
  });

  it('checks sticky manual claims for staleness in a dry run', async () => {
    await sync([alphaManual]);
    const docB = drive.docs[1] as FakeDoc;
    docB.matches = [];
    docB.modifiedTime = '2026-08-27T00:00:00.000Z';

    const report = await sync([alphaManual], { dryRun: true });

    expect(report.dryRun?.wouldFetch).toEqual([docBId]);
  });

  it('reports vanished sticky manual files as removable in a dry run', async () => {
    await sync([alphaManual]);
    drive.docs = drive.docs.filter(doc => doc.id !== docBId);

    const report = await sync([alphaManual], { dryRun: true });

    expect(report.dryRun?.wouldRemove).toEqual([docBId]);
    expect(report.dryRun?.wouldFetch).toEqual([]);
  });

  it('reports trashed sticky manual files as removable in a dry run', async () => {
    await sync([alphaManual]);
    const docB = drive.docs[1] as FakeDoc;
    docB.matches = [];
    docB.trashed = true;

    const report = await sync([alphaManual], { dryRun: true });

    expect(report.dryRun?.wouldRemove).toEqual([docBId]);
    expect(report.dryRun?.wouldFetch).toEqual([]);
  });

  it('ignores never-synced trashed files in a dry run', async () => {
    (drive.docs[1] as FakeDoc).trashed = true;
    const pinned: Rule = {
      name: 'pin',
      remove: 'auto',
      select: { ids: [docBId] },
    };

    const report = await sync([pinned], { dryRun: true });

    expect(report.dryRun?.wouldFetch).toEqual([]);
    expect(report.dryRun?.wouldRemove).toEqual([]);
  });

  it('blocks dry-run removals on transient sticky lookup failures', async () => {
    const beta: Rule = {
      name: 'beta',
      remove: 'manual',
      select: { fullText: 'beta' },
    };
    (drive.docs[1] as FakeDoc).matches = ['beta'];
    await sync([alphaAuto, beta]);
    (drive.docs[0] as FakeDoc).matches = [];
    (drive.docs[1] as FakeDoc).matches = [];
    drive.getFileErrors[docBId] = new ApiError(500, 'lookup down');

    const report = await sync([alphaAuto, beta], { dryRun: true });

    expect(report.problems).toEqual([
      { error: 'lookup down', fileId: docBId, title: 'Target Doc' },
    ]);
    expect(report.dryRun?.wouldRemove).toEqual([]);
  });

  it('removes files that vanish from Drive under a manual rule', async () => {
    await sync([alphaManual]);
    drive.docs = drive.docs.filter(doc => doc.id !== docBId);

    const report = await sync([alphaManual]);

    expect(report.removedPaths).toEqual([targetPath]);
    const state = await loadState(join(dir, 'state.json'));
    expect(state.files[docBId]).toBeUndefined();
  });

  it('removes files that become forbidden under a manual rule', async () => {
    await sync([alphaManual]);
    (drive.docs[1] as FakeDoc).matches = [];
    drive.getFileErrors[docBId] = new ApiError(403, 'forbidden', [
      'insufficientFilePermissions',
    ]);

    const report = await sync([alphaManual]);

    expect(report.removedPaths).toEqual([targetPath]);
  });

  it('keeps every file when an under-scoped token makes lookups 403', async () => {
    await sync([alphaManual]);
    (drive.docs[0] as FakeDoc).matches = [];
    (drive.docs[1] as FakeDoc).matches = [];
    for (const doc of drive.docs) {
      drive.getFileErrors[doc.id] = new ApiError(403, 'scope', [
        'insufficientPermissions',
        'ACCESS_TOKEN_SCOPE_INSUFFICIENT',
      ]);
    }

    const report = await sync([alphaManual]);

    expect(report.removedPaths).toEqual([]);
    expect(report.problems).toHaveLength(2);
    const state = await loadState(join(dir, 'state.json'));
    expect(state.files[docBId]?.status).toBe('exportfail');
    expect(await readFile(join(dir, targetPath), 'utf8')).toContain('Target');
  });

  it('treats a 403 without a per-file reason during export as a problem', async () => {
    await sync([alphaAuto]);
    const docB = drive.docs[1] as FakeDoc;
    docB.modifiedTime = '2026-08-27T00:00:00.000Z';
    docB.exportError = new ApiError(403, 'export denied');

    const report = await sync([alphaAuto]);

    expect(report.problems).toHaveLength(1);
    expect(report.removedPaths).toEqual([]);
    expect(await readFile(join(dir, targetPath), 'utf8')).toContain('Target');
  });

  it('treats a 403 during export as gone from Drive', async () => {
    await sync([alphaAuto]);
    const docB = drive.docs[1] as FakeDoc;
    docB.modifiedTime = '2026-08-27T00:00:00.000Z';
    docB.exportError = new ApiError(403, 'no access', [
      'insufficientFilePermissions',
    ]);

    const report = await sync([alphaAuto]);

    expect(report.problems).toEqual([]);
    expect(report.removedPaths).toEqual([targetPath]);
  });

  it('records a problem without a state entry when a new file fails', async () => {
    (drive.docs[0] as FakeDoc).exportError = new ApiError(500, 'flaky');

    const report = await sync([alphaAuto]);

    expect(report.problems).toHaveLength(1);
    const state = await loadState(join(dir, 'state.json'));
    expect(state.files[docAId]).toBeUndefined();
    expect(state.files[docBId]?.status).toBe('ok');
  });

  it('prunes empty directories after removals', async () => {
    await sync([alphaAuto]);
    (drive.docs[0] as FakeDoc).matches = [];

    const report = await sync([alphaAuto]);

    expect(report.removedPaths).toHaveLength(2);
    await expect(stat(join(dir, 'gdrive', 'Team Notes'))).rejects.toThrow();
  });

  it('would refetch everything in a forced dry run', async () => {
    await sync([alphaAuto]);

    const report = await sync([alphaAuto], { dryRun: true, force: true });

    expect([...(report.dryRun?.wouldFetch ?? [])].sort()).toEqual(
      [docAId, docBId, sheetId].sort(),
    );
  });

  it('reports gone pinned files as removable in a dry run', async () => {
    const pinned: Rule = {
      name: 'pinned',
      remove: 'manual',
      select: { ids: [docBId] },
    };
    await sync([alphaAuto, pinned]);
    drive.docs = drive.docs.filter(doc => doc.id !== docBId);

    const report = await sync([alphaAuto, pinned], { dryRun: true });

    expect(report.dryRun?.wouldRemove).toEqual([docBId]);
  });

  it('logs skips, removals and problems', async () => {
    await sync([alphaAuto]);
    const lines: Array<string> = [];
    const log = (line: string): void => {
      lines.push(line);
    };
    drive.others = [
      {
        id: 'pdf-dddd-000000000000004',
        matches: ['alpha'],
        mimeType: 'application/pdf',
        title: 'Some PDF',
      },
    ];
    (drive.docs[1] as FakeDoc).matches = [];

    const report = await sync([alphaAuto], { log });

    expect(report.removedPaths).toEqual([targetPath]);
    expect(lines.some(line => line.startsWith('skipping Some PDF'))).toBe(true);
    expect(lines.some(line => line.startsWith('removed gdrive/'))).toBe(true);

    (drive.docs[0] as FakeDoc).modifiedTime = '2026-08-27T00:00:00.000Z';
    (drive.docs[0] as FakeDoc).exportError = new ApiError(500, 'flaky');
    await sync([alphaAuto], { log });

    expect(lines.some(line => line.startsWith('problem: My Doc'))).toBe(true);
  });

  it('marks sticky files exportfail on transient lookup failures', async () => {
    await sync([alphaManual]);
    (drive.docs[1] as FakeDoc).matches = [];
    drive.getFileErrors[docBId] = new ApiError(500, 'lookup down');

    const report = await sync([alphaManual]);

    expect(report.problems).toEqual([
      { error: 'lookup down', fileId: docBId, title: 'Target Doc' },
    ]);
    const state = await loadState(join(dir, 'state.json'));
    expect(state.files[docBId]?.status).toBe('exportfail');
    expect(await readFile(join(dir, targetPath), 'utf8')).toContain('Target');
  });

  it('ignores trashed files that were never synced', async () => {
    (drive.docs[1] as FakeDoc).trashed = true;
    const pinned: Rule = {
      name: 'pin',
      remove: 'auto',
      select: { ids: [docBId] },
    };

    const report = await sync([pinned]);

    expect(report.problems).toEqual([]);
    const state = await loadState(join(dir, 'state.json'));
    expect(state.files[docBId]).toBeUndefined();
  });

  it('ignores files that disappear during their first fetch', async () => {
    (drive.docs[1] as FakeDoc).exportError = new ApiError(403, 'revoked', [
      'insufficientFilePermissions',
    ]);

    const report = await sync([alphaAuto]);

    expect(report.problems).toEqual([]);
    const state = await loadState(join(dir, 'state.json'));
    expect(state.files[docBId]).toBeUndefined();
    expect(state.files[docAId]?.status).toBe('ok');
  });

  it('keeps the previous entry when the cache is gone and the fetch fails', async () => {
    await sync([alphaAuto]);
    await rm(join(dir, 'cache', 'raw', docBId), {
      force: true,
      recursive: true,
    });
    (drive.docs[1] as FakeDoc).exportError = new ApiError(500, 'flaky');

    const report = await sync([alphaAuto]);

    expect(report.problems).toHaveLength(1);
    const state = await loadState(join(dir, 'state.json'));
    expect(state.files[docBId]?.status).toBe('exportfail');
    expect(state.files[docBId]?.paths).toEqual([targetPath]);
  });

  it('keeps gone entries with their status when removals are blocked', async () => {
    await sync([alphaAuto]);
    const docA = drive.docs[0] as FakeDoc;
    const docB = drive.docs[1] as FakeDoc;
    docA.modifiedTime = '2026-08-27T00:00:00.000Z';
    docA.exportError = new ApiError(500, 'flaky');
    docB.modifiedTime = '2026-08-27T00:00:00.000Z';
    docB.exportError = new ApiError(403, 'no access', [
      'insufficientFilePermissions',
    ]);

    const report = await sync([alphaAuto]);

    expect(report.removedPaths).toEqual([]);
    const state = await loadState(join(dir, 'state.json'));
    expect(state.files[docBId]?.status).toBe('forbidden');
    expect(await readFile(join(dir, targetPath), 'utf8')).toContain('Target');
  });

  it('keeps unclaimed gone entries when removals are blocked', async () => {
    const pinned: Rule = {
      name: 'pin',
      remove: 'auto',
      select: { ids: [docBId] },
    };
    await sync([alphaAuto, pinned]);
    drive.docs = drive.docs.filter(doc => doc.id !== docBId);
    const docA = drive.docs[0] as FakeDoc;
    docA.modifiedTime = '2026-08-27T00:00:00.000Z';
    docA.exportError = new ApiError(500, 'flaky');

    const report = await sync([alphaAuto, pinned]);

    expect(report.removedPaths).toEqual([]);
    const state = await loadState(join(dir, 'state.json'));
    expect(state.files[docBId]?.status).toBe('notfound');
  });

  it('handles a batchGet response with missing ranges', async () => {
    const report = await sync([alphaAuto], {
      api: { ...drive.api, batchGetValues: async () => [] },
    });

    expect(report.problems).toEqual([]);
    expect(await readFile(join(dir, csvPath), 'utf8')).toBe('');
  });
});
