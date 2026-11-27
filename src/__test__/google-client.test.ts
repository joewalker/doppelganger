import { describe, expect, it, vi } from 'vitest';

import {
  ApiError,
  GoogleClient,
  goneStatusOf,
  type GoogleClientApis,
} from '../google-client.js';
import type { TokenProvider } from '../token.js';

const fileFixture = {
  id: 'file-1',
  mimeType: 'application/vnd.google-apps.document',
  modifiedTime: '2026-08-01T00:00:00.000Z',
  name: 'Doc One',
  owners: [{ emailAddress: 'owner@example.com' }],
  parents: ['folder-1'],
  trashed: false,
  webViewLink: 'https://docs.google.com/document/d/file-1/edit',
};

const documentFixture = {
  tabs: [
    {
      childTabs: [
        {
          documentTab: {
            body: {
              content: [
                {
                  paragraph: {
                    elements: [{ textRun: { content: 'Child Heading\n' } }],
                    paragraphStyle: { headingId: 'h.child' },
                  },
                },
              ],
            },
          },
          tabProperties: { tabId: 't.child', title: 'Child' },
        },
      ],
      documentTab: {
        body: {
          content: [
            {
              paragraph: {
                elements: [
                  { textRun: { content: 'Parent ' } },
                  { textRun: { content: 'Heading\n' } },
                ],
                paragraphStyle: { headingId: 'h.parent' },
              },
            },
            {
              paragraph: {
                elements: [{ textRun: { content: 'not a heading\n' } }],
                paragraphStyle: {},
              },
            },
            { table: {} },
          ],
        },
      },
      tabProperties: { tabId: 't.parent', title: 'Parent' },
    },
    {
      documentTab: { body: { content: [] } },
      tabProperties: { tabId: 't.second', title: 'Second' },
    },
  ],
};

function makeApis(overrides: Partial<GoogleClientApis> = {}): GoogleClientApis {
  return {
    docsGet: vi.fn().mockResolvedValue({ data: documentFixture }),
    driveGet: vi.fn().mockResolvedValue({ data: fileFixture }),
    driveList: vi.fn().mockResolvedValue({ data: { files: [fileFixture] } }),
    drivesGet: vi.fn().mockResolvedValue({ data: { name: 'Shared' } }),
    sheetsBatchGet: vi.fn().mockResolvedValue({ data: { valueRanges: [] } }),
    sheetsGet: vi.fn().mockResolvedValue({ data: { sheets: [] } }),
    ...overrides,
  };
}

/**
 * Build an error shaped like a googleapis (gaxios) failure, with the
 * reasons in the legacy errors array and the newer ErrorInfo details.
 */
function googleError(
  status: number,
  message: string,
  reasons: { errors?: Array<string>; details?: Array<string> },
): Error {
  return Object.assign(new Error(message), {
    response: {
      data: {
        error: {
          code: status,
          details: (reasons.details ?? []).map(reason => ({ reason })),
          errors: (reasons.errors ?? []).map(reason => ({ reason })),
          message,
        },
      },
      status,
    },
    status,
  });
}

function makeTokens(): TokenProvider & { calls: Array<string> } {
  const calls: Array<string> = [];
  let count = 0;
  return {
    calls,
    async getToken() {
      count += 1;
      calls.push(`get-${count}`);
      return `token-${count}`;
    },
    invalidate() {
      calls.push('invalidate');
    },
  };
}

function makeClient(
  apis: GoogleClientApis,
  extras: {
    fetchFn?: typeof fetch;
    onToken?: (token: string) => void;
  } = {},
): GoogleClient {
  return new GoogleClient(apis, makeTokens(), {
    sleep: async () => {},
    ...(extras.fetchFn == null ? {} : { fetchFn: extras.fetchFn }),
    ...(extras.onToken == null ? {} : { onToken: extras.onToken }),
  });
}

describe('listFiles', () => {
  it('paginates and maps file metadata', async () => {
    const driveList = vi
      .fn()
      .mockResolvedValueOnce({
        data: { files: [fileFixture], nextPageToken: 'page-2' },
      })
      .mockResolvedValueOnce({
        data: { files: [{ ...fileFixture, id: 'file-2', owners: undefined }] },
      });
    const client = makeClient(makeApis({ driveList }));

    const files = await client.listFiles("fullText contains 'x'");

    expect(files).toEqual([
      {
        id: 'file-1',
        mimeType: 'application/vnd.google-apps.document',
        modifiedTime: '2026-08-01T00:00:00.000Z',
        name: 'Doc One',
        owners: ['owner@example.com'],
        parents: ['folder-1'],
        trashed: false,
        webViewLink: 'https://docs.google.com/document/d/file-1/edit',
      },
      expect.objectContaining({ id: 'file-2', owners: [] }),
    ]);
    expect(driveList).toHaveBeenCalledTimes(2);
    expect(driveList.mock.calls[0]?.[0]).toMatchObject({
      corpora: 'allDrives',
      includeItemsFromAllDrives: true,
      q: "fullText contains 'x'",
      supportsAllDrives: true,
    });
    expect(driveList.mock.calls[1]?.[0]).toMatchObject({ pageToken: 'page-2' });
  });

  it('scopes to one shared drive when driveId is given', async () => {
    const driveList = vi.fn().mockResolvedValue({ data: { files: [] } });
    const client = makeClient(makeApis({ driveList }));

    await client.listFiles('trashed = false', 'drive-9');

    expect(driveList.mock.calls[0]?.[0]).toMatchObject({
      corpora: 'drive',
      driveId: 'drive-9',
    });
  });
});

describe('backoff', () => {
  it('retries 429 with the retry-after floor and succeeds', async () => {
    const delays: Array<number> = [];
    const error = Object.assign(new Error('rate limited'), {
      response: { headers: { 'retry-after': '20' }, status: 429 },
    });
    const driveList = vi
      .fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce({ data: { files: [] } });
    const client = new GoogleClient(makeApis({ driveList }), makeTokens(), {
      sleep: async ms => {
        delays.push(ms);
      },
    });

    await client.listFiles('q');

    expect(delays).toEqual([20000]);
    expect(driveList).toHaveBeenCalledTimes(2);
  });

  it('applies the 15 second floor for 429 without retry-after', async () => {
    const delays: Array<number> = [];
    const error = Object.assign(new Error('rate limited'), { status: 429 });
    const driveList = vi
      .fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce({ data: { files: [] } });
    const client = new GoogleClient(makeApis({ driveList }), makeTokens(), {
      sleep: async ms => {
        delays.push(ms);
      },
    });

    await client.listFiles('q');

    expect(delays).toEqual([15000]);
  });

  it('fails fast on 403 with an ApiError', async () => {
    const error = Object.assign(new Error('forbidden'), { status: 403 });
    const driveGet = vi.fn().mockRejectedValue(error);
    const client = makeClient(makeApis({ driveGet }));

    await expect(client.getFile('file-1')).rejects.toMatchObject({
      message: 'forbidden',
      status: 403,
    });
    expect(driveGet).toHaveBeenCalledTimes(1);
  });

  it('attaches the reasons from a googleapis error body', async () => {
    const error = googleError(403, 'scope', {
      details: ['ACCESS_TOKEN_SCOPE_INSUFFICIENT'],
      errors: ['insufficientPermissions'],
    });
    const client = makeClient(
      makeApis({ driveGet: vi.fn().mockRejectedValue(error) }),
    );

    await expect(client.getFile('file-1')).rejects.toMatchObject({
      reasons: ['insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT'],
      status: 403,
    });
  });

  it('retries 403 rate limit errors like 429s', async () => {
    const delays: Array<number> = [];
    const error = googleError(403, 'slow down', {
      errors: ['userRateLimitExceeded'],
    });
    const driveGet = vi
      .fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce({ data: fileFixture });
    const client = new GoogleClient(makeApis({ driveGet }), makeTokens(), {
      sleep: async ms => {
        delays.push(ms);
      },
    });

    expect((await client.getFile('file-1')).id).toBe('file-1');
    expect(delays).toEqual([15000]);
  });

  it('gives up after exhausting retries on 500s', async () => {
    const error = Object.assign(new Error('server error'), { status: 500 });
    const driveList = vi.fn().mockRejectedValue(error);
    const client = makeClient(makeApis({ driveList }));

    await expect(client.listFiles('q')).rejects.toBeInstanceOf(ApiError);
    expect(driveList).toHaveBeenCalledTimes(5);
  });

  it('refreshes the token once on 401 and re-applies it', async () => {
    const applied: Array<string> = [];
    const error = Object.assign(new Error('unauthorized'), { status: 401 });
    const driveList = vi
      .fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce({ data: { files: [] } });
    const client = makeClient(makeApis({ driveList }), {
      onToken: token => {
        applied.push(token);
      },
    });

    await client.listFiles('q');

    expect(driveList).toHaveBeenCalledTimes(2);
    expect(applied).toEqual(['token-1']);
  });

  it('does not refresh twice for persistent 401s', async () => {
    const error = Object.assign(new Error('unauthorized'), { status: 401 });
    const driveList = vi.fn().mockRejectedValue(error);
    const client = makeClient(makeApis({ driveList }));

    await expect(client.listFiles('q')).rejects.toMatchObject({ status: 401 });
    expect(driveList).toHaveBeenCalledTimes(2);
  });
});

describe('getDocumentTabs', () => {
  it('flattens nested tabs in document order with heading maps', async () => {
    const client = makeClient(makeApis());

    const tabs = await client.getDocumentTabs('doc-1');

    expect(tabs).toEqual([
      {
        headings: { 'h.parent': 'Parent Heading' },
        tabId: 't.parent',
        title: 'Parent',
      },
      {
        headings: { 'h.child': 'Child Heading' },
        tabId: 't.child',
        title: 'Child',
      },
      { headings: {}, tabId: 't.second', title: 'Second' },
    ]);
  });
});

describe('getFolder', () => {
  it('returns folder name and first parent', async () => {
    const driveGet = vi.fn().mockResolvedValue({
      data: { id: 'folder-1', name: 'Notes', parents: ['root-1'] },
    });
    const client = makeClient(makeApis({ driveGet }));

    expect(await client.getFolder('folder-1')).toEqual({
      name: 'Notes',
      parent: 'root-1',
    });
  });

  it('requests driveId so shared drive roots can be detected', async () => {
    const driveGet = vi.fn().mockResolvedValue({
      data: { id: 'folder-1', name: 'Notes', parents: ['root-1'] },
    });
    const client = makeClient(makeApis({ driveGet }));

    await client.getFolder('folder-1');

    expect(driveGet).toHaveBeenCalledWith(
      expect.objectContaining({ fields: 'id,name,parents,driveId' }),
    );
  });

  it('names a shared drive root that files.get returns from drives.get', async () => {
    // files.get on a shared drive root succeeds but reports the generic
    // name "Drive" for every shared drive.
    const driveGet = vi.fn().mockResolvedValue({
      data: { driveId: 'drive-root', id: 'drive-root', name: 'Drive' },
    });
    const drivesGet = vi
      .fn()
      .mockResolvedValue({ data: { name: 'Product Blueprints' } });
    const client = makeClient(makeApis({ driveGet, drivesGet }));

    expect(await client.getFolder('drive-root')).toEqual({
      name: 'Product Blueprints',
    });
    expect(drivesGet).toHaveBeenCalledWith({
      driveId: 'drive-root',
      fields: 'id,name',
    });
  });

  it('does not treat a top-level shared drive folder as the root', async () => {
    const driveGet = vi.fn().mockResolvedValue({
      data: {
        driveId: 'drive-root',
        id: 'folder-1',
        name: 'Specs',
        parents: ['drive-root'],
      },
    });
    const drivesGet = vi.fn();
    const client = makeClient(makeApis({ driveGet, drivesGet }));

    expect(await client.getFolder('folder-1')).toEqual({
      name: 'Specs',
      parent: 'drive-root',
    });
    expect(drivesGet).not.toHaveBeenCalled();
  });

  it('does not consult drives.get for the My Drive root', async () => {
    const driveGet = vi.fn().mockResolvedValue({
      data: { id: 'my-root', name: 'My Drive' },
    });
    const drivesGet = vi.fn();
    const client = makeClient(makeApis({ driveGet, drivesGet }));

    expect(await client.getFolder('my-root')).toEqual({ name: 'My Drive' });
    expect(drivesGet).not.toHaveBeenCalled();
  });

  it('fails rather than use the generic name when drives.get fails for a root', async () => {
    const driveGet = vi.fn().mockResolvedValue({
      data: { driveId: 'drive-root', id: 'drive-root', name: 'Drive' },
    });
    const notDrive = Object.assign(new Error('not a drive'), { status: 404 });
    const client = makeClient(
      makeApis({ driveGet, drivesGet: vi.fn().mockRejectedValue(notDrive) }),
    );

    await expect(client.getFolder('drive-root')).rejects.toMatchObject({
      message: 'not a drive',
      status: 404,
    });
  });

  it('fails when drives.get returns no name for a root', async () => {
    const driveGet = vi.fn().mockResolvedValue({
      data: { driveId: 'drive-root', id: 'drive-root', name: 'Drive' },
    });
    const client = makeClient(
      makeApis({
        driveGet,
        drivesGet: vi.fn().mockResolvedValue({ data: {} }),
      }),
    );

    await expect(client.getFolder('drive-root')).rejects.toThrow(
      /shared drive drive-root/,
    );
  });

  it('falls back to the shared drive name for drive roots', async () => {
    const error = Object.assign(new Error('not a file'), { status: 404 });
    const client = makeClient(
      makeApis({ driveGet: vi.fn().mockRejectedValue(error) }),
    );

    expect(await client.getFolder('drive-root')).toEqual({ name: 'Shared' });
  });

  it('fails with the original error when neither lookup resolves', async () => {
    const notFile = Object.assign(new Error('not a file'), { status: 404 });
    const notDrive = Object.assign(new Error('not a drive'), { status: 404 });
    const client = makeClient(
      makeApis({
        driveGet: vi.fn().mockRejectedValue(notFile),
        drivesGet: vi.fn().mockRejectedValue(notDrive),
      }),
    );

    await expect(client.getFolder('mystery')).rejects.toMatchObject({
      message: 'not a file',
      status: 404,
    });
  });

  it('falls back to the shared drive name for forbidden folders', async () => {
    const error = googleError(403, 'no access', {
      errors: ['insufficientFilePermissions'],
    });
    const client = makeClient(
      makeApis({ driveGet: vi.fn().mockRejectedValue(error) }),
    );

    expect(await client.getFolder('drive-root')).toEqual({ name: 'Shared' });
  });

  it('propagates account-level 403s without trying the drives fallback', async () => {
    const error = googleError(403, 'scope', {
      errors: ['insufficientPermissions'],
    });
    const drivesGet = vi.fn();
    const client = makeClient(
      makeApis({ driveGet: vi.fn().mockRejectedValue(error), drivesGet }),
    );

    await expect(client.getFolder('folder-1')).rejects.toMatchObject({
      status: 403,
    });
    expect(drivesGet).not.toHaveBeenCalled();
  });

  it('propagates transient failures without trying the drives fallback', async () => {
    const error = Object.assign(new Error('backend down'), { status: 500 });
    const drivesGet = vi.fn();
    const client = makeClient(
      makeApis({ driveGet: vi.fn().mockRejectedValue(error), drivesGet }),
    );

    await expect(client.getFolder('folder-1')).rejects.toMatchObject({
      status: 500,
    });
    expect(drivesGet).not.toHaveBeenCalled();
  });

  it('propagates transient failures from the drives fallback', async () => {
    const notFile = Object.assign(new Error('not a file'), { status: 404 });
    const flaky = Object.assign(new Error('backend down'), { status: 500 });
    const client = makeClient(
      makeApis({
        driveGet: vi.fn().mockRejectedValue(notFile),
        drivesGet: vi.fn().mockRejectedValue(flaky),
      }),
    );

    await expect(client.getFolder('drive-root')).rejects.toMatchObject({
      status: 500,
    });
  });
});

describe('sheets', () => {
  it('maps sheet tabs', async () => {
    const sheetsGet = vi.fn().mockResolvedValue({
      data: {
        sheets: [
          {
            properties: {
              gridProperties: { rowCount: 100 },
              sheetId: 0,
              title: 'Summary',
            },
          },
          { properties: { sheetId: 812, title: 'Detail' } },
        ],
      },
    });
    const client = makeClient(makeApis({ sheetsGet }));

    expect(await client.getSheetTabs('sheet-1')).toEqual([
      { gid: '0', rowCount: 100, title: 'Summary' },
      { gid: '812', rowCount: 0, title: 'Detail' },
    ]);
  });

  it('chunks batchGet requests and aligns values with titles', async () => {
    const titles = Array.from({ length: 30 }, (_, i) => `Tab ${i}`);
    const sheetsBatchGet = vi.fn(
      async (_id: string, ranges: ReadonlyArray<string>) => {
        return {
          data: {
            valueRanges: ranges.map((_range, i) => {
              return i === 0 ? { values: [['x']] } : {};
            }),
          },
        };
      },
    );
    const client = makeClient(makeApis({ sheetsBatchGet }));

    const values = await client.batchGetValues('sheet-1', titles);

    expect(sheetsBatchGet).toHaveBeenCalledTimes(2);
    expect(sheetsBatchGet.mock.calls[0]?.[1]).toHaveLength(25);
    expect(sheetsBatchGet.mock.calls[0]?.[1]?.[0]).toBe("'Tab 0'");
    expect(sheetsBatchGet.mock.calls[1]?.[1]).toHaveLength(5);
    expect(values).toHaveLength(30);
    expect(values[0]).toEqual([['x']]);
    expect(values[1]).toEqual([]);
    expect(values[25]).toEqual([['x']]);
  });

  it('quotes single quotes in tab titles', async () => {
    const sheetsBatchGet = vi
      .fn()
      .mockResolvedValue({ data: { valueRanges: [{}] } });
    const client = makeClient(makeApis({ sheetsBatchGet }));

    await client.batchGetValues('sheet-1', ["Bob's Tab"]);

    expect(sheetsBatchGet.mock.calls[0]?.[1]?.[0]).toBe("'Bob''s Tab'");
  });
});

describe('exportDocTab', () => {
  it('fetches the per-tab markdown export with a bearer token', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(new Response('# Tab content\n', { status: 200 }));
    const client = makeClient(makeApis(), { fetchFn });

    const text = await client.exportDocTab('doc-1', 't.abc');

    expect(text).toBe('# Tab content\n');
    const [url, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://docs.google.com/document/d/doc-1/export?format=markdown&tab=t.abc',
    );
    expect((init.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer token-1',
    );
  });

  it('rejects non-200 responses with an ApiError', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(new Response('nope', { status: 403 }));
    const client = makeClient(makeApis(), { fetchFn });

    await expect(client.exportDocTab('doc-1', 't.abc')).rejects.toMatchObject({
      status: 403,
    });
  });

  it('reads reasons from a JSON error body', async () => {
    const body = JSON.stringify({
      error: { code: 403, errors: [{ reason: 'insufficientFilePermissions' }] },
    });
    const fetchFn = vi
      .fn()
      .mockResolvedValue(new Response(body, { status: 403 }));
    const client = makeClient(makeApis(), { fetchFn });

    await expect(client.exportDocTab('doc-1', 't.abc')).rejects.toMatchObject({
      reasons: ['insufficientFilePermissions'],
      status: 403,
    });
  });

  it('rejects html responses that indicate a sign-in page', async () => {
    const fetchFn = vi.fn(async () => {
      return new Response('<!DOCTYPE html><html>sign in</html>', {
        status: 200,
      });
    });
    const client = makeClient(makeApis(), { fetchFn: fetchFn as typeof fetch });

    await expect(client.exportDocTab('doc-1', 't.abc')).rejects.toThrow(
      'export returned HTML',
    );
    // The HTML guard reports 401, so the client refreshes the token once
    // and retries before giving up.
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});

describe('coverage extras', () => {
  it('honors a Headers-based retry-after', async () => {
    const delays: Array<number> = [];
    const error = Object.assign(new Error('rate limited'), {
      response: { headers: new Headers({ 'retry-after': '20' }), status: 429 },
    });
    const driveList = vi
      .fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce({ data: { files: [] } });
    const client = new GoogleClient(makeApis({ driveList }), makeTokens(), {
      sleep: async ms => {
        delays.push(ms);
      },
    });

    await client.listFiles('q');

    expect(delays).toEqual([20000]);
  });

  it('ignores an unparseable retry-after', async () => {
    const delays: Array<number> = [];
    const error = Object.assign(new Error('rate limited'), {
      response: { headers: { 'retry-after': 'soon' }, status: 429 },
    });
    const driveList = vi
      .fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce({ data: { files: [] } });
    const client = new GoogleClient(makeApis({ driveList }), makeTokens(), {
      sleep: async ms => {
        delays.push(ms);
      },
    });

    await client.listFiles('q');

    expect(delays).toEqual([15000]);
  });

  it('reads the status from the response object', async () => {
    const delays: Array<number> = [];
    const error = Object.assign(new Error('down'), {
      response: { status: 503 },
    });
    const driveList = vi
      .fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce({ data: { files: [] } });
    const client = new GoogleClient(makeApis({ driveList }), makeTokens(), {
      sleep: async ms => {
        delays.push(ms);
      },
    });

    await client.listFiles('q');

    expect(delays).toEqual([1000]);
  });

  it('wraps non-Error rejections and retries network failures', async () => {
    const driveList = vi.fn().mockRejectedValue('kaboom');
    const client = makeClient(makeApis({ driveList }));

    await expect(client.listFiles('q')).rejects.toMatchObject({
      message: 'kaboom',
      status: 0,
    });
    expect(driveList).toHaveBeenCalledTimes(5);
  });

  it('defaults missing file fields', async () => {
    const driveList = vi.fn().mockResolvedValue({ data: { files: [{}] } });
    const client = makeClient(makeApis({ driveList }));

    expect(await client.listFiles('q')).toEqual([
      {
        id: '',
        mimeType: '',
        modifiedTime: '',
        name: '',
        owners: [],
        parents: [],
        trashed: false,
        webViewLink: '',
      },
    ]);
  });

  it('handles documents with missing tab pieces', async () => {
    const docsGet = vi.fn().mockResolvedValue({
      data: {
        tabs: [
          {
            documentTab: {
              body: {
                content: [
                  {
                    paragraph: {
                      elements: [{}],
                      paragraphStyle: { headingId: 'h.empty' },
                    },
                  },
                ],
              },
            },
          },
        ],
      },
    });
    const client = makeClient(makeApis({ docsGet }));

    expect(await client.getDocumentTabs('doc-1')).toEqual([
      { headings: {}, tabId: '', title: '' },
    ]);

    const bare = makeClient(
      makeApis({ docsGet: vi.fn().mockResolvedValue({ data: {} }) }),
    );
    expect(await bare.getDocumentTabs('doc-1')).toEqual([]);
  });

  it('handles missing sheets and valueRanges', async () => {
    const client = makeClient(
      makeApis({
        sheetsBatchGet: vi.fn().mockResolvedValue({ data: {} }),
        sheetsGet: vi.fn().mockResolvedValue({ data: {} }),
      }),
    );

    expect(await client.getSheetTabs('sheet-1')).toEqual([]);
    expect(await client.batchGetValues('sheet-1', ['Tab'])).toEqual([[]]);
  });

  it('handles a listing without files', async () => {
    const client = makeClient(
      makeApis({ driveList: vi.fn().mockResolvedValue({ data: {} }) }),
    );

    expect(await client.listFiles('q')).toEqual([]);
  });

  it('sleeps with the default timer implementation', async () => {
    vi.useFakeTimers();
    try {
      const error = Object.assign(new Error('rate limited'), { status: 429 });
      const driveList = vi
        .fn()
        .mockRejectedValueOnce(error)
        .mockResolvedValueOnce({ data: { files: [] } });
      const client = new GoogleClient(
        makeApis({ driveList }),
        makeTokens(),
        {},
      );

      const promise = client.listFiles('q');
      await vi.advanceTimersByTimeAsync(15000);

      expect(await promise).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('more coverage extras', () => {
  it('maps a successful getFile', async () => {
    const client = makeClient(makeApis());

    expect((await client.getFile('file-1')).id).toBe('file-1');
  });

  it('handles folders without metadata', async () => {
    const client = makeClient(
      makeApis({ driveGet: vi.fn().mockResolvedValue({ data: {} }) }),
    );

    expect(await client.getFolder('folder-x')).toEqual({});
  });

  it('handles drive roots without a name', async () => {
    const error = Object.assign(new Error('not a file'), { status: 404 });
    const client = makeClient(
      makeApis({
        driveGet: vi.fn().mockRejectedValue(error),
        drivesGet: vi.fn().mockResolvedValue({ data: {} }),
      }),
    );

    expect(await client.getFolder('drive-x')).toBeUndefined();
  });

  it('handles tabs without bodies and paragraphs without elements', async () => {
    const docsGet = vi.fn().mockResolvedValue({
      data: {
        tabs: [
          { tabProperties: { tabId: 't.1', title: 'Empty' } },
          {
            documentTab: {
              body: {
                content: [
                  { paragraph: { paragraphStyle: { headingId: 'h.x' } } },
                ],
              },
            },
            tabProperties: { tabId: 't.2', title: 'NoElements' },
          },
        ],
      },
    });
    const client = makeClient(makeApis({ docsGet }));

    expect(await client.getDocumentTabs('doc-1')).toEqual([
      { headings: {}, tabId: 't.1', title: 'Empty' },
      { headings: {}, tabId: 't.2', title: 'NoElements' },
    ]);
  });

  it('leaves out chart and data source tabs, which have no cell values', async () => {
    // Asking batchGet for an OBJECT (chart-only) sheet by name fails the
    // whole request with "Invalid range", so such tabs must not be listed.
    const sheetsGet = vi.fn().mockResolvedValue({
      data: {
        sheets: [
          { properties: { sheetId: 1, sheetType: 'GRID', title: 'Data' } },
          { properties: { sheetId: 2, sheetType: 'OBJECT', title: 'Chart' } },
          {
            properties: { sheetId: 3, sheetType: 'DATA_SOURCE', title: 'BQ' },
          },
          { properties: { sheetId: 4, title: 'Untyped' } },
        ],
      },
    });
    const client = makeClient(makeApis({ sheetsGet }));

    expect(await client.getSheetTabs('sheet-1')).toEqual([
      { gid: '1', rowCount: 0, title: 'Data' },
      { gid: '4', rowCount: 0, title: 'Untyped' },
    ]);
    expect(sheetsGet).toHaveBeenCalledWith(
      expect.objectContaining({
        fields: expect.stringContaining('sheetType'),
      }),
    );
  });

  it('defaults missing sheet properties', async () => {
    const sheetsGet = vi.fn().mockResolvedValue({ data: { sheets: [{}] } });
    const client = makeClient(makeApis({ sheetsGet }));

    expect(await client.getSheetTabs('sheet-1')).toEqual([
      { gid: '0', rowCount: 0, title: '' },
    ]);
  });
});

describe('goneStatusOf', () => {
  it('treats 404 as not found', () => {
    expect(goneStatusOf(new ApiError(404, 'missing'))).toBe('notfound');
  });

  it('treats a 403 with only per-file reasons as forbidden', () => {
    for (const reason of [
      'appNotAuthorizedToFile',
      'forbidden',
      'insufficientFilePermissions',
    ]) {
      expect(goneStatusOf(new ApiError(403, 'no', [reason]))).toBe('forbidden');
    }
  });

  it('does not treat account-level 403s as gone', () => {
    for (const reasons of [
      [],
      ['insufficientPermissions'],
      ['accessNotConfigured'],
      ['ACCESS_TOKEN_SCOPE_INSUFFICIENT'],
      ['SERVICE_DISABLED'],
      ['dailyLimitExceeded'],
      ['forbidden', 'insufficientPermissions'],
    ]) {
      expect(goneStatusOf(new ApiError(403, 'no', reasons))).toBeUndefined();
    }
  });

  it('ignores other statuses and non-ApiErrors', () => {
    expect(goneStatusOf(new ApiError(500, 'down'))).toBeUndefined();
    expect(
      goneStatusOf(Object.assign(new Error('x'), { status: 404 })),
    ).toBeUndefined();
  });
});
