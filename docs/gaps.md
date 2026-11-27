# Known gaps

This lists what is outstanding after the initial implementation (commit 5fd1804). The code covers the original implementation plan, and `pnpm tsc`, `pnpm test` (100% coverage) and `pnpm lint` are clean. The items below are verification that was not completed and missing documentation. Earlier evidence comes from an end-to-end run against real Drive whose output is in `cache/tmp/e2e-run` (gitignored, dated 2026-08-28, so it predates the final commit and should be re-checked against current code).

## Verification not completed

### Real export fixtures were never captured

The planned fixtures in `src/__test__/fixtures/` do not exist; tests use synthetic inline data. So nothing pins the real export artifacts the transforms target: bold headings, backslash escapes, base64 image references, multiply percent-encoded URLs, and `?tab=` relative links. It is also unconfirmed whether nested `childTabs` are returned with the fields filter used by `getDocumentTabs`. Capturing sanitized real exports and the matching `documents.get` JSON (including a nested tab) would close this.

### End-to-end testing was partial

The only e2e run used a single `ids` rule covering one document and one spreadsheet. Still to do against real Drive:

- A folder rule, a `fullText` rule, an `accessedWithinDays` rule, and a `drive` rule.
- Running sync twice and confirming `git status` is clean and mtimes are unchanged (idempotency).
- `sync --dry-run` and `status` output.
- Removing access to a test doc to produce a 403, and confirming no deletions occur alongside the error.
- A sync with a token that lacks the Drive scope (a plain `gcloud auth login`), confirming the 403s are reported as failures and nothing is removed. The code now treats a 403 as the file being gone only when every reason in the response is a per-file one (`insufficientFilePermissions`, `appNotAuthorizedToFile`, `forbidden`), so this checks that real Drive reports the scope problem with a different reason such as `insufficientPermissions`. It also checks that the reason for a per-file 403 is one of those three; if Drive uses another, a revoked file would block removals instead of being removed.
- A rename of a file and of a tab, confirming path migration.
- A file in a shared drive, confirming the output path uses the shared drive's real name rather than the generic "Drive" that `files.get` reports for a shared drive root, and that a mirror made before that fix moves out of `gdrive/Drive/`.

What the run did confirm: per-tab files are produced, `?tab=` and heading links are rewritten to relative `.md` paths, frontmatter is stable, and sheets produce one CSV per tab.

## Documentation

- The README does not document the config file format, the rule selectors, the `remove` modes, the output layout, or the state file.
