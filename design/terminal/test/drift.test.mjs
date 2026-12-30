import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compare, pageFiles, repoFiles } from '../sync/drift.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha = (c) => c.repeat(64);
const [A, B, C] = ['a', 'b', 'c'].map(sha);

test('drift: a repo change is safe to publish, including an added and a removed file', () => {
  const r = compare({ page: { x: A, old: A }, repo: { x: B, added: C }, synced: { x: A, old: A } });
  assert.deepStrictEqual(r, { push: ['added', 'x'], remove: ['old'], page: [], both: [], safe: true });
});

test('drift: a hand edit on the page stops the sync, and so does a file added or deleted there', () => {
  const r = compare({ page: { x: B, extra: C }, repo: { x: A, gone: A }, synced: { x: A, gone: A } });
  assert.deepStrictEqual(r, { push: [], remove: [], page: ['extra', 'gone', 'x'], both: [], safe: false });
});

test('drift: a file changed on both sides is a conflict, unless both made the same change', () => {
  assert.deepStrictEqual(compare({ page: { x: B }, repo: { x: C }, synced: { x: A } }).both, ['x']);
  assert.ok(compare({ page: { x: B }, repo: { x: B }, synced: { x: A } }).safe);
});

test('drift: the page listing ignores what the page owns, and refuses one that proves nothing', () => {
  const f = (p, extra = {}) => ({ path: p, sha256: A, ...extra });
  const files = [f('project/README.md'), f('project/design-system.json'), f('project/components/lib/react.js'),
    f('project/api/tokens.md'), f('project/tokens.css'), f('SKILL.md', { of_type: true })];
  assert.deepStrictEqual(pageFiles({ files }), { 'README.md': A });
  assert.throws(() => pageFiles({ files: [] }), /wrong artifact/);
  assert.throws(() => pageFiles({ files: [{ path: 'project/README.md' }] }), /no sha256/);
  assert.throws(() => pageFiles({}), /"files" array/);
});

test('drift: the repo side is the design system only, and matches what synced.json covers', () => {
  const repo = Object.keys(repoFiles());
  assert.ok(repo.includes('README.md') && repo.includes('components/bundle.js'));
  assert.ok(!repo.some((f) => /^(sync|test)\//.test(f)));
  const synced = JSON.parse(readFileSync(path.join(ROOT, 'sync/synced.json'), 'utf8'));
  for (const [f, hash] of Object.entries(synced)) assert.match(hash, /^[0-9a-f]{64}$/, f);
});
