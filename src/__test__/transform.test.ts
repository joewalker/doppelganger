import { describe, expect, it } from 'vitest';

import {
  repairPercentEncoding,
  stripImageData,
  transformDocMarkdown,
  transformHeadings,
} from '../transform.js';

describe('repairPercentEncoding', () => {
  it('collapses multiply-encoded characters to the original', () => {
    expect(
      repairPercentEncoding(
        'https://docs.google.com/spreadsheets/d/X/edit?gid=1%2525252523gid=1',
      ),
    ).toBe('https://docs.google.com/spreadsheets/d/X/edit?gid=1#gid=1');
  });

  it('collapses a single double-encoding', () => {
    expect(repairPercentEncoding('a%2523b')).toBe('a#b');
  });

  it('leaves singly-encoded sequences alone', () => {
    expect(repairPercentEncoding('a%23b%20c')).toBe('a%23b%20c');
  });

  it('leaves bare percent signs alone', () => {
    expect(repairPercentEncoding('100% done, 50%25 too')).toBe(
      '100% done, 50%25 too',
    );
  });
});

describe('stripImageData', () => {
  it('removes base64 reference definitions and replaces usages', () => {
    const input = [
      'Before ![][image1] middle ![chart of usage][image2] after',
      '',
      '[image1]: <data:image/png;base64,AAAA>',
      '[image2]: <data:image/jpeg;base64,BBBB>',
      'Trailing text',
    ].join('\n');

    expect(stripImageData(input)).toBe(
      [
        'Before (image omitted) middle (image: chart of usage) after',
        '',
        'Trailing text',
      ].join('\n'),
    );
  });

  it('leaves normal reference links alone', () => {
    const input = 'See [docs][ref1]\n\n[ref1]: https://example.com\n';
    expect(stripImageData(input)).toBe(input);
  });
});

describe('transformDocMarkdown', () => {
  it('unbolds fully-bold headings', () => {
    const input =
      '## **Reactive WebCompat**\n\n### **Impact score**  \nBody **stays bold**\n';
    const output = transformDocMarkdown(input, []);

    expect(output).toContain('## Reactive WebCompat\n');
    expect(output).toContain('### Impact score\n');
    expect(output).toContain('Body **stays bold**');
  });

  it('leaves partially-bold headings alone', () => {
    const input = '## **Bold** and plain\n';
    expect(transformDocMarkdown(input, [])).toBe(input);
  });

  it('unescapes gdocs backslash artifacts', () => {
    expect(
      transformDocMarkdown('vs Previous \\- 2,647 \\& more\\!\n', []),
    ).toBe('vs Previous - 2,647 & more!\n');
    expect(transformDocMarkdown('file\\_name \\+ 2\\.5\n', [])).toBe(
      'file_name + 2.5\n',
    );
  });

  it('keeps escapes outside the artifact set', () => {
    expect(transformDocMarkdown('stay \\* escaped [here]\n', [])).toBe(
      'stay \\* escaped [here]\n',
    );
  });

  it('applies user tweaks after the built-in fixes, in order', () => {
    const tweaks = [
      { regExp: /Reactive/g, replacement: 'Proactive' },
      { regExp: /^## Proactive.*$/gm, replacement: '## Renamed' },
    ];

    expect(transformDocMarkdown('## **Reactive WebCompat**\n', tweaks)).toBe(
      '## Renamed\n',
    );
  });

  it('runs the full pipeline together', () => {
    const input = [
      '# **Title**',
      '',
      'A link: [sheet](https://docs.google.com/spreadsheets/d/X/edit?gid=1%2525252523gid=1)',
      'Escaped \\- text ![][image9]',
      '',
      '[image9]: <data:image/png;base64,CCCC>',
    ].join('\n');

    expect(transformDocMarkdown(input, [])).toBe(
      [
        '# Title',
        '',
        'A link: [sheet](https://docs.google.com/spreadsheets/d/X/edit?gid=1#gid=1)',
        'Escaped - text (image omitted)',
      ].join('\n'),
    );
  });
});

describe('stripImageData edge cases', () => {
  it('keeps image references that are not data definitions', () => {
    const input = [
      '![][image1] and ![][image2]',
      '',
      '[image1]: <data:image/png;base64,AAAA>',
      '[image2]: https://example.com/x.png',
    ].join('\n');

    expect(stripImageData(input)).toBe(
      [
        '(image omitted) and ![][image2]',
        '',
        '[image2]: https://example.com/x.png',
      ].join('\n'),
    );
  });
});

describe('real-corpus artifacts', () => {
  it('unbolds link-only headings', () => {
    const input =
      '#### [**1. One-pager**](?tab=t.5sy39ixbfczp) \n' +
      '#### [**2. Brief**](?tab=t.os3#heading=h.kmv)\n';

    expect(transformDocMarkdown(input, [])).toBe(
      '#### [1. One-pager](?tab=t.5sy39ixbfczp)\n' +
        '#### [2. Brief](?tab=t.os3#heading=h.kmv)\n',
    );
  });

  it('unescapes brackets and tildes', () => {
    expect(transformDocMarkdown('Select \\[PM lead\\] \\~soon\n', [])).toBe(
      'Select [PM lead] ~soon\n',
    );
  });

  it('keeps hash and blockquote escapes', () => {
    expect(
      transformDocMarkdown('\\# not a heading \\> not a quote\n', []),
    ).toBe('\\# not a heading \\> not a quote\n');
  });
});

describe('transformHeadings', () => {
  it('applies user tweaks to heading text', () => {
    const markdown = '# Secret Plan\n\nBody\n\n## Roadmap\n';
    const headings = { 'h.a': 'Secret Plan', 'h.b': 'Roadmap' };
    const tweaks = [{ regExp: /Secret/g, replacement: 'Public' }];

    expect(transformHeadings(markdown, headings, tweaks)).toEqual({
      'h.a': 'Public Plan',
      'h.b': 'Roadmap',
    });
  });

  it('matches anchored tweaks with the heading marker in context', () => {
    const markdown = '# Secret Plan\n\nSecret Plan appears in prose too\n';
    const tweaks = [{ regExp: /^# Secret/gm, replacement: '# Public' }];

    expect(
      transformHeadings(markdown, { 'h.a': 'Secret Plan' }, tweaks),
    ).toEqual({ 'h.a': 'Public Plan' });
  });

  it('matches headings through export bold artifacts', () => {
    const markdown = '## **Secret Plan**\n';
    const tweaks = [{ regExp: /^## Secret/gm, replacement: '## Public' }];

    expect(
      transformHeadings(markdown, { 'h.a': 'Secret Plan' }, tweaks),
    ).toEqual({ 'h.a': 'Public Plan' });
  });

  it('drops headings whose lines a tweak deletes', () => {
    const markdown = '# Confidential\n\nBody\n';
    const tweaks = [{ regExp: /^# Confidential$/gm, replacement: '' }];

    expect(
      transformHeadings(markdown, { 'h.a': 'Confidential' }, tweaks),
    ).toEqual({});
  });

  it('drops headings a tweak turns into non-headings', () => {
    const markdown = '# Confidential\n';
    const tweaks = [{ regExp: /^# Confidential$/gm, replacement: 'prose' }];

    expect(
      transformHeadings(markdown, { 'h.a': 'Confidential' }, tweaks),
    ).toEqual({});
  });

  it('ignores empty heading lines when indexing the markdown', () => {
    const markdown = '##  \n# Real\n';

    expect(transformHeadings(markdown, { 'h.a': 'Real' }, [])).toEqual({
      'h.a': 'Real',
    });
  });

  it('uses the first occurrence of duplicated heading text', () => {
    const markdown = '# Dup\n\n## Dup\n';
    const tweaks = [{ regExp: /^# Dup$/gm, replacement: '# First' }];

    expect(transformHeadings(markdown, { 'h.a': 'Dup' }, tweaks)).toEqual({
      'h.a': 'First',
    });
  });

  it('falls back to naked text for headings absent from the markdown', () => {
    const markdown = 'no headings here\n';
    const tweaks = [{ regExp: /Secret/g, replacement: 'Public' }];

    expect(
      transformHeadings(markdown, { 'h.a': 'Secret Plan' }, tweaks),
    ).toEqual({ 'h.a': 'Public Plan' });
  });

  it('drops fallback headings that transform to nothing', () => {
    const headings = { 'h.a': 'Confidential', 'h.b': 'Kept' };
    const tweaks = [{ regExp: /Confidential/g, replacement: '' }];

    expect(transformHeadings('', headings, tweaks)).toEqual({ 'h.b': 'Kept' });
  });
});
