/**
 * A user-supplied regular expression tweak, compiled at configuration load
 * time so invalid patterns fail before any syncing starts.
 */
export interface CompiledTweak {
  readonly regExp: RegExp;
  readonly replacement: string;
}

export type RemovePolicy = 'auto' | 'manual';

export type RuleSelect =
  | { readonly accessedWithinDays: number }
  | { readonly fullText: string }
  | { readonly folder: string }
  | { readonly drive: string }
  | { readonly ids: ReadonlyArray<string> };

/**
 * One sync rule: a Drive selection query plus the removal policy for files
 * the rule stops selecting.
 */
export interface Rule {
  readonly name: string;
  readonly select: RuleSelect;
  readonly remove: RemovePolicy;
}

export type FileKind = 'document' | 'spreadsheet' | 'other';

export type FileStatus =
  | 'ok'
  | 'trashed'
  | 'forbidden'
  | 'notfound'
  | 'exportfail'
  | 'skipped';

/**
 * One synced file as recorded in the committed state file. paths lists every
 * local file the entry owns (one per tab), relative to the repository root;
 * removals and rename migration operate on it.
 */
export interface FileEntry {
  readonly drivePath: string;
  readonly kind: FileKind;
  readonly modifiedTime: string;
  readonly paths: ReadonlyArray<string>;
  readonly rules: ReadonlyArray<string>;
  readonly status: FileStatus;
  readonly title: string;
  readonly url: string;
}

/**
 * The committed sync state: no timestamps beyond Drive's own modifiedTime,
 * so re-serializing an unchanged state is byte-identical.
 */
export interface SyncState {
  readonly files: Readonly<Record<string, FileEntry>>;
  readonly version: 1;
}

/**
 * Metadata for one Drive file as returned by files.list or files.get.
 */
export interface DriveFileMeta {
  readonly id: string;
  readonly mimeType: string;
  readonly modifiedTime: string;
  readonly name: string;
  readonly owners: ReadonlyArray<string>;
  readonly parents: ReadonlyArray<string>;
  readonly trashed: boolean;
  readonly webViewLink: string;
}

/**
 * One document tab in document order (parents before children): its id,
 * title, and headingId to heading text map.
 */
export interface DocTabMeta {
  readonly headings: Readonly<Record<string, string>>;
  readonly tabId: string;
  readonly title: string;
}

/**
 * One spreadsheet tab: gid (as a string, matching link gid= parameters),
 * title, and row count for the maxSheetRows guard. Only grid tabs are
 * listed; chart and data source sheets have no cell values to mirror.
 */
export interface SheetTabMeta {
  readonly gid: string;
  readonly rowCount: number;
  readonly title: string;
}

export type SheetValues = ReadonlyArray<
  ReadonlyArray<string | number | boolean>
>;

/**
 * The narrow surface of the Google APIs that doppelganger uses. The
 * production implementation wraps the googleapis SDK; tests substitute
 * fakes of this interface.
 */
export interface GoogleApi {
  listFiles(
    query: string,
    driveId?: string,
  ): Promise<ReadonlyArray<DriveFileMeta>>;
  getFile(fileId: string): Promise<DriveFileMeta>;
  getFolder(
    folderId: string,
  ): Promise<{ readonly name?: string; readonly parent?: string } | undefined>;
  getDocumentTabs(documentId: string): Promise<ReadonlyArray<DocTabMeta>>;
  exportDocTab(documentId: string, tabId: string): Promise<string>;
  getSheetTabs(spreadsheetId: string): Promise<ReadonlyArray<SheetTabMeta>>;
  batchGetValues(
    spreadsheetId: string,
    titles: ReadonlyArray<string>,
  ): Promise<ReadonlyArray<SheetValues>>;
}

/**
 * One tab of a synced file as seen by the link rewriter: its local path
 * relative to the output root and, for documents, the headingId to heading
 * text map used to build text fragments.
 */
export interface CorpusDocTab {
  readonly headings: Readonly<Record<string, string>>;
  readonly path: string;
  readonly tabId: string;
}

/**
 * Everything the link rewriter knows about one synced file. The first tab
 * is the default link target.
 */
export interface CorpusEntry {
  readonly kind: 'document' | 'spreadsheet';
  readonly tabs: ReadonlyArray<CorpusDocTab>;
}

export type CorpusMap = ReadonlyMap<string, CorpusEntry>;

/**
 * A parsed and validated configuration. Paths are absolute.
 */
export interface Config {
  readonly output: string;
  readonly statePath: string;
  readonly rules: ReadonlyArray<Rule>;
  readonly tweaks: ReadonlyArray<CompiledTweak>;
  readonly maxSheetRows: number;
}
