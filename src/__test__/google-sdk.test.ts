import { describe, expect, it, vi } from 'vitest';

import { createGoogleApi } from '../google-sdk.js';
import type { TokenProvider } from '../token.js';

const sdkMocks = vi.hoisted(() => {
  const files = {
    get: vi.fn().mockResolvedValue({ data: { id: 'file-1', name: 'Doc' } }),
    list: vi.fn().mockResolvedValue({ data: { files: [] } }),
  };
  const drives = {
    get: vi.fn().mockResolvedValue({ data: { name: 'Shared' } }),
  };
  const documents = {
    get: vi.fn().mockResolvedValue({ data: { tabs: [] } }),
  };
  const spreadsheets = {
    get: vi.fn().mockResolvedValue({ data: { sheets: [] } }),
    values: {
      batchGet: vi.fn().mockResolvedValue({ data: { valueRanges: [{}] } }),
    },
  };
  class FakeOAuth2 {
    credentials: Record<string, unknown> = {};
    setCredentials(credentials: Record<string, unknown>): void {
      this.credentials = credentials;
    }
  }
  return {
    dcs: vi.fn(() => ({ documents })),
    documents,
    drives,
    drv: vi.fn(() => ({ drives, files })),
    FakeOAuth2,
    files,
    sht: vi.fn(() => ({ spreadsheets })),
    spreadsheets,
  };
});

vi.mock('@googleapis/drive', () => ({
  auth: { OAuth2: sdkMocks.FakeOAuth2 },
  drive: sdkMocks.drv,
}));

vi.mock('@googleapis/docs', () => ({ docs: sdkMocks.dcs }));

vi.mock('@googleapis/sheets', () => ({ sheets: sdkMocks.sht }));

function makeTokens(): TokenProvider {
  let count = 0;
  return {
    async getToken() {
      count += 1;
      return `token-${count}`;
    },
    invalidate() {},
  };
}

describe('createGoogleApi', () => {
  it('builds authenticated sdk clients and routes every call', async () => {
    const api = await createGoogleApi(makeTokens());

    expect(sdkMocks.drv).toHaveBeenCalledWith(
      expect.objectContaining({ version: 'v3' }),
    );
    expect(sdkMocks.dcs).toHaveBeenCalledWith(
      expect.objectContaining({ version: 'v1' }),
    );
    expect(sdkMocks.sht).toHaveBeenCalledWith(
      expect.objectContaining({ version: 'v4' }),
    );

    expect(await api.listFiles('q')).toEqual([]);
    expect(sdkMocks.files.list).toHaveBeenCalledWith(
      expect.objectContaining({ q: 'q' }),
    );

    expect((await api.getFile('file-1')).id).toBe('file-1');
    expect(await api.getDocumentTabs('doc-1')).toEqual([]);
    expect(await api.getSheetTabs('sheet-1')).toEqual([]);
    expect(await api.batchGetValues('sheet-1', ['Tab'])).toEqual([[]]);
    expect(sdkMocks.spreadsheets.values.batchGet).toHaveBeenCalledWith(
      expect.objectContaining({ ranges: ["'Tab'"], spreadsheetId: 'sheet-1' }),
    );

    sdkMocks.files.get.mockRejectedValueOnce(
      Object.assign(new Error('not a file'), { status: 404 }),
    );
    expect(await api.getFolder('drive-root')).toEqual({ name: 'Shared' });
  });

  it('re-applies a refreshed token to the oauth client on 401', async () => {
    const api = await createGoogleApi(makeTokens());
    const lastCall = sdkMocks.drv.mock.calls.at(-1) as unknown as [
      { auth: { credentials: Record<string, unknown> } },
    ];
    const oauth = lastCall[0].auth;
    expect(oauth.credentials).toEqual({ access_token: 'token-1' });

    sdkMocks.files.list.mockRejectedValueOnce(
      Object.assign(new Error('unauthorized'), { status: 401 }),
    );
    await api.listFiles('q');

    expect(oauth.credentials).toEqual({ access_token: 'token-2' });
  });
});
