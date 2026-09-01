import { describe, expect, it } from 'vitest';

import { renderCsv } from '../csv.js';

describe('renderCsv', () => {
  it('renders plain rows with a trailing newline', () => {
    expect(
      renderCsv([
        ['Name', 'Count'],
        ['widgets', 3],
      ]),
    ).toBe('Name,Count\nwidgets,3\n');
  });

  it('quotes cells containing commas, quotes, and newlines', () => {
    expect(
      renderCsv([
        ['a,b', 'say "hi"', 'line1\nline2', 'cr\rcell'],
        ['plain', true, 42, ''],
      ]),
    ).toBe('"a,b","say ""hi""","line1\nline2","cr\rcell"\nplain,true,42,\n');
  });

  it('renders an empty sheet as empty text', () => {
    expect(renderCsv([])).toBe('');
  });

  it('keeps ragged rows as the API returned them', () => {
    expect(renderCsv([['a', 'b', 'c'], ['d']])).toBe('a,b,c\nd\n');
  });
});
