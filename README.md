# doppelganger

Maintain a local plain text mirror of Google Drive files so LLMs and people can search them with tools like grep and rg. Google Docs become markdown (one file per tab), Google Sheets become CSV (one file per tab).

Run without installing:

```sh
npx @joewalker/doppelganger sync --config path/to/doppelganger.json
```

See `doppelganger help` for commands and options, and `docs/spec.md` for the design.
