# Export fixtures

`export-overview.md` is a per-tab markdown export in the shape Google Docs produces. The text is invented, because real exports come from private documents. The markdown artifacts are copied from real exports of about 290 documents: the `# **bold**` headings, the backslash escapes (`\-`, `\&`, `\!`, `\.`, `\_`), the `\|` and `\(` escapes that must be kept, relative `?tab=` and `#heading=` links, the empty `[**Title**]()` self-link, a bold-link heading, base64 image reference definitions at the end of the file with no trailing newline, and single-encoded `%25` in URLs (which must not be touched).

`export-overview.expected.md` is the reviewed output of the transform and link pipeline. `pnpm test -u` regenerates it, so read the diff before accepting it.

What the corpus did not contain: a multiply-encoded URL such as `%2525252523`. That case is covered only by the synthetic test in `transform.test.ts` (see [#3](https://github.com/joewalker/doppelganger/issues/3)).

No real `documents.get` response is captured here. None is needed to confirm nested tabs: a full sync on 2026-11-27 mirrored a document with 69 tabs nested under a parent, which shows that `childTabs` are returned with the fields filter in `getDocumentTabs`.
