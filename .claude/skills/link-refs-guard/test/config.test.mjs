// The config parser. It fails open, so a line it can't read is a setting silently
// lost: these tests pin what it accepts. Run from the repo root:
//   node --test '.claude/skills/link-refs-guard/test/*.test.mjs'
import { test } from 'node:test';
import assert from 'node:assert';
import { parseConfig } from '../lib/config.mjs';

// The link every team in the `acme` Linear workspace gets.
const ACME_URL = 'https://linear.app/acme/issue/{id}';
const EXPLICIT = 'https://example.test/{id}';
const ACME_LAR = 'linear:\n  workspace: acme\n  teams: [LAR]\n';

// TODO(LAR-733): add rows for CRLF and comments inside a linear: block.
const CASES = [
  [
    'CRLF line endings',
    'trackers:\r\n  LAR: https://x/{id}\r\nstop_max_blocks: 5\r\n',
    { trackers: { LAR: 'https://x/{id}' }, stop_max_blocks: 5 },
  ],
  ['stop_max_blocks with no value keeps the default', 'stop_max_blocks:\n', { trackers: {}, stop_max_blocks: 2 }],
  ['stop_max_blocks as a quoted number', 'stop_max_blocks: "3"\n', { trackers: {}, stop_max_blocks: 3 }],
  ['stop_max_blocks: 0 means warn only', 'stop_max_blocks: 0\n', { trackers: {}, stop_max_blocks: 0 }],
  ['a stop_max_blocks that is not a number', 'stop_max_blocks: abc\n', { trackers: {}, stop_max_blocks: 2 }],
  ['a fractional stop_max_blocks', 'stop_max_blocks: 1.5\n', { trackers: {}, stop_max_blocks: 2 }],
  ['a negative stop_max_blocks', 'stop_max_blocks: -1\n', { trackers: {}, stop_max_blocks: 2 }],
  ['a quoted tracker URL', 'trackers:\n  LAR: "https://x/{id}"\n', { trackers: { LAR: 'https://x/{id}' }, stop_max_blocks: 2 }],
  ['a prefix with no URL', 'trackers:\n  LWS:\n', { trackers: { LWS: '' }, stop_max_blocks: 2 }],
  ['an inline comment', 'trackers:\n  LAR: https://x/{id} # linear\n', { trackers: { LAR: 'https://x/{id}' }, stop_max_blocks: 2 }],
  [
    'a top-level key after the trackers map',
    'trackers:\n  LAR: https://x/{id}\nstop_max_blocks: 5\n',
    { trackers: { LAR: 'https://x/{id}' }, stop_max_blocks: 5 },
  ],
  ['an indented line outside the trackers map', 'stop_max_blocks: 1\n  LAR: https://x/{id}\n', { trackers: {}, stop_max_blocks: 1 }],
  ['an empty file', '', { trackers: {}, stop_max_blocks: 2 }],
  ['a file that is not YAML', '\x00{{ not yaml\n- [x\n', { trackers: {}, stop_max_blocks: 2 }],
  [
    'a trackers-only config, as written before linear: existed',
    `trackers:\n  LAR: ${ACME_URL}\n  LWS:\nstop_max_blocks: 1\n`,
    { trackers: { LAR: ACME_URL, LWS: '' }, stop_max_blocks: 1 },
  ],

  // linear: names a workspace and its team keys once; each team becomes a tracker.
  [
    'linear: with an inline team list',
    'linear:\n  workspace: acme\n  teams: [LAR, OPS]\n',
    { trackers: { LAR: ACME_URL, OPS: ACME_URL }, stop_max_blocks: 2 },
  ],
  [
    'linear: with a block team list',
    'linear:\n  workspace: acme\n  teams:\n    - LAR\n    - "OPS"\n',
    { trackers: { LAR: ACME_URL, OPS: ACME_URL }, stop_max_blocks: 2 },
  ],
  [
    'linear: beside trackers: for other trackers',
    `${ACME_LAR}trackers:\n  LWS:\n`,
    { trackers: { LAR: ACME_URL, LWS: '' }, stop_max_blocks: 2 },
  ],
  [
    'trackers: wins over a team of the same name when it comes after linear:',
    `${ACME_LAR}trackers:\n  LAR: ${EXPLICIT}\n`,
    { trackers: { LAR: EXPLICIT }, stop_max_blocks: 2 },
  ],
  [
    'trackers: wins over a team of the same name when it comes before linear:',
    `trackers:\n  LAR: ${EXPLICIT}\n${ACME_LAR}`,
    { trackers: { LAR: EXPLICIT }, stop_max_blocks: 2 },
  ],
  [
    'a single team written without brackets',
    'linear:\n  workspace: acme\n  teams: LAR\n',
    { trackers: { LAR: ACME_URL }, stop_max_blocks: 2 },
  ],
  [
    // Read as one key, `LAR, OPS`, which isn't a prefix, so nothing is flagged. Pinned so a
    // change here is a choice: splitting it would start flagging both teams.
    'a comma list written without brackets is one key, and dropped',
    'linear:\n  workspace: acme\n  teams: LAR, OPS\n',
    { trackers: {}, stop_max_blocks: 2 },
  ],
  ['an empty team list', 'linear:\n  workspace: acme\n  teams: []\n', { trackers: {}, stop_max_blocks: 2 }],
  ['teams with no workspace are checked, with no link', 'linear:\n  teams: [LAR]\n', { trackers: { LAR: '' }, stop_max_blocks: 2 }],
  ['a workspace with no teams adds no prefix', 'linear:\n  workspace: acme\n', { trackers: {}, stop_max_blocks: 2 }],
  [
    // A key the scanner turns into a pattern must be a plain prefix, or a typo like
    // `LA R` or `.*` could widen what gets flagged.
    'a team key that is not a ticket prefix is ignored',
    'linear:\n  workspace: acme\n  teams: [LAR, "la r", ".*", lar]\n',
    { trackers: { LAR: ACME_URL }, stop_max_blocks: 2 },
  ],
  [
    'a team key with digits after its first letter',
    'linear:\n  workspace: acme\n  teams: [A11Y, OPS2, 2FA]\n',
    { trackers: { A11Y: ACME_URL, OPS2: ACME_URL }, stop_max_blocks: 2 },
  ],
  [
    'a workspace written with capitals',
    'linear:\n  workspace: Acme\n  teams: [LAR]\n',
    { trackers: { LAR: ACME_URL }, stop_max_blocks: 2 },
  ],
  ['a workspace that starts with a dash', 'linear:\n  workspace: -acme\n  teams: [LAR]\n', { trackers: { LAR: '' }, stop_max_blocks: 2 }],
  [
    'a workspace slug with URL characters is not spliced into the link',
    'linear:\n  workspace: acme/evil?x=\n  teams: [LAR]\n',
    { trackers: { LAR: '' }, stop_max_blocks: 2 },
  ],
  [
    'a top-level key after the linear map',
    `${ACME_LAR}stop_max_blocks: 5\n`,
    { trackers: { LAR: ACME_URL }, stop_max_blocks: 5 },
  ],
  [
    'quoted team keys and a quoted workspace',
    `linear:\n  workspace: "acme"\n  teams: ["LAR", 'OPS']\n`,
    { trackers: { LAR: ACME_URL, OPS: ACME_URL }, stop_max_blocks: 2 },
  ],

  // Section tracking: a stray `- item` or indented key must not become a team.
  [
    'a list item after the teams list has closed',
    'linear:\n  workspace: acme\n  teams:\n    - LAR\nstop_max_blocks: 1\n  - OPS\n',
    { trackers: { LAR: ACME_URL }, stop_max_blocks: 1 },
  ],
  ['a list item after an inline team list', `${ACME_LAR}    - OPS\n`, { trackers: { LAR: ACME_URL }, stop_max_blocks: 2 }],
  [
    'a list item under another linear: key',
    'linear:\n  workspace: acme\n  other:\n    - OPS\n  teams: [LAR]\n',
    { trackers: { LAR: ACME_URL }, stop_max_blocks: 2 },
  ],
  [
    'a list item at column 0 after the teams list',
    'linear:\n  workspace: acme\n  teams:\n    - LAR\n- OPS\n',
    { trackers: { LAR: ACME_URL }, stop_max_blocks: 2 },
  ],
  ['a list item under trackers:', 'trackers:\n  LWS:\n  - OPS\n', { trackers: { LWS: '' }, stop_max_blocks: 2 }],
  [
    'an indented teams: line after the linear map has closed',
    'linear:\n  workspace: acme\nstop_max_blocks: 1\n  teams: [LAR]\n',
    { trackers: {}, stop_max_blocks: 1 },
  ],
  [
    'an indented prefix after the trackers map has closed',
    'trackers:\n  LWS:\nstop_max_blocks: 1\n  OPS: https://x/{id}\n',
    { trackers: { LWS: '' }, stop_max_blocks: 1 },
  ],
];

for (const [name, text, want] of CASES) {
  test(`parses: ${name}`, () => assert.deepStrictEqual(parseConfig(text), want));
}
