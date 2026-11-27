import { posix } from 'node:path';

import type { CorpusDocTab, CorpusEntry, CorpusMap } from './types.js';

const fragmentUnsafe: Readonly<Record<string, string>> = {
  '#': '%23',
  '%': '%25',
  '&': '%26',
  '(': '%28',
  ')': '%29',
  ',': '%2C',
  '<': '%3C',
  '>': '%3E',
};

/**
 * Encode the characters that carry meaning inside a #:~:text= fragment
 * directive or would end an angle-bracketed markdown destination. Spaces
 * stay literal because rewritten links are always angle-bracketed.
 *
 * A '-' is only directive syntax at the start or end of a term (the
 * 'prefix-,' and ',-suffix' forms), so only leading and trailing hyphens
 * are encoded. Inner hyphens such as in 'Follow-up' stay readable.
 */
export function encodeTextFragment(text: string): string {
  return text
    .replace(/[#%&(),<>]/g, char => fragmentUnsafe[char] as string)
    .replace(/^-|-$/g, '%2D');
}

const driveUrl =
  /https?:\/\/docs\.google\.com\/(document|spreadsheets|presentation)\/d\/([A-Za-z0-9_-]{20,})[^\s)\]"'>]*/;

function findDocTarget(
  entry: CorpusEntry,
  url: string,
): { readonly tab: CorpusDocTab; readonly fragment: string } | undefined {
  const first = entry.tabs[0];
  if (first == null) {
    return undefined;
  }
  const tabId = /[?&]tab=(t\.[\w-]+)/.exec(url)?.[1];
  const headingId = /#heading=([\w.-]+)/.exec(url)?.[1];

  const explicit =
    tabId == null ? undefined : entry.tabs.find(tab => tab.tabId === tabId);
  if (tabId != null && explicit == null) {
    // The link names a tab we do not know about; fall back to the file.
    return { fragment: '', tab: first };
  }

  if (headingId != null) {
    const candidates = explicit == null ? entry.tabs : [explicit];
    for (const tab of candidates) {
      const heading = tab.headings[headingId];
      if (heading != null) {
        return { fragment: `#:~:text=${encodeTextFragment(heading)}`, tab };
      }
    }
  }
  return { fragment: '', tab: explicit ?? first };
}

function findSheetTarget(
  entry: CorpusEntry,
  url: string,
): CorpusDocTab | undefined {
  const gid = /[?&#]gid=(\d+)/.exec(url)?.[1];
  const byGid =
    gid == null ? undefined : entry.tabs.find(tab => tab.tabId === gid);
  return byGid ?? entry.tabs[0];
}

/**
 * Resolve one docs.google.com URL to a local destination relative to
 * fromPath, or undefined when the file is not in the sync set.
 */
function resolveUrl(
  url: string,
  fromPath: string,
  corpus: CorpusMap,
): string | undefined {
  const match = driveUrl.exec(url);
  if (match == null || match[1] === 'presentation') {
    return undefined;
  }
  const entry = corpus.get(match[2] as string);
  if (entry == null) {
    return undefined;
  }

  let path: string;
  let fragment = '';
  if (entry.kind === 'document') {
    const target = findDocTarget(entry, url);
    if (target == null) {
      return undefined;
    }
    path = target.tab.path;
    fragment = target.fragment;
  } else {
    const target = findSheetTarget(entry, url);
    if (target == null) {
      return undefined;
    }
    path = target.path;
  }
  return `${posix.relative(posix.dirname(fromPath), path)}${fragment}`;
}

/**
 * Rewrite docs.google.com links to repository-relative links. Markdown
 * destinations become angle-bracketed so spaces in folder names and text
 * fragments survive; bare URLs in prose are replaced with the plain
 * relative path. Links to files outside the sync set are left untouched.
 * When selfId names the document being rewritten, same-document links
 * (exported as relative ?tab= and #heading= destinations) resolve too.
 * Links with an empty destination, which the export writes for a tab's
 * link to itself, point at the file being written (fromPath). That needs
 * no corpus lookup, so it applies with or without selfId.
 */
export function rewriteLinks(
  text: string,
  fromPath: string,
  corpus: CorpusMap,
  selfId?: string,
): string {
  const inDestination = new RegExp(
    `\\]\\((${driveUrl.source})\\)`,
    `${driveUrl.flags}g`,
  );
  let output = text.replace(inDestination, (whole, url: string) => {
    const resolved = resolveUrl(url, fromPath, corpus);
    return resolved == null ? whole : `](<${resolved}>)`;
  });

  const anywhere = new RegExp(driveUrl.source, `${driveUrl.flags}g`);
  output = output.replace(anywhere, (url, _kind, _id, offset: number) => {
    // Destinations were handled above; skip URLs still inside one, which
    // can only be links that did not resolve.
    const before = output.slice(Math.max(0, offset - 2), offset);
    if (before === '](') {
      return url;
    }
    return resolveUrl(url, fromPath, corpus) ?? url;
  });

  const self = selfId == null ? undefined : corpus.get(selfId);
  if (self != null) {
    output = output.replace(
      /\]\(((?:\?tab=|#heading=)[^)\s]+)\)/g,
      (whole, destination: string) => {
        const target = findDocTarget(self, destination);
        if (target == null) {
          return whole;
        }
        const relative = posix.relative(
          posix.dirname(fromPath),
          target.tab.path,
        );
        return `](<${relative}${target.fragment}>)`;
      },
    );
  }

  // The lookbehind skips images and escaped brackets, whose empty
  // destination is not a tab link. The label may hold escaped brackets but
  // no bare [, so the inner ![]() of a link label is not swallowed into an
  // outer label. A replacer function keeps $ in the file name from acting
  // as a pattern.
  const containingFile = posix.basename(fromPath);
  return output.replace(
    /(?<![!\\])(\[(?:\\.|[^[\]\\\n])*\])\(\)/g,
    (_whole, label: string) => `${label}(<${containingFile}>)`,
  );
}
