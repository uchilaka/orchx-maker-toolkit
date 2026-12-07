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
];

for (const [name, text, want] of CASES) {
  test(`parses: ${name}`, () => assert.deepStrictEqual(parseConfig(text), want));
}
