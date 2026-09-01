import type { CompiledTweak } from './types.js';

/**
 * Repair the export artifact where a percent-encoded character has been
 * re-encoded one or more extra times: each round replaces the % with %25,
 * so # becomes %2523, then %252523, and so on with a single leading %. A
 * percent followed by a 25 run and a hex pair collapses back to the
 * original character; singly-encoded sequences and bare percent signs are
 * left alone.
 */
export function repairPercentEncoding(text: string): string {
  return text.replace(/%(?:25)+([0-9A-Fa-f]{2})/g, (_match, hex: string) => {
    return String.fromCharCode(Number.parseInt(hex, 16));
  });
}

const imageDefinition = /^\[(image\d+)\]: <data:[^\n]*>\s*$/;

/**
 * Remove the base64 image reference definitions that dominate Google's
 * markdown export (95% of the bytes in testing) and replace each image
 * usage with a short textual placeholder.
 */
export function stripImageData(text: string): string {
  const labels = new Set<string>();
  for (const match of text.matchAll(new RegExp(imageDefinition, 'gm'))) {
    labels.add(match[1] as string);
  }
  if (labels.size === 0) {
    return text;
  }

  const lines = text.split('\n').filter(line => {
    const match = imageDefinition.exec(line);
    return match == null || !labels.has(match[1] as string);
  });
  // The export puts image definitions at the end of the document, so their
  // removal usually strands the blank lines that preceded them.
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  const kept = lines.join('\n');

  return kept.replace(
    /!\[([^\]]*)\]\[(image\d+)\]/g,
    (whole, alt: string, label: string) => {
      if (!labels.has(label)) {
        return whole;
      }
      return alt === '' ? '(image omitted)' : `(image: ${alt})`;
    },
  );
}

const boldHeading = /^(#{1,6}) \*\*(.+?)\*\*[ \t]*$/gm;

// Headings whose whole text is a bold link, another export artifact.
const boldLinkHeading = /^(#{1,6}) \[\*\*(.+?)\*\*\](\([^)]*\))[ \t]*$/gm;

// Unescape the artifact set only: # and > keep their escapes because
// unescaping them at line starts would create headings and blockquotes.
const escapedArtifact = /\\([-&.+!_[\]~])/g;

/**
 * Apply the whole per-tab markdown pipeline: image stripping, percent
 * repair, built-in artifact fixes, then user tweaks in configuration order.
 * Pure: the same input, corpus and tweaks always produce the same bytes.
 */
export function transformDocMarkdown(
  text: string,
  tweaks: ReadonlyArray<CompiledTweak>,
): string {
  let output = stripImageData(text);
  output = repairPercentEncoding(output);
  output = output.replace(boldHeading, '$1 $2');
  output = output.replace(boldLinkHeading, '$1 [$2]$3');
  output = output.replace(escapedArtifact, '$1');
  for (const tweak of tweaks) {
    output = output.replace(tweak.regExp, tweak.replacement);
  }
  return output;
}

const headingMarker = /^#{1,6}[ \t]+/;

/**
 * Rewrite one tab's heading map so the text fragments produced during
 * link rewriting match the transformed bytes of the destination file.
 * Each heading is located in the exported markdown after the built-in
 * fixes (whose text then equals the Docs API text) and the user tweaks
 * run against that actual heading line, so anchored patterns see the
 * same markdown context they see in the content pipeline. A heading not
 * found in the markdown falls back to transforming its naked text, and
 * one whose line stops being a heading is dropped, so links to it fall
 * back to a plain file link.
 */
export function transformHeadings(
  markdown: string,
  headings: Readonly<Record<string, string>>,
  tweaks: ReadonlyArray<CompiledTweak>,
): Record<string, string> {
  const canonical = transformDocMarkdown(markdown, []);
  const lines = new Map<string, string>();
  for (const match of canonical.matchAll(/^#{1,6}[ \t]+.*$/gm)) {
    const line = match[0];
    const text = line.replace(headingMarker, '').trim();
    if (text !== '' && !lines.has(text)) {
      lines.set(text, line);
    }
  }

  const transformed: Record<string, string> = {};
  for (const [headingId, text] of Object.entries(headings)) {
    const line = lines.get(text.trim());
    let output: string;
    if (line == null) {
      output = transformDocMarkdown(text, tweaks).trim();
    } else {
      let tweaked = line;
      for (const tweak of tweaks) {
        tweaked = tweaked.replace(tweak.regExp, tweak.replacement);
      }
      const first = tweaked.split('\n', 1)[0] as string;
      output = headingMarker.test(first)
        ? first.replace(headingMarker, '').trim()
        : '';
    }
    if (output !== '') {
      transformed[headingId] = output;
    }
  }
  return transformed;
}
