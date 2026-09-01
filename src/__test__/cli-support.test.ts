import { describe, expect, it } from 'vitest';

import { help } from '../cli/help.js';
import { errorMessage } from '../cli/runtime.js';
import * as index from '../index.js';

describe('errorMessage', () => {
  it('uses the message of Error instances', () => {
    expect(errorMessage(new Error('broke'))).toBe('broke');
  });

  it('stringifies other thrown values', () => {
    expect(errorMessage('plain')).toBe('plain');
    expect(errorMessage(42)).toBe('42');
  });
});

describe('help', () => {
  it('combines the command help texts', () => {
    expect(help).toContain('doppelganger sync [options]');
    expect(help).toContain('doppelganger status [options]');
  });
});

describe('index', () => {
  it('exports the public api', () => {
    expect(typeof index.runSync).toBe('function');
    expect(typeof index.loadConfig).toBe('function');
    expect(typeof index.GoogleClient).toBe('function');
    expect(typeof index.GcloudTokenProvider).toBe('function');
    expect(typeof index.RawCache).toBe('function');
    expect(typeof index.evaluateRules).toBe('function');
    expect(typeof index.rewriteLinks).toBe('function');
    expect(typeof index.transformDocMarkdown).toBe('function');
    expect(index.emptyState.version).toBe(1);
  });
});
