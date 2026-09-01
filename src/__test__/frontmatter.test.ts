import { describe, expect, it } from 'vitest';

import { renderFrontmatter } from '../frontmatter.js';

describe('renderFrontmatter', () => {
  it('renders fields in a fixed order with a blank line after', () => {
    expect(
      renderFrontmatter({
        drivePath: '/Team/Notes',
        id: '1AbC',
        modified: '2026-08-01T12:00:00.000Z',
        owners: ['a@example.com', 'b@example.com'],
        tab: 'Overview',
        title: 'Roadmap',
        url: 'https://docs.google.com/document/d/1AbC',
      }),
    ).toBe(
      [
        '---',
        'title: Roadmap',
        'tab: Overview',
        'url: "https://docs.google.com/document/d/1AbC"',
        'id: "1AbC"',
        'drivePath: /Team/Notes',
        'owners: [a@example.com, b@example.com]',
        'modified: "2026-08-01T12:00:00.000Z"',
        '---',
        '',
        '',
      ].join('\n'),
    );
  });

  it('omits empty fields and quotes special characters', () => {
    expect(
      renderFrontmatter({
        drivePath: '/',
        id: '1AbC',
        modified: '',
        owners: [],
        title: 'Notes: a "test" #1',
        url: '',
      }),
    ).toBe(
      [
        '---',
        'title: "Notes: a \\"test\\" #1"',
        'id: "1AbC"',
        'drivePath: /',
        '---',
        '',
        '',
      ].join('\n'),
    );
  });

  it('quotes YAML-ambiguous scalars so they stay strings', () => {
    expect(
      renderFrontmatter({
        drivePath: '/x',
        id: '12345',
        modified: '2026',
        owners: ['on', 'someone@example.com'],
        tab: 'No',
        title: 'true',
        url: 'https://a',
      }),
    ).toBe(
      [
        '---',
        'title: "true"',
        'tab: "No"',
        'url: "https://a"',
        'id: "12345"',
        'drivePath: /x',
        'owners: ["on", someone@example.com]',
        'modified: "2026"',
        '---',
        '',
        '',
      ].join('\n'),
    );
  });

  it('quotes scalars starting with YAML indicators', () => {
    expect(
      renderFrontmatter({
        drivePath: '/x',
        id: 'ok',
        modified: '',
        owners: [],
        tab: '&anchor',
        title: '- item',
        url: '',
      }),
    ).toBe(
      [
        '---',
        'title: "- item"',
        'tab: "&anchor"',
        'id: ok',
        'drivePath: /x',
        '---',
        '',
        '',
      ].join('\n'),
    );
  });

  it('quotes trailing whitespace and escapes control characters', () => {
    expect(
      renderFrontmatter({
        drivePath: '/x',
        id: 'ok',
        modified: '',
        owners: [],
        tab: 'pad ',
        title: 'a\tb\nc\rd\u0007e',
        url: '',
      }),
    ).toBe(
      [
        '---',
        'title: "a\\tb\\nc\\rd\\x07e"',
        'tab: "pad "',
        'id: ok',
        'drivePath: /x',
        '---',
        '',
        '',
      ].join('\n'),
    );
  });

  it('produces identical bytes for identical input', () => {
    const fields = {
      drivePath: '/x',
      id: 'id',
      modified: 'm',
      owners: ['o'],
      title: 't',
      url: 'u',
    };
    expect(renderFrontmatter(fields)).toBe(renderFrontmatter(fields));
  });
});
