import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ticketKey, knownPrefixesFrom } from '../scripts/ticket-key.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), '../scripts/ticket-key.mjs');

test('an unknown uppercase key is trusted only as the whole first branch segment', () => {
  assert.equal(ticketKey({ branch: 'LAR-686/triage-own-wip' }), 'LAR-686');
  assert.equal(ticketKey({ branch: 'feature/API-2-migration' }), null);
  assert.equal(ticketKey({ branch: 'API-2-migration' }), null);
});

test('a key later in the branch is trusted when its prefix is known', () => {
  assert.equal(ticketKey({ branch: 'feature/COM-1053-donors', knownPrefixes: ['COM'] }), 'COM-1053');
});

test('PR-<n> is never a ticket key, even leading the branch', () => {
  assert.equal(ticketKey({ branch: 'PR-12/foo' }), null);
  assert.equal(ticketKey({ branch: 'main', body: 'Follows PR-12.', knownPrefixes: ['PR'] }), null);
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

const run = (args, input) =>
  execFileSync('node', [script, ...args], { input, encoding: 'utf8' });

test('the CLI reads headRefName and body from gh JSON on stdin', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ticket-key-'));
  writeFileSync(join(dir, 'LAR-1_PR-1_a.md'), '');
  const pr = (headRefName, body) => JSON.stringify({ headRefName, body });
  assert.equal(run(['--reviews-dir', dir], pr('main', 'UTF-8, then LAR-9')), 'LAR-9\n');
  assert.equal(run(['--reviews-dir', dir], pr('main', 'UTF-8 only')), '');
  assert.equal(run([], pr('LAR-686/x', '')), 'LAR-686\n');
});

test('the CLI runs when started through a symlink, as ~/.claude/skills mounts it', () => {
  // ~/.claude/skills/pr-review is a symlink into this repo, so the path node is given
  // differs from the module's resolved path. Both a linked directory and a linked file.
  const tmp = mkdtempSync(join(tmpdir(), 'ticket-key-'));
  symlinkSync(dirname(script), join(tmp, 'linked-dir'));
  symlinkSync(script, join(tmp, 'linked.mjs'));
  const json = JSON.stringify({ headRefName: 'LAR-686/x', body: '' });
  for (const path of [join(tmp, 'linked-dir', 'ticket-key.mjs'), join(tmp, 'linked.mjs')]) {
    assert.equal(execFileSync('node', [path], { input: json, encoding: 'utf8' }), 'LAR-686\n', path);
  }
});

test('a hostile branch name in the JSON is only text', () => {
  // The skills never type the branch name into a command; it travels as JSON.
  const marker = join(mkdtempSync(join(tmpdir(), 'ticket-key-')), 'pwned');
  const json = JSON.stringify({ headRefName: `LAR-9/$(touch ${marker})`, body: '' });
  const out = execFileSync('sh', ['-c', `printf '%s' "$PR_JSON" | node "${script}"`], {
    env: { ...process.env, PR_JSON: json },
    encoding: 'utf8',
  });
  assert.equal(out, 'LAR-9\n');
  assert.equal(existsSync(marker), false);
});

test('the CLI refuses --branch, so no caller can paste a branch name into a command', () => {
  const r = spawnSync('node', [script, '--branch', 'LAR-1/x'], { input: '', encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--branch/);
});

test('--current-branch asks git and never waits on stdin', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'ticket-key-repo-'));
  execFileSync('git', ['init', '-q', '-b', 'LAR-7/x', repo]);
  // stdin is a pipe that is never closed; the CLI must not wait for it.
  const child = spawn('node', [script, '--current-branch'], { cwd: repo, stdio: ['pipe', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => { child.kill(); resolve('timeout'); }, 3000);
    child.on('exit', (c) => { clearTimeout(timer); resolve(c); });
  });
  assert.equal(code, 0);
  assert.equal(out, 'LAR-7\n');
});

test('the CLI waits for JSON that arrives late on a pipe, as gh writes it', () => {
  // A shell pipe from a slow writer leaves stdin empty and non-blocking at first;
  // a synchronous read then throws EAGAIN instead of waiting.
  const json = JSON.stringify({ headRefName: 'main', body: 'https://linear.app/acme/issue/ENG-42/x' });
  const out = execFileSync('sh', ['-c', `(sleep 0.3; printf '%s' "$PR_JSON") | node "${script}"`], {
    env: { ...process.env, PR_JSON: json },
    encoding: 'utf8',
  });
  assert.equal(out, 'ENG-42\n');
});
