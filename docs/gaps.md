# Known gaps

This lists what is outstanding after the initial implementation (commit 5fd1804). The code covers the original implementation plan, and `pnpm tsc`, `pnpm test` (100% coverage) and `pnpm lint` are clean. The items below are unspecified behavior, likely bugs, and verification that was not completed. Evidence for the bugs comes from an end-to-end run against real Drive whose output is in `cache/tmp/e2e-run` (gitignored, dated 2026-08-28, so it predates the final commit and should be re-checked against current code).

## Spec gaps

### Empty self-links from the export

Google's markdown export renders a tab's link to itself as an empty link, e.g. `[**One-pager**]()`. These pass through untouched and appear in the output (two instances in the e2e run, in `one-pager.md` and `blueprint-how-to.md`). The spec should say what to do: drop the link and keep the text, or link to the containing file.

### Text fragment encoding

Heading links are written as `[text](<file.md#:~:text=Heading Title>)` with the heading text unencoded, following the spec's example. Text fragment syntax treats `-`, `&` and `,` specially, so headings containing those characters will not match in browsers. The spec should confirm whether raw text is intended (simpler for grep and LLM reading) or whether those characters should be percent-encoded.

### Concurrent runs

Nothing prevents two `sync` runs against the same state file and output directory at the same time. The spec does not say whether a lock file is required.

## Likely bugs

### Shared drive roots are all named "Drive"

In the e2e run a shared drive document landed at `gdrive/Drive/Product Blueprints (incl. Templates)/...` with `drivePath: /Drive/...`. Calling `files.get` on a shared drive root ID succeeds and returns the generic name "Drive", so the `drives.get` fallback in `GoogleClient.getFolder` (`src/google-client.ts`) never runs; it only triggers on 403/404. The consequences are that the real shared drive name is lost and that files from different shared drives merge under a single `Drive/` folder.

A likely fix is to detect a root (a folder result with no parents whose id equals the file's `driveId`) and resolve its name via `drives.get`. That needs `driveId` requested in the file fields.

### A 403 caused by the token is treated as the file being gone

Found by reading the code, not reproduced against real Drive. `selectFiles` in `src/rules.ts` records any 403 or 404 from `getFile` on an `ids` rule as gone (`forbidden` or `notfound`). The sticky-claim lookup and the per-file fetch in `src/sync.ts` do the same through `goneStatusOf`. Gone entries are removed (output files, raw cache entry and state entry) whenever the run is not degraded and had no transient failure.

Drive reports a token without the needed scope as a 403, so a sync run after a plain `gcloud auth login` (no `--enable-gdrive-access`) would likely mark every file in an `ids` rule as forbidden and delete everything those rules had mirrored. Other account-level 403s, such as the Drive API being disabled on the project, probably behave the same way. Rules that list files (folder, `fullText`, `accessedWithinDays`, `drive`) are safer because a 403 from `listFiles` is a rule failure, which marks the run degraded and suppresses all removals.

A likely fix is to tell an account-level 403 apart from a per-file one using the error reason in the response (for example `insufficientPermissions` or `accessNotConfigured` versus a file-specific `forbidden`), and to treat the account-level kind as a run-level failure that blocks removals. The "Removing access to a test doc" check under end-to-end testing below covers the per-file case only; a run with a deliberately under-scoped token would cover this one.

## Verification not completed

### Real export fixtures were never captured

The planned fixtures in `src/__test__/fixtures/` do not exist; tests use synthetic inline data. So nothing pins the real export artifacts the transforms target: bold headings, backslash escapes, base64 image references, multiply percent-encoded URLs, and `?tab=` relative links. It is also unconfirmed whether nested `childTabs` are returned with the fields filter used by `getDocumentTabs`. Capturing sanitized real exports and the matching `documents.get` JSON (including a nested tab) would close this.

### End-to-end testing was partial

The only e2e run used a single `ids` rule covering one document and one spreadsheet. Still to do against real Drive:

- A folder rule, a `fullText` rule, an `accessedWithinDays` rule, and a `drive` rule.
- Running sync twice and confirming `git status` is clean and mtimes are unchanged (idempotency).
- `sync --dry-run` and `status` output.
- Removing access to a test doc to produce a 403, and confirming no deletions occur alongside the error.
- A rename of a file and of a tab, confirming path migration.

What the run did confirm: per-tab files are produced, `?tab=` and heading links are rewritten to relative `.md` paths, frontmatter is stable, and sheets produce one CSV per tab.

## Documentation

- The README does not document the config file format, the rule selectors, the `remove` modes, the output layout, or the state file.
