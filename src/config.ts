import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

import type {
  CompiledTweak,
  Config,
  RemovePolicy,
  Rule,
  RuleSelect,
} from './types.js';

const configKeys = [
  '$schema',
  'output',
  'state',
  'rules',
  'tweaks',
  'maxSheetRows',
];
const ruleKeys = ['name', 'select', 'remove'];
const selectorKeys = [
  'accessedWithinDays',
  'fullText',
  'folder',
  'drive',
  'ids',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value != null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function parseSelect(name: string, value: unknown): RuleSelect {
  if (!isRecord(value)) {
    throw new Error(`rule ${name}: select must be an object`);
  }
  const keys = Object.keys(value);
  if (keys.length !== 1 || !selectorKeys.includes(keys[0] as string)) {
    throw new Error(
      `rule ${name}: select must have exactly one of: ${selectorKeys.join(', ')}`,
    );
  }

  const accessedWithinDays = value['accessedWithinDays'];
  if (accessedWithinDays !== undefined) {
    if (
      !Number.isInteger(accessedWithinDays) ||
      (accessedWithinDays as number) < 1
    ) {
      throw new Error(
        `rule ${name}: accessedWithinDays must be a positive integer`,
      );
    }
    return { accessedWithinDays: accessedWithinDays as number };
  }

  for (const key of ['fullText', 'folder', 'drive'] as const) {
    const text = value[key];
    if (text !== undefined) {
      if (!isNonEmptyString(text)) {
        throw new Error(`rule ${name}: ${key} must be a non-empty string`);
      }
      if (key === 'fullText') {
        return { fullText: text };
      }
      return key === 'folder' ? { folder: text } : { drive: text };
    }
  }

  const ids = value['ids'];
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every(isNonEmptyString)) {
    throw new Error(
      `rule ${name}: ids must be a non-empty array of non-empty strings`,
    );
  }
  return { ids };
}

function parseRule(value: unknown, index: number, seen: Set<string>): Rule {
  const label = `rule ${index + 1}`;
  if (!isRecord(value) || !isNonEmptyString(value['name'])) {
    throw new Error(`${label}: name must be a non-empty string`);
  }
  const name = value['name'];
  if (seen.has(name)) {
    throw new Error(`${label}: duplicate rule name: ${name}`);
  }
  seen.add(name);

  for (const key of Object.keys(value)) {
    if (!ruleKeys.includes(key)) {
      throw new Error(`rule ${name}: unknown rule key: ${key}`);
    }
  }

  const select = parseSelect(name, value['select']);
  const remove = value['remove'];
  if (remove !== 'auto' && remove !== 'manual') {
    throw new Error(`rule ${name}: remove must be one of: auto, manual`);
  }
  return { name, select, remove: remove as RemovePolicy };
}

function parseTweak(value: unknown, index: number): CompiledTweak {
  const label = `tweak ${index + 1}`;
  if (!isRecord(value) || !isNonEmptyString(value['pattern'])) {
    throw new Error(`${label}: pattern must be a non-empty string`);
  }
  if (typeof value['replacement'] !== 'string') {
    throw new Error(`${label}: replacement must be a string`);
  }
  const flags = value['flags'] ?? 'g';
  if (typeof flags !== 'string') {
    throw new Error(`${label}: flags must be a string`);
  }
  try {
    return {
      regExp: new RegExp(value['pattern'], flags),
      replacement: value['replacement'],
    };
  } catch (error) {
    // The RegExp constructor always throws Error instances.
    const message =
      error instanceof Error
        ? error.message
        : /* istanbul ignore next */ String(error);
    throw new Error(`${label}: invalid pattern: ${message}`);
  }
}

/**
 * Parse and validate configuration text. Relative paths inside the
 * configuration resolve against workingDirectory; the state file defaults to
 * doppelganger-state.json beside the configuration file itself.
 */
export function parseConfig(
  text: string,
  configPath: string,
  workingDirectory: string,
): Config {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('configuration is not valid JSON');
  }
  if (!isRecord(raw)) {
    throw new Error('configuration must be a JSON object');
  }
  for (const key of Object.keys(raw)) {
    if (!configKeys.includes(key)) {
      throw new Error(`unknown configuration key: ${key}`);
    }
  }

  // $schema only points editors at doppelganger.schema.json.
  if (raw['$schema'] !== undefined && !isNonEmptyString(raw['$schema'])) {
    throw new Error('$schema must be a non-empty string');
  }

  if (!isNonEmptyString(raw['output'])) {
    throw new Error('output must be a non-empty string');
  }
  if (!Array.isArray(raw['rules'])) {
    throw new Error('rules must be an array');
  }
  const seen = new Set<string>();
  const rules = raw['rules'].map((rule, index) => parseRule(rule, index, seen));

  const rawTweaks = raw['tweaks'] ?? [];
  if (!Array.isArray(rawTweaks)) {
    throw new Error('tweaks must be an array');
  }
  const tweaks = rawTweaks.map(parseTweak);

  const maxSheetRows = raw['maxSheetRows'] ?? 20000;
  if (!Number.isInteger(maxSheetRows) || (maxSheetRows as number) < 0) {
    throw new Error('maxSheetRows must be a non-negative integer');
  }

  const state = raw['state'];
  if (state !== undefined && !isNonEmptyString(state)) {
    throw new Error('state must be a non-empty string');
  }
  const absoluteConfigPath = resolve(workingDirectory, configPath);
  const statePath =
    state === undefined
      ? join(dirname(absoluteConfigPath), 'doppelganger-state.json')
      : resolve(workingDirectory, state);

  return {
    maxSheetRows: maxSheetRows as number,
    output: resolve(workingDirectory, raw['output']),
    rules,
    statePath,
    tweaks,
  };
}

/**
 * Read and parse a configuration file from disk.
 */
export async function loadConfig(
  configPath: string,
  workingDirectory: string,
): Promise<Config> {
  const absolute = resolve(workingDirectory, configPath);
  let text: string;
  try {
    text = await readFile(absolute, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`configuration file not found: ${absolute}`);
    }
    throw error;
  }
  return parseConfig(text, absolute, workingDirectory);
}
