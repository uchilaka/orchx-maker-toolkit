// Drives the real script and the page it writes. Needs Chrome, and downloads playwright-core
// on first run, so it's opt-in: UX_DIFF_BROWSER_TESTS=1 node --test test/browser.test.mjs
import { after, before, test } from 'node:test';
import assert from 'node:assert';
import { execFile, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const skip = process.env.UX_DIFF_BROWSER_TESTS ? false : 'set UX_DIFF_BROWSER_TESTS=1';
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../scripts/ux-diff.mjs');
const dir = mkdtempSync(path.join(tmpdir(), 'ux-diff-'));
const file = (name, text) => { writeFileSync(path.join(dir, name), text); return name; };
const run = (manifest) => spawnSync('node', [SCRIPT, path.join(dir, file('m.json', JSON.stringify(manifest))), '--out', path.join(dir, 'page.html')], { encoding: 'utf8', timeout: 90_000 });
const box = (color, height) => `<!doctype html><body style="margin:0"><div id="b" style="background:${color};height:${height}px"></div>`;
let browser, page, cmp, result;

before(async () => {
  if (skip) return;
  file('red.html', box('red', 50)); file('blue.html', box('blue', 50)); file('tall.html', box('blue', 300));
  const c = (title, a, b, over) => ({ title, alt: title, width: 600, height: 50, before: { file: a }, after: { file: b }, ...over });
  result = run({ title: 'T', comparisons: [c('Changed', 'red.html', 'blue.html'), c('Same', 'red.html', 'red.html'), c('Taller', 'red.html', 'tall.html', { selector: '#b' })] });
  assert.equal(result.status, 0, result.stderr);
  const { openBrowser } = await import('../lib/capture.mjs');
  browser = await openBrowser();
  page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  page.setDefaultTimeout(5000);
  await page.goto(pathToFileURL(path.join(dir, 'page.html')).href);
  cmp = page.locator('.cmp').first();
});
after(() => browser?.close());

const at = () => cmp.evaluate((e) => e.style.getPropertyValue('--at'));

test('report: says what changed, what did not, and what changed size', { skip }, () => {
  assert.match(result.stdout, /Changed: 100% of pixels differ/);
  assert.match(result.stdout, /Same: IDENTICAL/);
  assert.match(result.stdout, /Taller: .*600x50 -> 600x300/);
  assert.deepEqual(readdirSync(path.join(dir, 'page-images')).sort(), ['1-after.webp', '1-before.webp', '2-after.webp', '2-before.webp', '3-after.webp', '3-before.webp']);
});

test('slider: the handle drags, clamps at the edge, and the hint goes once used', { skip }, async () => {
  assert.equal(await at(), '50%');
  assert.ok(await cmp.locator('.hint span').isVisible());
  const s = await cmp.locator('.stage').boundingBox(), g = await cmp.locator('.grip svg').boundingBox();
  const y = g.y + g.height / 2;
  await page.mouse.move(g.x + g.width / 2, y); await page.mouse.down();
  await page.mouse.move(s.x + s.width * 0.25, y); assert.equal(await at(), '25%');
  await page.mouse.move(s.x - 80, y); await page.mouse.up(); assert.equal(await at(), '0%');
  assert.ok(!(await cmp.locator('.hint span').isVisible()));
});

test('slider: before is left of the line and after is right of it', { skip }, async () => {
  await cmp.locator('[type=range]').fill('50');
  const { PNG } = await page.evaluate(async (b64) => {
    const i = new Image(); i.src = 'data:image/png;base64,' + b64; await i.decode();
    const c = document.createElement('canvas'); c.width = i.width; c.height = i.height;
    const x = c.getContext('2d'); x.drawImage(i, 0, 0);
    const p = (f) => [...x.getImageData(i.width * f, 10, 1, 1).data].slice(0, 3).map((v) => v > 128);
    return { PNG: [p(0.1), p(0.9)] };
  }, (await cmp.locator('.stage').screenshot()).toString('base64'));
  assert.deepEqual(PNG, [[true, false, false], [false, false, true]]);
});

test('slider: arrow keys move it, and its control is named', { skip }, async () => {
  await cmp.getByRole('slider', { name: /Before on the left, After on the right/ }).focus();
  await page.keyboard.press('ArrowLeft');
  assert.equal(await at(), '49%');
});

test('overlay fades and both stacks', { skip }, async () => {
  await cmp.locator('[value=overlay]').click();
  await cmp.locator('[type=range]').fill('30');
  assert.equal(await cmp.locator('.z').evaluate((e) => getComputedStyle(e).opacity), '0.3');
  await cmp.locator('[value=both]').click();
  const [a, z] = [await cmp.locator('.a').boundingBox(), await cmp.locator('.z').boundingBox()];
  assert.ok(z.y >= a.y + a.height);
});

test('without scripts every image shows and no dead controls do', { skip }, async () => {
  const ctx = await browser.newContext({ javaScriptEnabled: false });
  const p = await ctx.newPage(); await p.goto(page.url());
  assert.equal(await p.locator('img:visible').count(), 6);
  assert.equal(await p.locator('input:visible, .grip:visible, .hint:visible').count(), 0);
  await ctx.close();
});

test('it fits a 320px screen', { skip }, async () => {
  const p = await browser.newPage({ viewport: { width: 320, height: 600 } }); await p.goto(page.url());
  assert.ok((await p.evaluate(() => document.documentElement.scrollWidth)) <= 320);
  await p.close();
});

test('a missing file is named, and a missing favicon is not worth a warning', { skip }, async () => {
  const server = createServer((q, r) => { r.statusCode = q.url === '/' ? 200 : 404; r.setHeader('content-type', 'text/html'); r.end(q.url === '/' ? '<img src="/logo.png">hi' : ''); });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const m = path.join(dir, file('w.json', JSON.stringify({ title: 'T', comparisons: [{ title: 'W', alt: 'x', after: { url: `http://127.0.0.1:${server.address().port}/` } }] })));
  // Not spawnSync: it would block the server in this process.
  const out = await new Promise((done) => execFile('node', [SCRIPT, m, '--out', path.join(dir, 'w.html')], { timeout: 60_000 }, (_, o) => done(o)));
  server.close();
  assert.match(out, /warning \(after\): .*404.*\/logo\.png/);
  assert.doesNotMatch(out, /favicon/);
  assert.equal(out.match(/warning/g).length, 1);
});

test('a page that fails to load stops the build', { skip }, () => {
  const r = run({ title: 'T', comparisons: [{ title: 'Gone', alt: 'x', before: { url: 'http://127.0.0.1:9/' }, after: { file: 'red.html' } }] });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Gone.*before/);
});
