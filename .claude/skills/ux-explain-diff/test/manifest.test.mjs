import { test } from 'node:test';
import assert from 'node:assert';
import { readManifest, UxDiffError } from '../lib/manifest.mjs';

const pair = { title: 'Header', alt: 'site header', before: { url: 'http://localhost:1' }, after: { image: 'a.png' } };
const read = (over) => readManifest({ title: 'T', comparisons: [{ ...pair, ...over }] }, '/base');
const fails = (over, pattern) => assert.throws(() => read(over), (e) => e instanceof UxDiffError && pattern.test(e.message));

test('manifest: paths resolve beside the manifest and defaults fill in', () => {
  const [c] = read({ before: { file: 'old/index.html' } }).comparisons;
  assert.deepEqual(c.before, { file: '/base/old/index.html' });
  assert.deepEqual(c.after, { image: '/base/a.png' });
  assert.deepEqual([c.labels, c.width, c.height], [['Before', 'After'], 1280, 800]);
});

test('manifest: one side alone is a new or a removed screen', () => {
  assert.deepEqual(read({ before: undefined }).comparisons[0].labels, ['Before', 'New']);
  assert.deepEqual(read({ after: undefined }).comparisons[0].labels, ['Removed', 'After']);
});

test('manifest: mistakes are named, with the comparison they are in', () => {
  fails({ before: undefined, after: undefined }, /comparison 1 \(Header\).*before.*after/);
  fails({ alt: '' }, /comparison 1 \(Header\).*alt/);
  fails({ before: { url: 'x', image: 'y' } }, /exactly one of url, file or image/);
  fails({ before: { url: 'javascript:alert(1)' } }, /http/);
  fails({ widht: 3 }, /unknown key: widht/);
  fails({ width: '640' }, /width/);
  fails({ theme: 'blue' }, /light or dark/);
  fails({ labels: ['Light'] }, /two labels/);
  assert.throws(() => readManifest({ title: 'T', comparisons: [] }, '/'), /no comparisons/);
});
