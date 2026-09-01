# Doppelganger implementation plan

## Context

Doppelganger ([docs/spec.md](/Users/jwalker/Projects/doppelganger/docs/spec.md)) one-way-syncs Google Drive files to the local filesystem so LLMs can gain context with grep/rg: Docs become per-tab markdown with rewritten links and cleaned export artifacts, Sheets become one CSV per tab. The scaffold at /Users/jwalker/Projects/doppelganger is config-complete but code-empty; /Users/jwalker/Projects/bzjs is the realized template whose conventions (bin shims, injectable CliIo, parseArgs, TDD to 100% coverage) this project mirrors. Key API behaviors were verified live: per-tab markdown export via `docs.google.com/document/d/ID/export?format=markdown&tab=t.X` (byte-stable), headingId->text maps via one `documents.get?includeTabsContent=true`, rule queries via `files.list` (`viewedByMeTime`, `fullText contains`), Sheets `values:batchGet`.

Decisions already made by Joe: use the googleapis SDK (not zero-dep fetch); config default `.config/doppelganger/doppelganger.json`, usually overridden by `--config PATH`; output layout mirrors the Drive folder path; CLI surface is `sync` + `status`.

## Dependencies (needs approval at install time per AGENTS.md)

Use the scoped per-API packages rather than the monolithic `googleapis` meta-package (same SDK, ~50x smaller install, matters for pnpx cold-start): `@googleapis/drive`, `@googleapis/docs`, `@googleapis/sheets`. These bring `google-auth-library` transitively. Auth: our own `TokenProvider` (shells out to `gcloud auth print-access-token`) feeds an `OAuth2Client` via `setCredentials({ access_token })`; on 401, refresh the token once and retry. The per-tab export endpoint is not in any SDK, so that one call uses global `fetch` with the same token.

## Module layout (bzjs conventions: lib in src/, CLI in src/cli/, shims in src/bin/, tests in src/**test**/)

- `src/types.ts` - shared types: Config, Rule, Tweak, SyncState, FileEntry, TabMeta, CorpusMap, SyncReport. `readonly`/`ReadonlyArray` throughout.
- `src/token.ts` - `TokenProvider` interface + `GcloudTokenProvider` (injectable execFile; actionable error naming `gcloud auth login --enable-gdrive-access`).
- `src/google-client.ts` - the only module touching Google. Defines our own narrow `GoogleApi` interface and implements it over the SDK clients plus raw fetch for `exportDocTab(id, tabId)`. Tests mock our interface, never the SDK. Methods: listFiles (paginated, allDrives params), getFile, listFolderChildren, getDocumentTabs (tab ids/titles + headingId->text per tab, recursing childTabs), exportDocTab, getSheetTabs, batchGetValues (25-range chunks). Retry-After-aware backoff: retry 429/5xx/network with 15s floor on 429, fail fast on 403/404, 401 token-refresh once.
- `src/config.ts` - load/validate config; compile user tweak regexps eagerly so bad patterns fail at startup.
- `src/state.ts` - load/save the committed state file: formatted JSON, sorted keys at every level, trailing newline, no timestamps beyond Drive's own modifiedTime.
- `src/paths.ts` - slugify/safe-segment (port the semantics from mozilla-notes bin/gdrive-sync.py), Drive folder-path resolution with cache and shared-drive-root fallback, local path computation, collision handling, containment guard (every write/delete must resolve inside the output root).
- `src/raw-cache.ts` - `cache/raw/<fileId>/` (gitignored) holding `meta.json` (title, modifiedTime, drivePath, url, owners, tabs incl. heading maps) plus one raw `<tabId>.md` or `<tabId>.csv` per tab. Hit iff modifiedTime matches the phase-1 listing; miss wipes and refetches.
- `src/rules.ts` - rule -> query (accessedWithinDays -> viewedByMeTime; fullText contains; ids -> getFile; folder -> recursive BFS over listFolderChildren; drive -> corpora=drive listing). Merges into fileId -> claims; sticky claims for `remove: "manual"` rules from prior state; per-rule failure marks the run selection-degraded.
- `src/csv.ts` - deterministic RFC 4180 rendering (LF, minimal quoting).
- `src/transform.ts` - pure text pipeline per doc tab: percent-encoding repair -> built-in artifact tweaks (bold-in-headings, backslash unescapes, base64 image reference strip + placeholder) -> user regexps in config order.
- `src/links.ts` - build CorpusMap from raw-cache metas + computed paths; rewrite doc/tab/heading/bookmark/sheet links to relative paths; heading links become `[text](<rel.md#:~:text=Heading Title>)` via the heading map (unknown id -> plain file link); unsynced links stay as repaired docs.google.com URLs.
- `src/frontmatter.ts` - stable YAML frontmatter, fixed field order (title, tab, url, id, drivePath, owners, modified).
- `src/sync.ts` - orchestrator (algorithm below) returning a SyncReport.
- `src/cli/runtime.ts` - CliIo/processIo/errorMessage, copied from bzjs.
- `src/cli/sync.ts`, `src/cli/status.ts`, `src/cli/help.ts` - parseArgs (strict, as-const options), colocated help strings, `run<X>Command(args, io, env, cwd)` -> exit code.
- `src/bin/doppelganger.ts` - shebang dispatcher (sync | status | help); package.json `bin: { "doppelganger": "./dist/bin/doppelganger.js" }`.
- `src/index.ts` - public exports to satisfy package exports.

Scaffold gaps to close first: copy tsconfig.json + tsconfig.build.json from bzjs (both missing, both referenced by scripts), fill `bin`, add README stub.

## Config and state schemas

Config (default `<cwd>/.config/doppelganger/doppelganger.json`, `--config PATH` overrides; relative paths inside resolve against cwd):

```json
{
  "output": "gdrive",
  "state": ".config/doppelganger/doppelganger-state.json",
  "rules": [
    {
      "name": "recent",
      "select": { "accessedWithinDays": 30 },
      "remove": "auto"
    },
    {
      "name": "project-x",
      "select": { "fullText": "Project X" },
      "remove": "manual"
    },
    {
      "name": "team-folder",
      "select": { "folder": "<folderId>" },
      "remove": "auto"
    },
    { "name": "pinned", "select": { "ids": ["1AbC..."] }, "remove": "manual" }
  ],
  "tweaks": [
    { "pattern": "^Confidential.*$", "flags": "gm", "replacement": "" }
  ],
  "maxSheetRows": 20000
}
```

Validation: unique rule names, exactly one selector per rule (`accessedWithinDays` | `fullText` | `folder` | `drive` | `ids`), `remove` required.

State (committed, default path above): `{ "version": 1, "files": { "<fileId>": { title, kind, url, drivePath, modifiedTime, paths: [...], rules: [...], status } } }`. `status` is ok | trashed | forbidden | notfound | exportfail | skipped. `paths` (repo-relative, per tab) is what removal and rename migration operate on. Heading maps live only in the gitignored raw cache; a fresh clone just refetches.

Output layout mirrors Drive folders under `output`: single-tab doc -> `<segments>/<slug>--<id8>.md`; multi-tab doc -> `<slug>--<id8>/<tab-slug>.md` (collision inside a doc appends the tabId); sheet -> `<slug>--<id8>/<tab-slug>.csv`.

## Sync algorithm

1. Select: run each rule's query (no mimeType filter so slides/PDFs surface and get logged as skipped). Union into fileId -> claim set; add sticky claims from state for manual rules. Query failure => selection-degraded run.
2. Fetch raw: for each desired doc/sheet, cache hit iff meta.json modifiedTime matches. Miss: docs -> one documents.get then one export per tab; sheets -> tab list, skip tabs over maxSheetRows (logged), batchGet -> CSV into cache. Failures set per-file status and leave previous cache/output untouched. Small promise pool (~4) sharing the backoff.
3. Corpus map: from all desired-and-cached metas, compute local paths and docId/tabId/headingId/sheetId lookups.
4. Transform: output is a pure function of (raw bytes, corpus map, config), so link rewriting self-heals when the sync set changes without refetching. Order per spec: repairs and tweaks before link resolution, then frontmatter. Sheets copy CSV verbatim.
5. Write-if-changed: byte-compare first (stable mtimes). If computed paths differ from state paths (file/tab rename), write new, delete stale owned paths (safe migration, not removal).
6. Removals: candidates are entries gone from Drive (trashed/forbidden/notfound) or unclaimed with all previously-claiming rules `remove: "auto"`. Skip all removals when selection-degraded or any transient error occurred (never delete on error). Deletes only paths owned by state, containment-checked; prune empty dirs and raw-cache dirs.
7. Persist state (sorted, formatted) + deterministic report to stdout; errors to stderr. Exit 0 when clean, 1 on config/auth failure or transient per-file errors.

`sync --dry-run`: phase 1 + diff vs state, prints would-fetch/would-remove, writes nothing. `sync --force`: ignore cache hits. `status`: offline; prints per-file status/rules/paths from state in stable order.

## TDD milestones (each ends `pnpm tsc && pnpm test && pnpm lint` clean; red/green per AGENTS.md)

- M0 fixtures: capture real per-tab exports (bold headings, escapes, base64 images, doc/tab/heading/bookmark links, multiply-encoded URL), the matching documents.get JSON including a nested childTab, a single-tab doc, files.list page pair, sheets get + batchGet with quoting-hostile cells. Sanitize confidential text, keep artifacts. Store in `src/__test__/fixtures/`.
- M1 scaffold: tsconfigs from bzjs, bin entry, runtime.ts, dispatcher + help, bin.test.ts (vi.mock + dynamic import).
- M2 config.ts, M3 state.ts, M4 paths.ts, M5 token.ts (mocked exec).
- M6 google-client.ts: mocked GoogleApi/fetch/timers; backoff, pagination, tab+heading extraction from fixtures, chunking. (Install the three @googleapis packages at the start of M6 - ask first per AGENTS.md.)
- M7 csv.ts + transform.ts (fixture snapshots), M8 links.ts + frontmatter.ts (every rewrite case).
- M9 raw-cache.ts + rules.ts (incl. folder BFS, sticky manual claims, degraded flag).
- M10 sync.ts against a fake GoogleApi: first sync, no-op rerun (zero writes), modified refetch, auto-unclaim removal, manual sticky retention, trashed removal, transient-error-blocks-removals, rename migration, dry-run.
- M11 CLI commands + exit codes + help snapshots + index.ts.
- M12 coverage to 100 (project skill coverage-to-100), format, then manual end-to-end against real Drive.

## Verification

Unit/integration: vitest with fixtures and fake GoogleApi, 100% coverage thresholds already configured. End-to-end: run `pnpm tsc && node dist/bin/doppelganger.js sync --config <test config>` against a scratch output dir with a 2-3 rule config covering a multi-tab doc, a sheet, and a folder rule; verify per-tab files, link rewrites, and frontmatter by inspection; then run sync twice and confirm `git status` is clean (idempotency) and mtimes unchanged; run --dry-run and status; simulate a 403 by removing access to a test doc and confirm no deletions occur alongside the error.

## Risks

- Undocumented per-tab export endpoint: isolated to one method; future --verify (word-count vs Docs API) is the mitigation.
- childTabs coverage of the fields filter unconfirmed; the M0 nested-tab fixture settles it.
- googleapis SDK types are awkward to mock: mitigated by wrapping in our own GoogleApi interface at the boundary.
- Sheets per-minute quota: 15s floor on 429 + chunked batchGet + low concurrency.
- Renames churn git once by design (path migration), then stable.
- Percent-repair may decode a legitimately encoded %25 in content: accepted, fixture-pinned.
