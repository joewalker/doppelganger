export interface FrontmatterFields {
  readonly title: string;
  readonly tab?: string;
  readonly url: string;
  readonly id: string;
  readonly drivePath: string;
  readonly owners: ReadonlyArray<string>;
}

// Words the YAML 1.1 schema would parse as booleans or null.
const reservedWords = new Set([
  'true',
  'false',
  'null',
  'yes',
  'no',
  'on',
  'off',
  'y',
  'n',
]);

// The allowlist for unquoted scalars: a letter or slash first, then only
// characters inert in both block and flow context. Digit-leading values
// are excluded so numbers, timestamps and ids never change type.
const inertScalar = /^[A-Za-z/][\w ./@+()-]*$/;

const controlEscapes: Readonly<Record<string, string>> = {
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
};

/**
 * Render one YAML scalar: plain only when it is unambiguously a string
 * under the YAML schema, double-quoted with escaped control characters
 * otherwise, so parsed values always round-trip byte for byte.
 */
function yamlValue(value: string): string {
  if (
    inertScalar.test(value) &&
    !value.endsWith(' ') &&
    !reservedWords.has(value.toLowerCase())
  ) {
    return value;
  }
  const escaped = value
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    // Control characters are the point: raw, they break the line-oriented
    // frontmatter, so each one becomes a YAML escape.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, char => {
      return (
        controlEscapes[char] ??
        `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`
      );
    });
  return `"${escaped}"`;
}

const fieldOrder = [
  'title',
  'tab',
  'url',
  'id',
  'drivePath',
  'owners',
] as const;

/**
 * Render stable YAML frontmatter: fixed field order, empty fields omitted,
 * and no timestamps. Drive's modifiedTime is left out too: it is
 * document-wide, so it would rewrite every tab file when one tab changes.
 */
export function renderFrontmatter(fields: FrontmatterFields): string {
  const lines = ['---'];
  for (const key of fieldOrder) {
    const value = fields[key];
    if (value == null || value === '' || value.length === 0) {
      continue;
    }
    if (Array.isArray(value)) {
      lines.push(`${key}: [${value.map(yamlValue).join(', ')}]`);
    } else {
      lines.push(`${key}: ${yamlValue(value as string)}`);
    }
  }
  lines.push('---', '', '');
  return lines.join('\n');
}
