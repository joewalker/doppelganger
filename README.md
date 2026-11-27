# doppelganger

Maintain a local plain text mirror of Google Drive files so LLMs and people can search them with tools like grep and rg. Google Docs become markdown (one file per tab), Google Sheets become CSV (one file per tab).

Run without installing:

```sh
npx @joewalker/doppelganger sync --config path/to/doppelganger.json
```

See `doppelganger help` for commands and options, and `docs/spec.md` for the design.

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
