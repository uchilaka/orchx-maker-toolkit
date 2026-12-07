// The config parser. It fails open, so a line it can't read is a setting silently
// lost: these tests pin what it accepts. Run from the repo root:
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
