# doppelganger

Maintain a local plain text mirror of Google Drive files so LLMs and people can search them with tools like grep and rg. Google Docs become markdown (one file per tab), Google Sheets become CSV (one file per tab).

Run without installing:

```sh
npx @joewalker/doppelganger sync --config path/to/doppelganger.json
```

See `doppelganger help` for commands and options, and `docs/spec.md` for the design.

## Commands

- `doppelganger sync` evaluates the rules against Drive, fetches anything new or changed, writes the output files and removes files that are no longer wanted. `--dry-run` lists what would be fetched and removed without changing anything, and `--force` refetches everything, ignoring the raw cache.
- `doppelganger status` lists every tracked file from the state file without touching the network.
- `doppelganger prune` removes orphaned files, which are files whose only claiming rule has been deleted from the config. It also takes `--dry-run`.

Every command takes `--config PATH`, which defaults to `.config/doppelganger/doppelganger.json`. Run the commands from the root of the repository that holds the mirror: relative paths in the config, the raw cache (`cache/raw/`) and the lock file (`cache/doppelganger.lock`) are all resolved against the current directory, not against the config file. Add `cache/` to that repository's `.gitignore`.

## Configuration

The config file is JSON. A complete example:

```json
{
  "$schema": "https://raw.githubusercontent.com/joewalker/doppelganger/main/doppelganger.schema.json",
  "output": "synced-copies/google-drive",
  "maxSheetRows": 20000,
  "rules": [
    {
      "name": "recently-accessed",
      "select": { "accessedWithinDays": 60 },
      "remove": "auto"
    },
    {
      "name": "interop",
      "select": { "fullText": "Interop 2027" },
      "remove": "manual"
    },
    {
      "name": "team-folder",
      "select": { "folder": "1AbCdEfGhIjKlMnOpQrStUvWxYz" },
      "remove": "auto"
    }
  ],
  "tweaks": [{ "pattern": "^Draft: ", "replacement": "", "flags": "gm" }]
}
```

The top level keys are:

- `output` (required): the directory the mirror is written to.
- `rules` (required): the rules that pick which files to mirror, described below.
- `state`: the path of the state file. It defaults to `doppelganger-state.json` in the same directory as the config file.
- `maxSheetRows`: spreadsheet tabs with more rows than this are left out and reported on every run. The default is 20000, and 0 turns the limit off.
- `tweaks`: regular expression replacements applied to every exported document before links are rewritten. Each has a `pattern`, a `replacement` (which may use `$1` style groups) and optional `flags`, which default to `g`.

- `$schema`: ignored by doppelganger, but lets editors such as VS Code validate and autocomplete the file using [`doppelganger.schema.json`](doppelganger.schema.json). The schema is also published in the npm package, so `./node_modules/@joewalker/doppelganger/doppelganger.schema.json` works when doppelganger is a dependency.

Unknown keys are an error, so a typo fails the run instead of being ignored. The schema cannot check that rule names are unique or that a tweak pattern is a valid regular expression; doppelganger checks both when it runs.

### Rules

Each rule has a unique `name`, a `select` object holding exactly one selector, and a `remove` mode. The selectors are:

- `{ "accessedWithinDays": 60 }`: files you have opened in the last 60 days, in My Drive, shared with you, or in shared drives.
- `{ "fullText": "some words" }`: files whose content or title contains the text, using Drive's full text search.
- `{ "folder": "FOLDER_ID" }`: every file in a folder, including its subfolders.
- `{ "drive": "SHARED_DRIVE_ID" }`: every file in a shared drive.
- `{ "ids": ["FILE_ID", "FILE_ID"] }`: specific files.

IDs are the long strings in Drive URLs, for example the part after `/folders/` or `/d/`. Trashed files never match. A file can be claimed by several rules, and it is kept while any of them still claims it.

Only Google Docs and Google Sheets are mirrored. Other matches (slides, PDFs, uploaded files, folders) are logged as skipped. In a spreadsheet, chart sheets and data source sheets have no cell values and are left out.

### Remove modes

- `"auto"`: when the rule stops matching a file, the rule drops its claim, and the file's output is removed once no other rule claims it.
- `"manual"`: the rule keeps every file it has ever claimed, even after its query stops matching. This suits a `fullText` rule where you want the matches to stay.

Sync never removes anything in a run where a rule fails or a fetch fails. A file that is trashed, deleted, or no longer shared with you is gone from Drive, and its output is removed whatever its rules say, including manual ones. Any other error, such as a token without the Drive scope, is not taken to mean a file is gone: it is reported, and it blocks all removals for that run.

To drop the files a manual rule no longer matches while keeping the rule, set it to `"auto"`, run sync, check that the run reported no problems, then set it back to `"manual"`. To drop everything a rule claims, delete the rule and run `doppelganger prune`. Renaming a rule counts as deleting it.

## Output layout

Files are written under `output` in a directory tree that follows Drive. Files in My Drive go under `My Drive/`, files in a shared drive go under a directory named after the shared drive, and a file shared with you keeps only the part of its folder path you can see, working up from its own folder, so a file whose folder you cannot see goes at the top of `output`. Folder names are kept readable, with `/`, `\` and `:` replaced by `-`.

Each file name is a slug of the title followed by the first 8 characters of the Drive ID, so two files with the same title do not collide:

- A document with one tab becomes one file, such as `My Drive/Plans/roadmap--1AbCdEfG.md`.
- A document with several tabs becomes a directory with one markdown file per tab, such as `My Drive/Plans/roadmap--1AbCdEfG/overview.md`. Nested tabs are included alongside their parents.
- A spreadsheet always becomes a directory with one CSV per tab, such as `My Drive/budget--1XyZaBcD/summary.csv`.

When a file or tab is renamed or moved in Drive, the output moves to the new path on the next sync.

Each markdown file starts with frontmatter holding the document title, the tab title (for multi-tab documents), the Drive URL and ID, the Drive folder path, and the owners. It holds no times at all, not even Drive's modified time, which is per document rather than per tab. So an unchanged tab produces identical bytes even when another tab of the same document changes, and unchanged files are not rewritten.

Links between mirrored documents, including links to a tab or a heading, are rewritten to relative links to the local files. Heading links use text fragments such as `<overview.md#:~:text=Next steps>`. Links to documents that are not mirrored are left as Drive URLs. Inline images are replaced with a placeholder.

## State file

The state file records each mirrored file by Drive ID: its title, URL, kind, Drive folder path, Drive modified time, status, the rules that claim it, and the local paths it owns, relative to the current directory. Sync uses it to tell which local files belong to which Drive file, which is how renames, removals and orphans are handled. It is formatted JSON with no sync times, so it can be committed to git alongside the mirror and only changes when Drive does.

The status of a file is one of `ok`, `trashed`, `forbidden` (no longer shared with you), `notfound`, `exportfail` (the last fetch failed, so the previous output is kept) or `skipped`.

Raw exports are cached under `cache/raw/`, keyed by Drive ID, so a sync only downloads files whose Drive modified time has changed. Deleting the cache is safe; the next sync refetches everything.

## Authentication

Doppelganger gets its access to Google from the gcloud CLI, so before the first run you need the [Google Cloud CLI](https://cloud.google.com/sdk/docs/install) installed and logged in with Drive access:

```sh
gcloud auth login --enable-gdrive-access
```

Plain `gcloud auth login` does not grant Drive access, so the flag is required. The Drive scope is the only one doppelganger needs: the same token is used for the Drive, Docs and Sheets APIs and for the Docs markdown export.

On each run doppelganger calls `gcloud auth print-access-token` once and uses the token for the active gcloud account. If you have several accounts, `gcloud auth list` shows which one is active and `gcloud config set account you@example.com` switches it. The account must be able to open the files you want to mirror.

Doppelganger only reads from Drive, but the scope that `--enable-gdrive-access` grants is not read-only, so treat the gcloud login like any other Drive credential. Doppelganger keeps the token in memory for the length of a run (asking gcloud for a fresh one if Google rejects it) and never writes it to disk.

If the first run fails on authentication:

- `gcloud not found on PATH`: install the Google Cloud CLI and make sure `gcloud` is on your `PATH`.
- `could not get an access token from gcloud`: no account is logged in, or its credentials have expired. Run the login command above.
- `export returned HTML instead of markdown`: Google sent a sign-in page instead of the document, which usually means the active account was not logged in with Drive access. Run the login command above again.
