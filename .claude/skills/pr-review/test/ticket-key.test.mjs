import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ticketKey, knownPrefixesFrom } from '../scripts/ticket-key.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), '../scripts/ticket-key.mjs');

test('an uppercase key leading a branch segment is trusted without a known prefix', () => {
  assert.equal(ticketKey({ branch: 'LAR-686/triage-own-wip' }), 'LAR-686');
  assert.equal(ticketKey({ branch: 'feature/COM-1053-donors' }), 'COM-1053');
});

test("Linear's lowercase branch name gives the key, uppercased, when its prefix is known", () => {
  assert.equal(
    ticketKey({ branch: 'uche/lar-686-triage-findings', knownPrefixes: ['LAR'] }),
    'LAR-686',
  );
});

test('a lowercase look-alike in the branch is not a key when its prefix is unknown', () => {
  assert.equal(ticketKey({ branch: 'feat/utf-8-support', knownPrefixes: ['LAR'] }), null);
});

test('a bare look-alike in the body is skipped for a later key with a known prefix', () => {
  const body = 'Decodes UTF-8 and ISO-8601 dates. Part of LAR-522.';
  assert.equal(ticketKey({ branch: 'main', body, knownPrefixes: ['LAR'] }), 'LAR-522');
});

test('a bare body key with an unknown prefix gives no key', () => {
  assert.equal(ticketKey({ branch: 'main', body: 'Handles UTF-8 input.', knownPrefixes: [] }), null);
});

test('a key inside a Linear or Jira link is trusted without a known prefix', () => {
  assert.equal(
    ticketKey({ branch: 'main', body: 'See https://linear.app/acme/issue/ENG-42/fix-it' }),
    'ENG-42',
  );
  assert.equal(
    ticketKey({ branch: 'main', body: 'See https://acme.atlassian.net/browse/OPS-7' }),
    'OPS-7',
  );
});

test('the branch wins over the body', () => {
  const body = 'Follows https://linear.app/acme/issue/LAR-500/older';
  assert.equal(ticketKey({ branch: 'LAR-686/x', body }), 'LAR-686');
});

test('known prefixes come from ticketed review filenames only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ticket-key-'));
  for (const f of ['LAR-522_PR-48_a.md', 'COM-1_branch-review_b.md', 'PR-50_c.md', 'notes.txt']) {
    writeFileSync(join(dir, f), '');
  }
  assert.deepEqual(knownPrefixesFrom(dir).sort(), ['COM', 'LAR']);
  assert.deepEqual(knownPrefixesFrom(join(dir, 'missing')), []);
});

test('the CLI waits for a body that arrives late on a pipe, as gh writes it', () => {
  // A shell pipe from a slow writer leaves stdin empty and non-blocking at first;
  // a synchronous read then throws EAGAIN instead of waiting.
  const out = execFileSync(
    'sh',
    ['-c', `(sleep 0.3; echo 'https://linear.app/acme/issue/ENG-42/x') | node "${script}" --branch main`],
    { encoding: 'utf8' },
  );
  assert.equal(out, 'ENG-42\n');
});

test('the CLI reads the body on stdin and prints the key, or nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ticket-key-'));
  writeFileSync(join(dir, 'LAR-1_PR-1_a.md'), '');
  const run = (args, input) => execFileSync('node', [script, ...args], { input, encoding: 'utf8' });
  assert.equal(run(['--branch', 'main', '--reviews-dir', dir], 'UTF-8, then LAR-9'), 'LAR-9\n');
  assert.equal(run(['--branch', 'main', '--reviews-dir', dir], 'UTF-8 only'), '');
});
