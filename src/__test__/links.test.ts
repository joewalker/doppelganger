import { describe, expect, it } from 'vitest';

import { encodeTextFragment, rewriteLinks } from '../links.js';
import type { CorpusEntry } from '../types.js';

const docId = '1DocAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const otherDocId = '1OtherBbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const sheetId = '1SheetCccccccccccccccccccccccccccccccccccccc';
const unsyncedId = '1UnsyncedDddddddddddddddddddddddddddddddddddd';

const corpus: ReadonlyMap<string, CorpusEntry> = new Map([
  [
    docId,
    {
      kind: 'document',
      tabs: [
        {
          headings: { 'h.abc': 'Impact Score', 'h.def': 'Top, Bugs & More' },
          path: 'Team Notes/roadmap--1DocAaaa/overview.md',
          tabId: 't.0',
        },
        {
          headings: { 'h.xyz': 'Details Heading' },
          path: 'Team Notes/roadmap--1DocAaaa/details.md',
          tabId: 't.1',
        },
      ],
    },
  ],
  [
    otherDocId,
    {
      kind: 'document',
      tabs: [
        {
          headings: {},
          path: 'single--1OtherBb.md',
          tabId: 't.0',
        },
      ],
    },
  ],
  [
    sheetId,
    {
      kind: 'spreadsheet',
      tabs: [
        { headings: {}, path: 'budget--1SheetCc/summary.csv', tabId: '0' },
        { headings: {}, path: 'budget--1SheetCc/detail.csv', tabId: '812' },
      ],
    },
  ],
]);

const from = 'Team Notes/roadmap--1DocAaaa/overview.md';

function rewrite(url: string): string {
  return rewriteLinks(`[link](${url})`, from, corpus);
}

describe('rewriteLinks', () => {
  it('rewrites plain document links to the first tab', () => {
    expect(
      rewrite(`https://docs.google.com/document/d/${otherDocId}/edit`),
    ).toBe('[link](<../../single--1OtherBb.md>)');
  });

  it('rewrites tab links to the specific tab file', () => {
    expect(
      rewrite(`https://docs.google.com/document/d/${docId}/edit?tab=t.1`),
    ).toBe('[link](<details.md>)');
  });

  it('rewrites heading links to text fragments', () => {
    expect(
      rewrite(
        `https://docs.google.com/document/d/${docId}/edit?tab=t.1#heading=h.xyz`,
      ),
    ).toBe('[link](<details.md#:~:text=Details Heading>)');
  });

  it('finds a heading across tabs when no tab is given', () => {
    expect(
      rewrite(`https://docs.google.com/document/d/${docId}/edit#heading=h.xyz`),
    ).toBe('[link](<details.md#:~:text=Details Heading>)');
  });

  it('encodes text-fragment metacharacters in heading text', () => {
    expect(
      rewrite(`https://docs.google.com/document/d/${docId}/edit#heading=h.def`),
    ).toBe('[link](<overview.md#:~:text=Top%2C Bugs %26 More>)');
  });

  it('drops unknown heading ids and unknown tabs to the default file', () => {
    expect(
      rewrite(
        `https://docs.google.com/document/d/${docId}/edit?tab=t.9#heading=h.nope`,
      ),
    ).toBe('[link](<overview.md>)');
  });

  it('drops bookmark fragments to a plain file link', () => {
    expect(
      rewrite(
        `https://docs.google.com/document/d/${otherDocId}/edit#bookmark=id.123`,
      ),
    ).toBe('[link](<../../single--1OtherBb.md>)');
  });

  it('rewrites sheet links, using gid when present', () => {
    expect(
      rewrite(`https://docs.google.com/spreadsheets/d/${sheetId}/edit`),
    ).toBe('[link](<../../budget--1SheetCc/summary.csv>)');
    expect(
      rewrite(
        `https://docs.google.com/spreadsheets/d/${sheetId}/edit?gid=812#gid=812`,
      ),
    ).toBe('[link](<../../budget--1SheetCc/detail.csv>)');
  });

  it('leaves unsynced links as they are', () => {
    const url = `https://docs.google.com/document/d/${unsyncedId}/edit?tab=t.2`;
    expect(rewrite(url)).toBe(`[link](${url})`);
  });

  it('leaves presentation links alone', () => {
    const url = `https://docs.google.com/presentation/d/${unsyncedId}/edit`;
    expect(rewrite(url)).toBe(`[link](${url})`);
  });

  it('rewrites bare urls outside markdown links', () => {
    expect(
      rewriteLinks(
        `See https://docs.google.com/document/d/${otherDocId}/edit for more`,
        from,
        corpus,
      ),
    ).toBe('See ../../single--1OtherBb.md for more');
  });

  it('rewrites every link in a document', () => {
    const text = [
      `[a](https://docs.google.com/document/d/${otherDocId}/edit)`,
      `[b](https://docs.google.com/document/d/${unsyncedId}/edit)`,
      `[c](https://docs.google.com/spreadsheets/d/${sheetId}/edit?gid=0)`,
    ].join('\n');

    expect(rewriteLinks(text, from, corpus)).toBe(
      [
        '[a](<../../single--1OtherBb.md>)',
        `[b](https://docs.google.com/document/d/${unsyncedId}/edit)`,
        '[c](<../../budget--1SheetCc/summary.csv>)',
      ].join('\n'),
    );
  });
});

describe('encodeTextFragment', () => {
  it.each([
    ['plain heading', 'plain heading'],
    ['a, b & c', 'a%2C b %26 c'],
    ['50% (half) <now>', '50%25 %28half%29 %3Cnow%3E'],
    ['hash # dash', 'hash %23 dash'],
    ['Follow-up', 'Follow-up'],
    ['- Notes', '%2D Notes'],
    ['Notes -', 'Notes %2D'],
    ['-', '%2D'],
    ['--x--', '%2D-x-%2D'],
  ])('encodes %j', (input, expected) => {
    expect(encodeTextFragment(input)).toBe(expected);
  });
});

describe('rewriteLinks with tabless corpus entries', () => {
  const emptyCorpus: ReadonlyMap<string, CorpusEntry> = new Map([
    [docId, { kind: 'document', tabs: [] }],
    [sheetId, { kind: 'spreadsheet', tabs: [] }],
  ]);

  it('leaves links to tabless entries unchanged', () => {
    const doc = `[a](https://docs.google.com/document/d/${docId}/edit)`;
    const sheet = `[b](https://docs.google.com/spreadsheets/d/${sheetId}/edit)`;

    expect(rewriteLinks(doc, 'x.md', emptyCorpus)).toBe(doc);
    expect(rewriteLinks(sheet, 'x.md', emptyCorpus)).toBe(sheet);
  });
});

describe('bare unsynced urls', () => {
  it('leaves bare urls to unsynced files unchanged', () => {
    const text = `See https://docs.google.com/document/d/${unsyncedId}/edit now`;

    expect(rewriteLinks(text, 'x.md', corpus)).toBe(text);
  });
});

describe('same-document relative links', () => {
  it('rewrites ?tab= destinations to sibling tab files', () => {
    const text = '[one](?tab=t.1) and [two](?tab=t.1#heading=h.xyz)';

    expect(
      rewriteLinks(
        text,
        'Team Notes/roadmap--1DocAaaa/overview.md',
        corpus,
        docId,
      ),
    ).toBe(
      '[one](<details.md>) and [two](<details.md#:~:text=Details Heading>)',
    );
  });

  it('rewrites bare #heading= destinations within the document', () => {
    const text = '[impact](#heading=h.abc) [details](#heading=h.xyz)';

    expect(
      rewriteLinks(
        text,
        'Team Notes/roadmap--1DocAaaa/overview.md',
        corpus,
        docId,
      ),
    ).toBe(
      '[impact](<overview.md#:~:text=Impact Score>) ' +
        '[details](<details.md#:~:text=Details Heading>)',
    );
  });

  it('leaves same-document links alone without a self id', () => {
    const text = '[one](?tab=t.1)';

    expect(rewriteLinks(text, 'x.md', corpus)).toBe(text);
  });

  it('leaves same-document links alone for unknown self ids', () => {
    const text = '[one](?tab=t.1)';

    expect(rewriteLinks(text, 'x.md', corpus, 'not-in-corpus-000000000')).toBe(
      text,
    );
  });
});

describe('empty self-links from the export', () => {
  const overview = 'Team Notes/roadmap--1DocAaaa/overview.md';

  it('links an empty destination to the containing file', () => {
    expect(rewriteLinks('[**One-pager**]()', overview, corpus, docId)).toBe(
      '[**One-pager**](<overview.md>)',
    );
  });

  it('needs neither a self id nor a corpus entry', () => {
    expect(
      rewriteLinks('[x]()', 'dir/x.md', new Map<string, CorpusEntry>()),
    ).toBe('[x](<x.md>)');
  });

  it('rewrites every empty link, alongside other links', () => {
    const text = '[a]() then [b](?tab=t.1) and [c]()';

    expect(rewriteLinks(text, overview, corpus, docId)).toBe(
      '[a](<overview.md>) then [b](<details.md>) and [c](<overview.md>)',
    );
  });

  it('leaves the file name literal when it holds replacement patterns', () => {
    expect(
      rewriteLinks(
        '[x]()',
        'dir/cost $& $1.md',
        new Map<string, CorpusEntry>(),
      ),
    ).toBe('[x](<cost $& $1.md>)');
  });

  it('leaves empty image destinations alone', () => {
    expect(rewriteLinks('![diagram]()', overview, corpus, docId)).toBe(
      '![diagram]()',
    );
  });

  it('leaves non-empty destinations and bare parentheses alone', () => {
    const text = '[a](https://example.com) and plain () text';

    expect(rewriteLinks(text, overview, corpus, docId)).toBe(text);
  });
});

describe('same-document links against tabless entries', () => {
  it('leaves the link unchanged when the entry has no tabs', () => {
    const tabless: ReadonlyMap<string, CorpusEntry> = new Map([
      [docId, { kind: 'document', tabs: [] }],
    ]);

    expect(rewriteLinks('[x](?tab=t.1)', 'x.md', tabless, docId)).toBe(
      '[x](?tab=t.1)',
    );
  });
});
