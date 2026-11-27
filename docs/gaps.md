# Known gaps

This lists what is outstanding after the initial implementation (commit 5fd1804). The code covers the original implementation plan, and `pnpm tsc`, `pnpm test` (100% coverage) and `pnpm lint` are clean. The items below are unspecified behavior, likely bugs, and verification that was not completed. Evidence for the bugs comes from an end-to-end run against real Drive whose output is in `cache/tmp/e2e-run` (gitignored, dated 2026-08-28, so it predates the final commit and should be re-checked against current code).

## Spec gaps

### Manual removal has no mechanism

The spec says some rules should "remove only manually", and config supports `remove: "manual"`, but there is no command that performs a manual removal. When a manual rule is deleted from the config, the files it claimed become orphaned (see the unclaimed-entry handling at the top of `runSync` in `src/sync.ts`): they are kept and reported on every run. The only way to get rid of them is to delete the output files and hand-edit the state file.

Options to decide between:

- A `remove <fileId|rule>` command that deletes owned paths and drops the state entry.
- A `prune` command (or `sync --prune-orphans`) that removes all orphaned entries.
- Documenting a supported manual process.

### Authentication setup is undocumented

The gcloud requirement and the `gcloud auth login --enable-gdrive-access` step only appear in an error message from `src/token.ts`. Neither the spec nor the README tells a user what scopes or setup are needed before the first run.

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

- The README uses `npx`, while AGENTS.md prefers `pnpx`. Pick one (`npx` is the more widely understood for end users).
- The README does not document the config file format, the rule selectors, the `remove` modes, the output layout, or the state file.
- None of the above are filed as GitHub issues yet.
