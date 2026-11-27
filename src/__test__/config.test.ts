import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig, parseConfig } from '../config.js';

const fullConfig = {
  output: 'gdrive',
  state: 'sync/state.json',
  rules: [
    { name: 'recent', select: { accessedWithinDays: 30 }, remove: 'auto' },
    { name: 'project', select: { fullText: 'Project X' }, remove: 'manual' },
    { name: 'team', select: { folder: 'folder-id-1' }, remove: 'auto' },
    { name: 'shared', select: { drive: 'drive-id-1' }, remove: 'auto' },
    { name: 'pinned', select: { ids: ['1AbC'] }, remove: 'manual' },
  ],
  tweaks: [{ pattern: '^Confidential.*$', flags: 'gm', replacement: '' }],
  maxSheetRows: 500,
};

describe('parseConfig', () => {
  const configPath = '/repo/.config/doppelganger/doppelganger.json';
  const cwd = '/repo';

  it('parses a full configuration', () => {
    const config = parseConfig(JSON.stringify(fullConfig), configPath, cwd);

    expect(config.output).toBe(resolve('/repo/gdrive'));
    expect(config.statePath).toBe(resolve('/repo/sync/state.json'));
    expect(config.rules).toHaveLength(5);
    expect(config.rules[0]).toEqual({
      name: 'recent',
      select: { accessedWithinDays: 30 },
      remove: 'auto',
    });
    expect(config.tweaks).toHaveLength(1);
    expect(config.tweaks[0]?.regExp.source).toBe('^Confidential.*$');
    expect(config.tweaks[0]?.regExp.flags).toBe('gm');
    expect(config.tweaks[0]?.replacement).toBe('');
    expect(config.maxSheetRows).toBe(500);
  });

  it('ignores a $schema key', () => {
    const config = parseConfig(
      JSON.stringify({ $schema: './doppelganger.schema.json', ...fullConfig }),
      configPath,
      cwd,
    );

    expect(config.rules).toHaveLength(5);
  });

  it.each([1, ''])('rejects a $schema of %j', value => {
    expect(() =>
      parseConfig(
        JSON.stringify({ $schema: value, output: 'g', rules: [] }),
        configPath,
        cwd,
      ),
    ).toThrow('$schema must be a non-empty string');
  });

  it('applies defaults', () => {
    const config = parseConfig(
      JSON.stringify({ output: 'gdrive', rules: fullConfig.rules }),
      configPath,
      cwd,
    );

    expect(config.statePath).toBe(
      resolve('/repo/.config/doppelganger/doppelganger-state.json'),
    );
    expect(config.tweaks).toEqual([]);
    expect(config.maxSheetRows).toBe(20000);
  });

  it.each([
    ['not json at all', 'configuration is not valid JSON'],
    ['[]', 'configuration must be a JSON object'],
    ['{}', 'output must be a non-empty string'],
    [JSON.stringify({ output: 'g' }), 'rules must be an array'],
    [
      JSON.stringify({ output: 'g', rules: [], unknown: 1 }),
      'unknown configuration key: unknown',
    ],
    [
      JSON.stringify({ output: 'g', rules: [{}] }),
      'rule 1: name must be a non-empty string',
    ],
    [
      JSON.stringify({
        output: 'g',
        rules: [
          { name: 'a', select: { ids: ['1'] }, remove: 'auto' },
          { name: 'a', select: { ids: ['2'] }, remove: 'auto' },
        ],
      }),
      'rule 2: duplicate rule name: a',
    ],
    [
      JSON.stringify({ output: 'g', rules: [{ name: 'a', remove: 'auto' }] }),
      'rule a: select must be an object',
    ],
    [
      JSON.stringify({
        output: 'g',
        rules: [{ name: 'a', select: {}, remove: 'auto' }],
      }),
      'rule a: select must have exactly one of',
    ],
    [
      JSON.stringify({
        output: 'g',
        rules: [
          {
            name: 'a',
            select: { fullText: 'x', folder: 'y' },
            remove: 'auto',
          },
        ],
      }),
      'rule a: select must have exactly one of',
    ],
    [
      JSON.stringify({
        output: 'g',
        rules: [
          { name: 'a', select: { accessedWithinDays: 0 }, remove: 'auto' },
        ],
      }),
      'rule a: accessedWithinDays must be a positive integer',
    ],
    [
      JSON.stringify({
        output: 'g',
        rules: [{ name: 'a', select: { fullText: '' }, remove: 'auto' }],
      }),
      'rule a: fullText must be a non-empty string',
    ],
    [
      JSON.stringify({
        output: 'g',
        rules: [{ name: 'a', select: { ids: [] }, remove: 'auto' }],
      }),
      'rule a: ids must be a non-empty array of non-empty strings',
    ],
    [
      JSON.stringify({
        output: 'g',
        rules: [{ name: 'a', select: { ids: ['1'] } }],
      }),
      'rule a: remove must be one of: auto, manual',
    ],
    [
      JSON.stringify({
        output: 'g',
        rules: [{ name: 'a', select: { ids: ['1'] }, remove: 'sometimes' }],
      }),
      'rule a: remove must be one of: auto, manual',
    ],
    [
      JSON.stringify({
        output: 'g',
        rules: [
          { name: 'a', select: { ids: ['1'] }, remove: 'auto', extra: 1 },
        ],
      }),
      'rule a: unknown rule key: extra',
    ],
    [
      JSON.stringify({ output: 'g', rules: [], tweaks: [{ pattern: '(' }] }),
      'tweak 1: replacement must be a string',
    ],
    [
      JSON.stringify({
        output: 'g',
        rules: [],
        tweaks: [{ pattern: '(', replacement: '' }],
      }),
      'tweak 1: invalid pattern',
    ],
    [
      JSON.stringify({ output: 'g', rules: [], maxSheetRows: -1 }),
      'maxSheetRows must be a non-negative integer',
    ],
  ])('rejects %s', (text, message) => {
    expect(() => parseConfig(text, configPath, cwd)).toThrow(message);
  });
});

describe('loadConfig', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(resolve('cache/tmp/config-'));
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  it('loads a configuration file', async () => {
    const path = join(dir, 'doppelganger.json');
    await writeFile(path, JSON.stringify(fullConfig));

    const config = await loadConfig(path, dir);

    expect(config.output).toBe(resolve(dir, 'gdrive'));
    expect(config.statePath).toBe(resolve(dir, 'sync/state.json'));
  });

  it('reports a missing configuration file', async () => {
    const path = join(dir, 'missing.json');

    await expect(loadConfig(path, dir)).rejects.toThrow(
      `configuration file not found: ${path}`,
    );
  });
});

describe('parseConfig extra validation', () => {
  const path = '/repo/config.json';

  it.each([
    [
      JSON.stringify({ output: 'g', rules: [], tweaks: {} }),
      'tweaks must be an array',
    ],
    [
      JSON.stringify({ output: 'g', rules: [], tweaks: [{ replacement: '' }] }),
      'tweak 1: pattern must be a non-empty string',
    ],
    [
      JSON.stringify({
        output: 'g',
        rules: [],
        tweaks: [{ flags: 3, pattern: 'a', replacement: '' }],
      }),
      'tweak 1: flags must be a string',
    ],
    [
      JSON.stringify({ output: 'g', rules: [], state: 5 }),
      'state must be a non-empty string',
    ],
  ])('rejects %s', (text, message) => {
    expect(() => parseConfig(text, path, '/repo')).toThrow(message);
  });
});

describe('loadConfig error passthrough', () => {
  it('rethrows non-ENOENT errors', async () => {
    const dir = await mkdtemp(resolve('cache/tmp/config-err-'));
    try {
      await expect(loadConfig(dir, dir)).rejects.toThrow(/EISDIR|directory/);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});

describe('doppelganger.schema.json', () => {
  interface Schema {
    readonly properties: Record<string, unknown>;
    readonly required: ReadonlyArray<string>;
    readonly definitions: {
      readonly rule: {
        readonly properties: Record<string, unknown>;
        readonly required: ReadonlyArray<string>;
      };
      readonly select: {
        readonly oneOf: ReadonlyArray<{
          readonly properties: Record<string, unknown>;
        }>;
      };
      readonly tweak: {
        readonly properties: Record<string, unknown>;
        readonly required: ReadonlyArray<string>;
      };
    };
  }

  let schema: Schema;

  beforeEach(async () => {
    const path = resolve(import.meta.dirname, '../../doppelganger.schema.json');
    schema = JSON.parse(await readFile(path, 'utf8')) as Schema;
  });

  const sorted = (keys: Iterable<string>) => [...keys].sort();

  it('describes every top level key the parser accepts', () => {
    expect(sorted(Object.keys(schema.properties))).toEqual(
      sorted(['$schema', ...Object.keys(fullConfig)]),
    );
    expect(sorted(schema.required)).toEqual(['output', 'rules']);
  });

  it('describes every rule key the parser accepts', () => {
    const rule = schema.definitions.rule;
    expect(sorted(Object.keys(rule.properties))).toEqual(
      sorted(Object.keys(fullConfig.rules[0] ?? {})),
    );
    expect(sorted(rule.required)).toEqual(['name', 'remove', 'select']);
  });

  it('describes every selector the parser accepts', () => {
    const selectors = schema.definitions.select.oneOf.flatMap(branch =>
      Object.keys(branch.properties),
    );
    expect(sorted(selectors)).toEqual(
      sorted(fullConfig.rules.flatMap(rule => Object.keys(rule.select))),
    );
  });

  it('describes every tweak key the parser accepts', () => {
    const tweak = schema.definitions.tweak;
    expect(sorted(Object.keys(tweak.properties))).toEqual(
      sorted(Object.keys(fullConfig.tweaks[0] ?? {})),
    );
    expect(sorted(tweak.required)).toEqual(['pattern', 'replacement']);
  });
});
