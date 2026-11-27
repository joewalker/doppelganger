import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { rewriteLinks } from '../links.js';
import { transformDocMarkdown, transformHeadings } from '../transform.js';
import type { CorpusEntry } from '../types.js';

// The fixture is a sanitized per-tab export: the text is neutral, but the
// markdown artifacts (spacing, escapes, definition layout, link shapes)
// are copied from real Google Docs exports. See fixtures/README.md.
const docId = '1DocAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const sheetId = '1SheetCccccccccccccccccccccccccccccccccccccc';
const overviewPath = 'Team/notes--1DocAaaa/overview.md';

// The heading map getDocumentTabs builds from documents.get, in the form
// the API reports the text (no markdown escapes, no bold markers).
const apiHeadings: Readonly<Record<string, string>> = {
  'h.bug000000000': 'Unsupported externally_connectable property',
  'h.dash00000000': 'Dashboards',
  'h.goals0000000': 'Goals - Q1 & Q2',
  'h.risks0000000': 'Risks',
};

async function readFixture(name: string): Promise<string> {
  return readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
}

function corpusFor(
  headings: Readonly<Record<string, string>>,
): ReadonlyMap<string, CorpusEntry> {
  return new Map<string, CorpusEntry>([
    [
      docId,
      {
        kind: 'document',
        tabs: [
          { headings, path: overviewPath, tabId: 't.0' },
          {
            headings: { 'h.detail000000': 'Detail Heading' },
            path: 'Team/notes--1DocAaaa/details.md',
            tabId: 't.details0000',
          },
        ],
      },
    ],
    [
      sheetId,
      {
        kind: 'spreadsheet',
        tabs: [
          { headings: {}, path: 'Team/budget--1SheetCc/a.csv', tabId: '812' },
        ],
      },
    ],
  ]);
}

describe('real export artifacts: overview tab', () => {
  async function run(): Promise<{ raw: string; output: string }> {
    const raw = await readFixture('export-overview.md');
    const headings = transformHeadings(raw, apiHeadings, []);
    const output = rewriteLinks(
      transformDocMarkdown(raw, []),
      overviewPath,
      corpusFor(headings),
      docId,
    );
    return { output, raw };
  }

  it('matches the reviewed expected output', async () => {
    const { output } = await run();
    await expect(output).toMatchFileSnapshot(
      './fixtures/export-overview.expected.md',
    );
  });

  it('strips base64 images and keeps text placeholders', async () => {
    const { output, raw } = await run();
    expect(raw).toContain('data:image/png;base64,');
    expect(output).not.toContain('data:image');
    expect(output).not.toMatch(/^\[image\d+\]:/m);
    expect(output).toContain('(image omitted)');
    expect(output.length).toBeLessThan(raw.length);
  });

  it('unbolds headings and bold-link headings, and unescapes artifacts', async () => {
    const { output } = await run();
    expect(output).toContain('# Quarterly Planning Notes\n');
    expect(output).toContain('## Goals - Q1 & Q2\n');
    expect(output).toContain(
      '## [Unsupported externally_connectable property](https://bugs.example.com/show_bug.cgi?id=1)',
    );
    expect(output).toContain('Ship the parser rewrite -\\> faster builds');
    expect(output).toContain('\\(sorry!\\)');
    expect(output).toContain('[https://example.com/q/7L7l7_BN.Qh1/]');
    expect(output).not.toMatch(/^#+ \*\*/m);
  });

  it('keeps singly-encoded percent signs in real URLs', async () => {
    const { output } = await run();
    expect(output).toContain('?p_days=14&p_url=%25&p_term=%25)');
  });

  it('keeps escapes the artifact set does not cover', async () => {
    const { output } = await run();
    // > and ( ) stay escaped: unescaping > can create a blockquote.
    expect(output).toContain('faster builds \\(maybe\\).');
    expect(output).toContain('[October 26 \\| Planning Day]');
    expect(output).toContain('| Metric | Value \\(Jan 2026\\) |');
  });

  it('rewrites ?tab= and heading links and the empty self-link', async () => {
    const { output } = await run();
    expect(output).toContain('[**Quarterly Planning Notes**](<overview.md>)');
    expect(output).toContain('[Details](<details.md>)');
    expect(output).toContain('[risks section](<overview.md#:~:text=Risks>)');
    expect(output).toContain(
      '[other tab](<details.md#:~:text=Detail Heading>)',
    );
    expect(output).toContain(
      '[a 100-word summary](<overview.md#:~:text=Risks>)',
    );
    expect(output).toContain('[sheet link](<../budget--1SheetCc/a.csv>)');
  });

  it('is stable when run on its own output', async () => {
    const { output } = await run();
    expect(transformDocMarkdown(output, [])).toBe(output);
  });
});

describe('real export artifacts: empty-destination edge cases', () => {
  // Both inputs are shapes seen in real exports that the empty-destination
  // rule in rewriteLinks once mistook for a tab linking to itself.
  it('leaves an empty image inside a link label alone', () => {
    const line = '| [Example Speaker ![]()](https://example.com/speakers/X/) |';
    expect(rewriteLinks(line, overviewPath, new Map())).toBe(line);
  });

  it('still links a self-link label that holds escaped brackets', () => {
    expect(rewriteLinks('[Plan \\[draft\\]]()', overviewPath, new Map())).toBe(
      '[Plan \\[draft\\]](<overview.md>)',
    );
  });

  it('leaves an escaped bracket pair before () alone', () => {
    const line = "    * var x=y\\[a(0x3c4,'Q')\\]\\[b(0x318,'R')\\]()  ";
    expect(rewriteLinks(line, overviewPath, new Map())).toBe(line);
  });
});
