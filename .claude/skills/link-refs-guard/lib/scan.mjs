// Finds PR numbers (#32) and ticket ids (LAR-465) that aren't links yet.
//
// Anything already inside a link, a URL or code is masked out first, so the patterns
// only ever see prose. Masking replaces a region with spaces of the same length rather
// than deleting it, so text on either side can't join into a false match.
//
// Precision over recall: a guard that blocks a correct post gets switched off. So only
// the configured ticket prefixes count (a generic [A-Z]+-\d+ would flag UTF-8 and
// SHA-256), and anything glued to a word, slash or hyphen is left alone (branch names
// like LAR-601/slug, file names like LAR-601_PR-61.md, owner/repo#12).

// TODO(LAR-716): the link and anchor masks are quadratic on 100k+ chars of unclosed
// "[x](" or "<a". Cap the length scanned and set a timeout on each hook.
const MASKS = [
  // Fenced code: a run of 3+ backticks or tildes, to a closing run of the same character
  // at least as long, or to the end when unclosed. Taking the whole run is what lets a
  // ```` fence wrap a ``` example without the inner fence closing it. Either fence may
  // be indented, as it is inside a list item.
  /^[ \t]*((`|~)\2{2,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1\2*[ \t]*$|(?![\s\S]))/gm,
  // Inline code, with any run of backticks as the delimiter. A span closes on a run of
  // exactly the same length (CommonMark), and the lookarounds pin each run to its full
  // length: without them the engine retries every shorter run at every start, which is
  // cubic in a long run of backticks. A span never crosses a blank line, so one stray
  // backtick can't hide the paragraphs after it.
  /(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\1(?!`)/g,
  // Markdown links, image links included: [text](url). The text may hold one level of
  // brackets of its own, as in [see [x] here](url).
  /!?\[(?:[^\[\]\n]|\[[^\[\]\n]*\])*\]\([^)\n]*\)/g,
  // Reference-style links, [text][label] and [text][], and the definitions they point
  // to, [label]: url. A lone [text] is not masked: with no definition it isn't a link.
  /\[[^\[\]\n]*\]\[[^\[\]\n]*\]/g,
  /^[ \t]*\[[^\[\]\n]+\]:[ \t]*\S+/gm,
  // HTML anchors, text and all.
  /<a\b[\s\S]*?<\/a>/gi,
  // Autolinks and bare URLs.
  /<https?:\/\/[^>\s]*>/g,
  /\bhttps?:\/\/\S+/g,
];

function mask(text) {
  let out = text;
  for (const re of MASKS) out = out.replace(re, (m) => m.replace(/[^\n]/g, ' '));
  return out;
}

// Not after a word character, & (an HTML entity), / (owner/repo#12) or another # (##12
// isn't a reference), and not followed by a word character or hyphen, so #123abc and
// #12-foo aren't PR numbers.
// An ordinal in prose ("go with option #2") matches too. That's a known false positive,
// kept on purpose: no pattern tells it from "see fix #2", and exempting words like
// "option" would let real references through. SKILL.md says how to write around it.
const PR = /(?<![\w&/#])#(\d+)(?![\w-])/g;

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// config: { repo: 'owner/name' | null, trackers: { PREFIX: 'url template with {id}' | '' } }
// Returns [{ ref, kind: 'github' | 'ticket', url | null }] in order of first appearance,
// one entry per distinct ref.
export function findBareRefs(text, config = {}) {
  if (!text) return [];
  const prose = mask(String(text));
  const hits = [];

  for (const m of prose.matchAll(PR)) {
    const url = config.repo ? `https://github.com/${config.repo}/pull/${m[1]}` : null;
    hits.push({ at: m.index, ref: m[0], kind: 'github', url });
  }

  const trackers = config.trackers || {};
  const prefixes = Object.keys(trackers);
  if (prefixes.length) {
    const ticket = new RegExp(
      `(?<![\\w/-])(${prefixes.map(escapeRegExp).join('|')})-(\\d+)(?![\\w/-])`,
      'g',
    );
    for (const m of prose.matchAll(ticket)) {
      const template = trackers[m[1]];
      const url = template ? template.replaceAll('{id}', m[0]) : null;
      hits.push({ at: m.index, ref: m[0], kind: 'ticket', url });
    }
  }

  const seen = new Set();
  return hits
    .sort((a, b) => a.at - b.at)
    .filter((h) => !seen.has(h.ref) && seen.add(h.ref))
    .map(({ ref, kind, url }) => ({ ref, kind, url }));
}
