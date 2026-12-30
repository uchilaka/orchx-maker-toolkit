#!/usr/bin/env node
// Compares this folder with the design system page and says what a sync may do. It only reads,
// apart from --record, and never talks to the page: the caller passes the page's file listing.
//
//   node drift.mjs <listing.json>            exit 0 = safe to publish, 1 = the page was edited by hand
//   node drift.mjs <listing.json> --record   saves the synced state; refuses unless both sides match
//
// The listing is what the artifact tools' list_files returns: {files: [{path, sha256}, …]}.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PREFIX = 'project/';
// Kept by the page itself: its index, the libraries previews load, and files it generates on save.
const PAGE_OWNED = /^(design-system\.json|manifest\.json|tokens\.css|api\/.*|components\/lib\/.*)$/;
const REPO_ONLY = /^(sync|test)\//;

export function pageFiles(listing) {
  if (!Array.isArray(listing?.files)) throw new Error('the listing has no "files" array');
  const out = {};
  for (const f of listing.files) {
    if (f.of_type || typeof f.path !== 'string' || !f.path.startsWith(PREFIX)) continue;
    const rel = f.path.slice(PREFIX.length);
    if (PAGE_OWNED.test(rel)) continue;
    if (!/^[0-9a-f]{64}$/.test(f.sha256 ?? '')) throw new Error(`no sha256 for ${f.path}`);
    out[rel] = f.sha256;
  }
  // An empty page would otherwise read as "everything was deleted by hand".
  if (Object.keys(out).length === 0) throw new Error('the listing has no design system files: wrong artifact?');
  return out;
}

export function repoFiles(root = ROOT) {
  const out = {};
  const walk = (dir) => {
    for (const e of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.name.startsWith('.') || REPO_ONLY.test(`${rel}/`)) continue;
      if (e.isDirectory()) walk(rel);
      else if (e.isFile()) out[rel] = createHash('sha256').update(readFileSync(path.join(root, rel))).digest('hex');
    }
  };
  walk('');
  return out;
}

// Three-way, per file, against the state recorded at the last sync.
export function compare({ page, repo, synced }) {
  const out = { push: [], remove: [], page: [], both: [] };
  for (const f of [...new Set([...Object.keys(page), ...Object.keys(repo), ...Object.keys(synced)])].sort()) {
    if (page[f] === repo[f]) continue;
    if (page[f] === synced[f]) (repo[f] === undefined ? out.remove : out.push).push(f);
    else if (repo[f] === synced[f]) out.page.push(f);
    else out.both.push(f);
  }
  return { ...out, safe: out.page.length === 0 && out.both.length === 0 };
}

function main(argv) {
  const record = argv.includes('--record');
  const [file] = argv.filter((a) => a !== '--record');
  if (!file) throw new Error('usage: drift.mjs <listing.json> [--record]');
  const page = pageFiles(JSON.parse(readFileSync(file, 'utf8')));
  const repo = repoFiles();
  const state = path.join(ROOT, 'sync', 'synced.json');
  if (record) {
    const { safe, push, remove, page: edited, both } = compare({ page, repo, synced: page });
    const differ = [...push, ...remove, ...edited, ...both];
    if (!safe || differ.length) throw new Error(`not recorded, the page and the repo differ: ${differ.join(', ')}`);
    writeFileSync(state, `${JSON.stringify(repo, Object.keys(repo).sort(), 2)}\n`);
    console.log(`drift: recorded ${Object.keys(repo).length} files`);
    return 0;
  }
  const result = compare({ page, repo, synced: JSON.parse(readFileSync(state, 'utf8')) });
  console.log(JSON.stringify(result, null, 2));
  return result.safe ? 0 : 1;
}

let direct = false;
try { direct = import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { /* imported */ }
if (direct) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`drift: ${err.message}`);
    process.exitCode = 2;
  }
}
