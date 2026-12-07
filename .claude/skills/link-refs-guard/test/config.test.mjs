// The config parser. It fails open, so a line it can't read is a setting silently
// lost: these tests pin what it accepts, including the `linear:` block that names a
// Linear workspace and its team keys once. Run from the repo root:
//   node --test '.claude/skills/link-refs-guard/test/*.test.mjs'
import { test } from 'node:test';
import assert from 'node:assert';
import { parseConfig } from '../lib/config.mjs';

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
];

for (const [name, text, want] of CASES) {
  test(`parses: ${name}`, () => assert.deepStrictEqual(parseConfig(text), want));
}

const LAR_URL = 'https://linear.app/acme/issue/{id}';

test('linear: with an inline team list derives a tracker per team', () => {
  const config = parseConfig('linear:\n  workspace: acme\n  teams: [LAR, OPS]\n');
  assert.deepStrictEqual(config.trackers, {
    LAR: LAR_URL,
    OPS: 'https://linear.app/acme/issue/{id}',
  });
});

test('linear: with a block team list derives a tracker per team', () => {
  const config = parseConfig('linear:\n  workspace: acme\n  teams:\n    - LAR\n    - "OPS"\n');
  assert.deepStrictEqual(Object.keys(config.trackers), ['LAR', 'OPS']);
});

test('linear: sits beside trackers: for other trackers', () => {
  const config = parseConfig([
    'linear:',
    '  workspace: acme',
    '  teams: [LAR]',
    'trackers:',
    '  LWS:',
  ].join('\n'));
  assert.deepStrictEqual(config.trackers, { LAR: LAR_URL, LWS: '' });
});

test('an explicit trackers: entry wins over the derived one, in either order', () => {
  const explicit = 'https://example.test/{id}';
  for (const text of [
    `linear:\n  workspace: acme\n  teams: [LAR]\ntrackers:\n  LAR: ${explicit}\n`,
    `trackers:\n  LAR: ${explicit}\nlinear:\n  workspace: acme\n  teams: [LAR]\n`,
  ]) {
    assert.strictEqual(parseConfig(text).trackers.LAR, explicit);
  }
});

test('teams with no workspace are still checked, with no link to suggest', () => {
  assert.deepStrictEqual(parseConfig('linear:\n  teams: [LAR]\n').trackers, { LAR: '' });
});

test('a workspace with no teams adds no prefix', () => {
  assert.deepStrictEqual(parseConfig('linear:\n  workspace: acme\n').trackers, {});
});

test('a team key that is not a ticket prefix is ignored', () => {
  // A key the scanner would turn into a pattern must be letters only, or a typo like
  // `LA R` or `.*` could widen what gets flagged.
  const config = parseConfig('linear:\n  workspace: acme\n  teams: [LAR, "la r", ".*", lar]\n');
  assert.deepStrictEqual(Object.keys(config.trackers), ['LAR']);
});

test('a workspace slug with URL characters is not spliced into the link', () => {
  const config = parseConfig('linear:\n  workspace: acme/evil?x=\n  teams: [LAR]\n');
  assert.deepStrictEqual(config.trackers, { LAR: '' });
});

test('keys after the linear: block are read at the top level again', () => {
  const config = parseConfig('linear:\n  workspace: acme\n  teams: [LAR]\nstop_max_blocks: 5\n');
  assert.strictEqual(config.stop_max_blocks, 5);
});

test('the existing trackers-only config still parses the same', () => {
  const config = parseConfig(`trackers:\n  LAR: ${LAR_URL}\n  LWS:\nstop_max_blocks: 1\n`);
  assert.deepStrictEqual(config, { trackers: { LAR: LAR_URL, LWS: '' }, stop_max_blocks: 1 });
});
