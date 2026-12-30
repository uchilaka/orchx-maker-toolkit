#!/usr/bin/env node
// Turns a manifest of before/after screens into one self-contained comparison page.
//   node ux-diff.mjs <manifest.json> --out <page.html>
// Also saves each image to <page>-images/, for checking them before the page is published.
// Exit 0: page written, with a line per comparison on stdout. Exit 2: nothing written.
import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { capture, openBrowser, prepare } from '../lib/capture.mjs';
import { readManifest, UxDiffError } from '../lib/manifest.mjs';
import { renderPage } from '../lib/page.mjs';

const percent = (n) => (n < 0.001 ? 'under 0.1%' : `${+(n * 100).toFixed(1)}%`);

async function main([file, flag, out, ...rest]) {
  if (!file || flag !== '--out' || !out || rest.length) throw new UxDiffError('usage: ux-diff.mjs <manifest.json> --out <page.html>');
  let raw;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new UxDiffError(`${file}: ${e.message}`); }
  const manifest = readManifest(raw, path.dirname(path.resolve(file)));
  const browser = await openBrowser();
  const lines = [];
  try {
    const bench = await browser.newPage();
    for (const c of manifest.comparisons) {
      const shots = {};
      for (const side of ['before', 'after']) {
        if (!c[side]) continue;
        try { shots[side] = await capture(browser, c[side], c); } catch (e) { throw new UxDiffError(`${c.title}, ${side}: ${e.message.split('\n')[0]}`); }
      }
      const { differ, sizes, images } = await prepare(bench, shots.before, shots.after);
      [c.beforeImage, c.afterImage] = images.map((i) => i ?? undefined);
      const what = differ === null ? c.labels[c.before ? 0 : 1].toLowerCase() : differ === 0 ? 'IDENTICAL' : `${percent(differ)} of pixels differ`;
      lines.push(`${c.title}: ${what}${sizes[0] && sizes[1] && sizes[0] !== sizes[1] ? `, size ${sizes[0]} -> ${sizes[1]}` : ''}`);
      for (const side of ['before', 'after']) for (const w of new Set(shots[side]?.warnings)) lines.push(`  warning (${side}): ${w}`);
    }
  } finally {
    await browser.close();
  }
  const html = renderPage(manifest);
  mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  writeFileSync(out, html);
  // Emptied first, so an image from an earlier run can't be mistaken for this one's.
  const images = path.resolve(out).replace(/\.html?$/i, '') + '-images';
  mkdirSync(images, { recursive: true });
  for (const f of readdirSync(images)) if (/^\d+-(before|after)\.webp$/.test(f)) unlinkSync(path.join(images, f));
  manifest.comparisons.forEach((c, i) => {
    for (const side of ['before', 'after']) if (c[`${side}Image`]) writeFileSync(path.join(images, `${i + 1}-${side}.webp`), Buffer.from(c[`${side}Image`].src.split(',')[1], 'base64'));
  });
  console.log(`${lines.join('\n')}\nwrote ${path.resolve(out)} (${Math.ceil(Buffer.byteLength(html) / 1024)} KB)\nimages to check: ${images}`);
}

main(process.argv.slice(2)).catch((e) => {
  console.error(`ux-diff: ${e instanceof UxDiffError ? e.message : e.stack}`);
  process.exit(2);
});
