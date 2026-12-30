// Everything that needs a browser: opening pages, taking screenshots, and comparing images.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { UxDiffError } from './manifest.mjs';

const VERSION = '1.65.0';
const SCALE = 2;          // screenshots are taken at 2x, so text stays sharp
const TIMEOUT = 30_000;
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

// playwright-core drives the Chrome that's already installed, so no browser is downloaded. It
// can't live in the skill's folder: a plugin update replaces that.
function playwright() {
  const root = process.env.UX_DIFF_STATE_DIR || path.join(homedir(), '.claude', 'state', 'ux-explain-diff');
  const dir = path.join(root, `playwright-core-${VERSION}`);
  if (!existsSync(path.join(dir, 'node_modules', 'playwright-core', 'package.json'))) {
    mkdirSync(dir, { recursive: true });
    const r = spawnSync('npm', ['install', '--prefix', dir, '--ignore-scripts', '--no-audit', '--no-fund', '--no-save', `playwright-core@${VERSION}`], { encoding: 'utf8', timeout: 120_000 });
    if (r.status !== 0) throw new UxDiffError(`couldn't install playwright-core: ${(r.error?.message ?? r.stderr).trim()}`);
  }
  return createRequire(path.join(dir, 'x.js'))('playwright-core');
}

export async function openBrowser() {
  const chrome = process.env.UX_DIFF_CHROME;
  try {
    return await playwright().chromium.launch(chrome ? { executablePath: chrome } : { channel: 'chrome' });
  } catch (e) {
    if (e instanceof UxDiffError) throw e;
    throw new UxDiffError(`couldn't start Chrome: ${e.message.split('\n')[0]}\nInstall Google Chrome, or set UX_DIFF_CHROME to a Chromium binary.`);
  }
}

// Returns {data, scale, warnings}. `load`, not `networkidle`: a dev server's reload socket
// never goes idle.
export async function capture(browser, side, c) {
  if (side.image) {
    const type = MIME[path.extname(side.image).toLowerCase()];
    if (!type) throw new UxDiffError(`${side.image}: use a PNG, JPEG or WebP image`);
    return { data: `data:${type};base64,${readFileSync(side.image, 'base64')}`, scale: side.scale ?? 1, warnings: [] };
  }
  const warnings = [];
  const page = await browser.newPage({ viewport: { width: c.width, height: c.height }, deviceScaleFactor: SCALE, colorScheme: c.theme ?? 'light', reducedMotion: 'reduce' });
  try {
    page.setDefaultTimeout(TIMEOUT);
    // Browsers ask for a favicon on their own, so a missing one says nothing about the page.
    page.on('console', (m) => {
      const { url } = m.location();
      if (m.type() === 'error' && !/\/favicon\.ico$/.test(url)) warnings.push(`console error: ${m.text()}${url ? ` ${url}` : ''}`);
    });
    page.on('pageerror', (e) => warnings.push(`page error: ${e.message}`));
    page.on('requestfailed', (r) => warnings.push(`didn't load: ${r.url()}`));
    const res = await page.goto(side.url ?? pathToFileURL(side.file).href, { waitUntil: 'load' });
    if (res && res.status() >= 400) throw new Error(`HTTP ${res.status()}`);
    if (c.waitFor) await page.locator(c.waitFor).first().waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))));
    const options = { animations: 'disabled', caret: 'hide' };
    const shot = c.selector ? await page.locator(c.selector).first().screenshot(options) : await page.screenshot({ ...options, fullPage: true });
    return { data: `data:image/png;base64,${shot.toString('base64')}`, scale: SCALE, warnings };
  } finally {
    await page.close();
  }
}

// Re-encodes the images as WebP and counts the pixels that differ. Two sizes are padded to the
// larger, from the top left, so the slider lines them up.
export async function prepare(page, a, z) {
  const out = await page.evaluate(async (sides) => {
    const found = await Promise.all(sides.map(async (s) => {
      if (!s) return null;
      const i = new Image(); i.src = s.data; await i.decode();
      return { i, w: i.naturalWidth / s.scale, h: i.naturalHeight / s.scale, scale: s.scale };
    }));
    const real = found.filter(Boolean);
    const w = Math.max(...real.map((f) => f.w)), h = Math.max(...real.map((f) => f.h)), scale = Math.max(...real.map((f) => f.scale));
    const W = Math.round(w * scale), H = Math.round(h * scale);
    if (W > 16383 || H > 16383) return { tooBig: `${W}x${H}` };
    const drawn = found.map((f) => {
      if (!f) return null;
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      const x = c.getContext('2d', { willReadFrequently: true });
      x.drawImage(f.i, 0, 0, Math.round(f.w * scale), Math.round(f.h * scale));
      return { src: c.toDataURL('image/webp', 0.85), px: x.getImageData(0, 0, W, H).data };
    });
    let differ = null;
    if (drawn[0] && drawn[1]) {
      differ = 0;
      const [p, q] = drawn.map((d) => d.px);
      for (let k = 0; k < p.length; k += 4) if (p[k] !== q[k] || p[k + 1] !== q[k + 1] || p[k + 2] !== q[k + 2] || p[k + 3] !== q[k + 3]) differ++;
      differ /= W * H;
    }
    return { differ, sizes: found.map((f) => f && `${Math.round(f.w)}x${Math.round(f.h)}`), images: drawn.map((d) => d && { src: d.src, width: Math.round(w), height: Math.round(h) }) };
  }, [a, z].map((s) => s && { data: s.data, scale: s.scale }));
  if (out.tooBig) throw new UxDiffError(`the image is ${out.tooBig} pixels, more than a browser can encode; capture one part with a selector`);
  return out;
}
