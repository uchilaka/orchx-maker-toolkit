import { test } from 'node:test';
import assert from 'node:assert';
import { renderPage } from '../lib/page.mjs';

const img = { src: 'data:image/webp;base64,AA', width: 640, height: 60 };
const page = (over = {}, top = {}) => renderPage({ title: 'T', ...top, comparisons: [{ title: 'Header', alt: 'site header', labels: ['Before', 'After'], beforeImage: img, afterImage: img, ...over }] });

test('page: every piece of text from the manifest is escaped', () => {
  const x = '"><script>alert(1)</script>';
  const html = page({ title: x, note: x, alt: x, labels: [x, x], section: x }, { title: x, intro: x, source: x });
  assert.ok(!html.includes('<script>alert(1)'));
  assert.ok(html.includes('&lt;script&gt;alert(1)'));
});

test('page: a "$&" in the text survives the template', () => {
  assert.ok(page({ note: "costs $& and $'" }).includes('costs $&amp; and $&#39;'));
});

test('page: it loads nothing from the network', () => {
  assert.doesNotMatch(page(), /(?:src|href)="(?!data:)/);
  assert.doesNotMatch(page(), /url\(|@import/);
});

test('page: a one-sided screen is a plain labelled image with no controls', () => {
  const html = page({ beforeImage: undefined, labels: ['Before', 'New'] }).split('<main>')[1].split('</main>')[0];
  assert.match(html, /<figcaption>New<\/figcaption>/);
  assert.doesNotMatch(html, /type="range"|class="grip"/);
});

test('page: a section heading is printed once for neighbours that share it', () => {
  const c = { title: 'A', alt: 'a', labels: ['Before', 'After'], beforeImage: img, afterImage: img, section: 'Forms' };
  const html = renderPage({ title: 'T', comparisons: [c, { ...c, title: 'B' }] });
  assert.equal(html.match(/<h2>Forms<\/h2>/g).length, 1);
});
