Doppelganger is a tool to clone files from Google Drive to the local filesystem to enable LLMs to quickly gain context using tools like grep / rg.

## Requirements:

- one way sync (drive to local, not v-v)
  - gdocs -> markdown
    - syncing of separate tabs to separate docs retaining the document grouping
  - gsheets -> csv, one file per tab (Drive's CSV export only covers the first tab)
    - use values:batchGet with chunking and Retry-After backoff (per-minute quota); cell hyperlinks don't matter (CSV export drops them; includeGridData recovers them at cost)
- zero install, which probably means the ability to run using npx ... (see the bzjs project)
- typescript to help me review
- the ability to configure the files that are synced. for example:
  - sync files accessed in the last X days and remove when not accessed outside of that time
  - sync all files that mention Z however old they are and remove only manually
  - sync all the files in some folder/drive/etc
- all output should be suitable for LLM consumption
- distinguish "gone from Drive" (trashed, 404, or a 403 whose reasons are all per-file) from transient and account-level API errors (such as a 403 for a token without the Drive scope); never delete on error
- the sync process should be stable / idempotent (to avoid churning git), so no inclusion of "sync time" in the front matter

## Markdown tweaks applied to the Google API export

- re-write gdocs internal links to repo internal markdown links (links to un-synced docs are left as docs.google.com URLs, which open in a web browser)
  - tab links go to the correct file
  - links to headings use links to text fragments (e.g. `[link text](<doc.md#:~:text=Heading Title>)`). No need to verify the existence of link destinations.
    - heading text is kept raw where possible so it stays readable and greppable; spaces and inner hyphens are literal (the link is angle-bracketed). Characters that are text directive syntax (`&`, `,`, and a `-` at the start or end of the heading), that would end the destination (`<`, `>`, `#`), or that would be misread as an escape or as markdown (`%`, `(`, `)`) are percent-encoded (e.g. `Top, Bugs & More` becomes `Top%2C Bugs %26 More`)
  - the export writes a tab's link to itself as an empty link (e.g. `[**One-pager**]()`); these link to the file being written (e.g. `[**One-pager**](<one-pager.md>)`)
- Strip base64 inline images from doc exports (95% of test export size was `[imageN]: <data:image/png...>` reference definitions); replace with a placeholder. (However see also "Future additions")
- Repair multiply-percent-encoded URLs in exports (e.g. `%2525252523` for `#`) before link matching, and even in links we don't rewrite
- configurable regexp based export tweaks (for example gdocs uses `# **bold in headings**` which feels duplicative and detrimental to the reading experience)
- Simplify known export artifacts:
  - bold-in-headings `# **bold headings**` -> `# bold headings`
  - backslash escapes like `\-` and `\&` -> `-` and `&`
- addition of front-matter for metadata like original URL, author, etc (stable fields only, per the idempotency requirement). Drive's modified time is deliberately left out: it is per document, not per tab, so including it would rewrite every tab file of a document whenever any one tab changed. The git history of the mirror records when content changed

## Possible future additions:

Not for now, but don't make design decisions that make these hard in the future:

- Copy embedded images in documents from gdrive to a separate file and link from the markdown
- Copy comments to footnotes
- Add an index.md to aid navigation of documents

## Notes:

- We'll need a file to store sync state in, including which rule(s) claim each file. We should commit this to git, so use formatted json rather than all in one line, and avoid including sync times for stability.
- Only one `sync` or `prune` run may mutate the state file, output directory and raw cache at a time. A run takes an exclusive lock file at `cache/doppelganger.lock` (gitignored) holding its pid, and fails immediately if another live process holds it. A lock left by a process that no longer exists is replaced. `--dry-run` writes nothing, so it does not take the lock
- A file matched by multiple sync rules is removed only when no rule still claims it
- When a rule is deleted from the config, the files only it claimed are orphaned: sync keeps and reports them, and `doppelganger prune` removes them (output files, raw cache and state entry). Renaming a rule counts as deleting it. Prune re-evaluates the rules first and refuses to prune if any rule fails. An orphan that cannot be removed is reported and kept in state; the rest are still pruned
- A `remove: "manual"` rule keeps every file it has claimed, even after its query stops matching. There are two ways to remove those files:
  - To drop only the files the rule no longer matches and keep the rule, set it to `remove: "auto"`, run sync, then set it back to `"manual"`. Sync skips all removals when it hits a rule failure or a fetch error, so check that the auto run reported no problems before switching back
  - To drop everything the rule claims, delete the rule from the config and run prune. Renaming a manual rule has the same effect on the files the old name kept but the query no longer matches: they become orphans, and prune deletes them
- Log skipped file types (slides, PDFs, uploads) rather than ignoring them silently
- There are several ways to authenticate with google docs/drive, the easiest currently is gcloud however this may change, so the design should make it easy to swap the drive access to a different implementation. The swap point is the `TokenProvider` interface in `src/token.ts`: anything that can supply an OAuth access token and discard a stale one can replace gcloud
  - The gcloud implementation runs `gcloud auth print-access-token` for the active gcloud account, so the user must first run `gcloud auth login --enable-gdrive-access`. The Drive scope that flag adds is the only scope needed, and it covers the Drive, Docs and Sheets calls and the per-tab export. The README documents this setup for users
  - Access is read-only in practice (sync only lists, gets and exports), but the Drive scope gcloud grants is not read-only, so the token must stay in memory and never be written to the output directory, the raw cache or the state file
  - The token is fetched once per run and refreshed once after a 401. A missing gcloud binary or a failed token request fails the run with a message saying how to fix it
- The mozilla-notes repo contains an early attempt (`bin/gdrive-sync.py`), however it's not configurable, and should be ignored for now.
- AGENTS.md in the mozilla-notes repo contains notes about "Reading Google Docs". Other options may be available
- Apply regexp tweaks before link resolution, so heading text fragments match the final file bytes (the bold-in-headings strip is what makes them match)
- The per-tab export endpoint (`docs.google.com/document/d/ID/export?format=markdown&tab=t.X`) may be undocumented, however its usage is common so we can rely on it for now
- `#bookmark=` links have no Docs API lookup; fall back to plain file links
- Skip writes when bytes are unchanged, to keep mtimes stable for watchers/backups
