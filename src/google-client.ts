import type { TokenProvider } from './token.js';
import type {
  DocTabMeta,
  DriveFileMeta,
  GoogleApi,
  SheetTabMeta,
  SheetValues,
} from './types.js';

/**
 * A Google API failure with the HTTP status and the error reasons from the
 * response body attached, so callers can distinguish gone-from-Drive from
 * account-level and transient trouble. See goneStatusOf.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly reasons: ReadonlyArray<string>;

  constructor(
    status: number,
    message: string,
    reasons: ReadonlyArray<string> = [],
  ) {
    super(message);
    this.status = status;
    this.reasons = reasons;
  }
}

/**
 * 403 reasons that are about one file rather than the token, the project
 * or the account. Only these make a 403 mean the file is gone.
 */
const fileForbiddenReasons: ReadonlySet<string> = new Set([
  'appNotAuthorizedToFile',
  'forbidden',
  'insufficientFilePermissions',
]);

/**
 * 403 reasons that are rate limits and clear with backoff.
 */
const rateLimitReasons: ReadonlySet<string> = new Set([
  'rateLimitExceeded',
  'userRateLimitExceeded',
]);

/**
 * Classify an error as the file being gone from Drive. A 404 always is.
 * A 403 is only when every reason it carries is a per-file one: Drive
 * also answers 403 for a token without the Drive scope, a disabled API or
 * an exhausted quota, and treating those as gone would delete the whole
 * mirror. Anything else returns undefined, which callers treat as a
 * failure that blocks removals.
 */
export function goneStatusOf(
  error: unknown,
): 'forbidden' | 'notfound' | undefined {
  if (!(error instanceof ApiError)) {
    return undefined;
  }
  if (error.status === 404) {
    return 'notfound';
  }
  if (
    error.status === 403 &&
    error.reasons.length > 0 &&
    error.reasons.every(reason => fileForbiddenReasons.has(reason))
  ) {
    return 'forbidden';
  }
  return undefined;
}

// #region raw shapes
// Minimal structural views of googleapis responses. The SDK's concrete
// clients satisfy these; tests substitute plain objects.

export interface RawDriveFile {
  readonly driveId?: string | null;
  readonly id?: string | null;
  readonly mimeType?: string | null;
  readonly modifiedTime?: string | null;
  readonly name?: string | null;
  readonly owners?: ReadonlyArray<{
    readonly emailAddress?: string | null;
  }> | null;
  readonly parents?: ReadonlyArray<string> | null;
  readonly trashed?: boolean | null;
  readonly webViewLink?: string | null;
}

interface RawParagraphElement {
  readonly textRun?: { readonly content?: string | null } | null;
}

interface RawStructuralElement {
  readonly paragraph?: {
    readonly elements?: ReadonlyArray<RawParagraphElement> | null;
    readonly paragraphStyle?: { readonly headingId?: string | null } | null;
  } | null;
}

export interface RawTab {
  readonly childTabs?: ReadonlyArray<RawTab> | null;
  readonly documentTab?: {
    readonly body?: {
      readonly content?: ReadonlyArray<RawStructuralElement> | null;
    } | null;
  } | null;
  readonly tabProperties?: {
    readonly tabId?: string | null;
    readonly title?: string | null;
  } | null;
}

export interface GoogleClientApis {
  driveList(params: Record<string, unknown>): Promise<{
    readonly data: {
      readonly files?: ReadonlyArray<RawDriveFile> | null;
      readonly nextPageToken?: string | null;
    };
  }>;
  driveGet(
    params: Record<string, unknown>,
  ): Promise<{ readonly data: RawDriveFile }>;
  drivesGet(
    params: Record<string, unknown>,
  ): Promise<{ readonly data: { readonly name?: string | null } }>;
  docsGet(params: Record<string, unknown>): Promise<{
    readonly data: { readonly tabs?: ReadonlyArray<RawTab> | null };
  }>;
  sheetsGet(params: Record<string, unknown>): Promise<{
    readonly data: {
      readonly sheets?: ReadonlyArray<{
        readonly properties?: {
          readonly gridProperties?: {
            readonly rowCount?: number | null;
          } | null;
          readonly sheetId?: number | null;
          readonly sheetType?: string | null;
          readonly title?: string | null;
        } | null;
      }> | null;
    };
  }>;
  sheetsBatchGet(
    spreadsheetId: string,
    ranges: ReadonlyArray<string>,
  ): Promise<{
    readonly data: {
      readonly valueRanges?: ReadonlyArray<{
        readonly values?: SheetValues | null;
      }> | null;
    };
  }>;
}
// #endregion

export interface GoogleClientOptions {
  readonly fetchFn?: typeof fetch;
  readonly onToken?: (token: string) => void;
  readonly sleep?: (ms: number) => Promise<void>;
}

const fileFields =
  'id,name,mimeType,modifiedTime,owners(emailAddress),parents,trashed,webViewLink';

const tabFields =
  'tabs(tabProperties(tabId,title),childTabs,documentTab(body(content(' +
  'paragraph(paragraphStyle(headingId),elements(textRun(content)))))))';

function statusOf(error: unknown): number {
  const detail = error as {
    response?: { status?: number };
    status?: number;
  };
  return detail.status ?? detail.response?.status ?? 0;
}

/**
 * Pull the reason strings out of a Google error body: the legacy
 * error.errors[].reason and the ErrorInfo error.details[].reason.
 */
function reasonsFromBody(body: unknown): ReadonlyArray<string> {
  const detail = (
    body as {
      error?: { details?: unknown; errors?: unknown } | null;
    } | null
  )?.error;
  const reasons: Array<string> = [];
  for (const list of [detail?.errors, detail?.details]) {
    if (!Array.isArray(list)) {
      continue;
    }
    for (const item of list as ReadonlyArray<{ reason?: unknown } | null>) {
      if (typeof item?.reason === 'string') {
        reasons.push(item.reason);
      }
    }
  }
  return reasons;
}

function reasonsOf(error: unknown): ReadonlyArray<string> {
  if (error instanceof ApiError) {
    return error.reasons;
  }
  return reasonsFromBody(
    (error as { response?: { data?: unknown } }).response?.data,
  );
}

function retryAfterMs(error: unknown): number {
  const headers = (
    error as {
      response?: { headers?: unknown };
    }
  ).response?.headers;
  let value: unknown;
  if (headers instanceof Headers) {
    value = headers.get('retry-after');
  } else if (typeof headers === 'object' && headers != null) {
    value = (headers as Record<string, unknown>)['retry-after'];
  }
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Rethrow unless the error is a per-file 403 or a 404, the statuses a
 * shared drive root or an invisible folder produces. Transient and
 * account-level failures must propagate: swallowing one would silently
 * shorten a resolved Drive path, and sync would relocate the file's output.
 */
function throwUnlessMissing(error: unknown): void {
  if (goneStatusOf(error) == null) {
    throw error;
  }
}

function mapFile(raw: RawDriveFile): DriveFileMeta {
  return {
    id: raw.id ?? '',
    mimeType: raw.mimeType ?? '',
    modifiedTime: raw.modifiedTime ?? '',
    name: raw.name ?? '',
    owners: (raw.owners ?? [])
      .map(owner => owner.emailAddress)
      .filter((email): email is string => email != null),
    parents: raw.parents ?? [],
    trashed: raw.trashed ?? false,
    webViewLink: raw.webViewLink ?? '',
  };
}

function collectTabs(
  tabs: ReadonlyArray<RawTab>,
  into: Array<DocTabMeta>,
): void {
  for (const tab of tabs) {
    const headings: Record<string, string> = {};
    for (const element of tab.documentTab?.body?.content ?? []) {
      const headingId = element.paragraph?.paragraphStyle?.headingId;
      if (headingId == null) {
        continue;
      }
      const text = (element.paragraph?.elements ?? [])
        .map(part => part.textRun?.content ?? '')
        .join('')
        .trim();
      if (text !== '') {
        headings[headingId] = text;
      }
    }
    into.push({
      headings,
      tabId: tab.tabProperties?.tabId ?? '',
      title: tab.tabProperties?.title ?? '',
    });
    collectTabs(tab.childTabs ?? [], into);
  }
}

/**
 * The production GoogleApi implementation: googleapis SDK clients for the
 * documented endpoints plus a raw fetch for the per-tab markdown export,
 * which no SDK exposes. All calls share Retry-After-aware backoff (15s
 * floor on 429 and rate-limit 403s), fail fast on other 403s and 404s, and
 * refresh the token once on 401.
 */
export class GoogleClient implements GoogleApi {
  readonly #apis: GoogleClientApis;
  readonly #tokens: TokenProvider;
  readonly #fetchFn: typeof fetch;
  readonly #onToken: ((token: string) => void) | undefined;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(
    apis: GoogleClientApis,
    tokens: TokenProvider,
    options: GoogleClientOptions = {},
  ) {
    this.#apis = apis;
    this.#tokens = tokens;
    this.#fetchFn = options.fetchFn ?? fetch;
    this.#onToken = options.onToken;
    this.#sleep =
      options.sleep ??
      (async ms =>
        new Promise(resolvePromise => setTimeout(resolvePromise, ms)));
  }

  async #request<T>(perform: () => Promise<T>): Promise<T> {
    let delay = 1000;
    let refreshed = false;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await perform();
      } catch (error) {
        const status = statusOf(error);
        if (status === 401 && !refreshed) {
          refreshed = true;
          this.#tokens.invalidate();
          const token = await this.#tokens.getToken();
          this.#onToken?.(token);
          continue;
        }
        const reasons = reasonsOf(error);
        const rateLimited =
          status === 429 ||
          (status === 403 &&
            reasons.some(reason => rateLimitReasons.has(reason)));
        const transient = rateLimited || status >= 500 || status === 0;
        if (!transient || attempt >= 5) {
          throw new ApiError(status, messageOf(error), reasons);
        }
        let wait = delay;
        if (rateLimited) {
          wait = Math.max(wait, 15000, retryAfterMs(error));
        }
        await this.#sleep(wait);
        delay *= 2;
      }
    }
  }

  async listFiles(
    query: string,
    driveId?: string,
  ): Promise<ReadonlyArray<DriveFileMeta>> {
    const files: Array<DriveFileMeta> = [];
    let pageToken: string | undefined;
    do {
      const params: Record<string, unknown> = {
        fields: `nextPageToken,files(${fileFields})`,
        includeItemsFromAllDrives: true,
        pageSize: 100,
        q: query,
        supportsAllDrives: true,
        ...(driveId == null
          ? { corpora: 'allDrives' }
          : { corpora: 'drive', driveId }),
        ...(pageToken == null ? {} : { pageToken }),
      };
      const response = await this.#request(async () =>
        this.#apis.driveList(params),
      );
      files.push(...(response.data.files ?? []).map(mapFile));
      pageToken = response.data.nextPageToken ?? undefined;
    } while (pageToken != null);
    return files;
  }

  async getFile(fileId: string): Promise<DriveFileMeta> {
    const response = await this.#request(async () =>
      this.#apis.driveGet({
        fileId,
        fields: fileFields,
        supportsAllDrives: true,
      }),
    );
    return mapFile(response.data);
  }

  async getFolder(
    folderId: string,
  ): Promise<{ readonly name?: string; readonly parent?: string } | undefined> {
    let data: RawDriveFile;
    try {
      const response = await this.#request(async () =>
        this.#apis.driveGet({
          fileId: folderId,
          fields: 'id,name,parents,driveId',
          supportsAllDrives: true,
        }),
      );
      data = response.data;
    } catch (error) {
      throwUnlessMissing(error);
      // A shared drive root is not a file; try the drives collection.
      try {
        const response = await this.#request(async () =>
          this.#apis.drivesGet({ driveId: folderId, fields: 'id,name' }),
        );
        const name = response.data.name;
        return name == null ? undefined : { name };
      } catch (fallbackError) {
        // Neither a visible folder nor a shared drive. Treating an
        // inaccessible ordinary parent as a root would silently shorten
        // the drive path and relocate the file's output, so the lookup
        // fails: with the fallback error when it was transient, with the
        // original files.get error otherwise.
        throwUnlessMissing(fallbackError);
        throw error;
      }
    }
    const parent = data.parents?.[0];
    if (parent == null && data.driveId != null && data.driveId === folderId) {
      return { name: await this.#sharedDriveName(folderId) };
    }
    const name = data.name;
    return {
      ...(name == null ? {} : { name }),
      ...(parent == null ? {} : { parent }),
    };
  }

  /**
   * files.get on a shared drive root succeeds but names every root
   * "Drive", which would lose the real name and merge all shared drives
   * into one output folder. The real name comes from drives.get, and any
   * failure there propagates rather than falling back to the generic name.
   */
  async #sharedDriveName(driveId: string): Promise<string> {
    const response = await this.#request(async () =>
      this.#apis.drivesGet({ driveId, fields: 'id,name' }),
    );
    const name = response.data.name;
    if (name == null) {
      throw new ApiError(0, `shared drive ${driveId} has no name`);
    }
    return name;
  }

  async getDocumentTabs(
    documentId: string,
  ): Promise<ReadonlyArray<DocTabMeta>> {
    const response = await this.#request(async () =>
      this.#apis.docsGet({
        documentId,
        fields: tabFields,
        includeTabsContent: true,
      }),
    );
    const tabs: Array<DocTabMeta> = [];
    collectTabs(response.data.tabs ?? [], tabs);
    return tabs;
  }

  async exportDocTab(documentId: string, tabId: string): Promise<string> {
    return this.#request(async () => {
      const token = await this.#tokens.getToken();
      const url = `https://docs.google.com/document/d/${documentId}/export?format=markdown&tab=${tabId}`;
      const response = await this.#fetchFn(url, {
        headers: { Authorization: `Bearer ${token}` },
        redirect: 'follow',
      });
      if (!response.ok) {
        let reasons: ReadonlyArray<string> = [];
        try {
          reasons = reasonsFromBody(JSON.parse(await response.text()));
        } catch {
          // Not a JSON error body, so there are no reasons to report.
        }
        throw new ApiError(
          response.status,
          `export failed with status ${response.status}`,
          reasons,
        );
      }
      const text = await response.text();
      if (/^\s*<(!doctype|html)/i.test(text)) {
        throw new ApiError(
          401,
          'export returned HTML instead of markdown; check authentication',
        );
      }
      return text;
    });
  }

  async getSheetTabs(
    spreadsheetId: string,
  ): Promise<ReadonlyArray<SheetTabMeta>> {
    const response = await this.#request(async () =>
      this.#apis.sheetsGet({
        fields:
          'sheets.properties(sheetId,sheetType,title,gridProperties.rowCount)',
        spreadsheetId,
      }),
    );
    // Only GRID sheets hold cell values. Naming an OBJECT (chart-only) sheet
    // in batchGet fails the whole request with "Invalid range". A missing
    // sheetType is treated as GRID, the API default.
    return (response.data.sheets ?? [])
      .filter(sheet => (sheet.properties?.sheetType ?? 'GRID') === 'GRID')
      .map(sheet => ({
        gid: String(sheet.properties?.sheetId ?? 0),
        rowCount: sheet.properties?.gridProperties?.rowCount ?? 0,
        title: sheet.properties?.title ?? '',
      }));
  }

  async batchGetValues(
    spreadsheetId: string,
    titles: ReadonlyArray<string>,
  ): Promise<ReadonlyArray<SheetValues>> {
    const values: Array<SheetValues> = [];
    for (let start = 0; start < titles.length; start += 25) {
      const chunk = titles.slice(start, start + 25);
      const ranges = chunk.map(title => `'${title.replaceAll("'", "''")}'`);
      const response = await this.#request(async () =>
        this.#apis.sheetsBatchGet(spreadsheetId, ranges),
      );
      const valueRanges = response.data.valueRanges ?? [];
      for (let index = 0; index < chunk.length; index += 1) {
        values.push(valueRanges[index]?.values ?? []);
      }
    }
    return values;
  }
}
