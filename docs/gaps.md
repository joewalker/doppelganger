# Known gaps

This lists what is still outstanding. `pnpm tsc`, `pnpm test` (100% coverage) and `pnpm lint` are clean. The evidence below comes from a full sync of a real mirror on 2026-11-27 using a single `accessedWithinDays: 60` rule with `remove: "manual"`, which matched about 350 files (290 mirrored, 61 skipped as unsupported types).

## Confirmed by the full run

- Nested `childTabs` are returned with the fields filter used by `getDocumentTabs`. One document had 72 tabs, 69 of them nested under a parent tab, and all 72 were mirrored with tab IDs matching those Google reports.
- The `accessedWithinDays` rule works against real Drive.
- Shared drive roots are named from `drives.get` (for example `MDN/`, `Networking/`, `SpiderMonkey/`), and the mirror made before that fix moved out of `gdrive/Drive/` completely, leaving no `Drive/` paths in the output or the state file.
- Files that are not changed are not rewritten (620 unchanged, 124 written).

## Fixed after the full run, not yet re-run

The run reported three spreadsheets as failing with `Invalid range: '<tab title>'`. The tab names (such as "Chart of History") suggest chart sheets, which have no cells, so naming them in `values.batchGet` fails the whole request. `getSheetTabs` now asks for `sheetType` and leaves out every sheet that is not `GRID`. This could not be checked against the live API from the development session, so the next sync should confirm the three spreadsheets are mirrored and the problems are gone.

These failures also counted as transient, so they blocked every removal in the run, and since they recurred on every run they would have blocked removals indefinitely. Any other error that recurs deterministically will behave the same way (see "Open questions").

## Verification not completed

### Export fixtures

No multiply percent-encoded URL (such as `%2525252523`) appears in any of the real exports, so that repair is still only tested with synthetic input. A single-encoded `%25` does occur in real URLs, and the fixture in `src/__test__/fixtures/` checks it is left alone.

### End-to-end testing

Still to do against real Drive:

- A folder rule, a `fullText` rule, a `drive` rule, and an `ids` rule against the current code.
- Running sync twice in a row and confirming `git status` is clean and mtimes are unchanged (idempotency).
- `sync --dry-run` and `status` output.
- Removing access to a test doc to produce a 403, and confirming no deletions occur alongside the error.
- A sync with a token that lacks the Drive scope (a plain `gcloud auth login`), confirming the 403s are reported as failures and nothing is removed. The code treats a 403 as the file being gone only when every reason in the response is a per-file one (`insufficientFilePermissions`, `appNotAuthorizedToFile`, `forbidden`), so this checks that real Drive reports the scope problem with a different reason such as `insufficientPermissions`. It also checks that the reason for a per-file 403 is one of those three; if Drive uses another, a revoked file would block removals instead of being removed.
- A rename of a file and of a tab, confirming path migration.
- A `remove: "auto"` rule dropping a file, since the full run used only a manual rule and removed nothing.

## Open questions

- Every tab file of a document carries the document's `modified` time in its frontmatter, so an edit to one tab rewrites every tab file. In the full run one edit to a 72-tab document changed 72 files by one line each. Drive does not give a per-tab modified time, so the options are to accept the churn or drop `modified` from the frontmatter of multi-tab documents.
- A fetch error that is not a gone status counts as transient and blocks all removals. That is the safe choice for network and quota errors, but a 400 that will fail the same way on every run blocks removals until someone fixes it, and the only sign is the `problem:` line in the output.
