#!/usr/bin/env node
// Finds the ticket key (LAR-522, COM-1053) that names a review file, for /pr-review and
// /live-code-review. A bare `[A-Z]+-\d+` over a PR body matches look-alikes such as
// UTF-8 or ISO-8601, so each source is trusted only as far as it can be:
//
//   1. Branch name. An uppercase key leading a path segment (`LAR-686/slug`) is
//      trusted. A lowercase one (`uche/lar-686-slug`, Linear's suggested branch name)
//      is trusted only when its prefix is known, since `feat/utf-8-support` has the
//      same shape.
//   2. PR body. A key inside a Linear or Jira link is trusted; a bare key only when its
//      prefix is known.
//   3. Nothing trusted: no key. The review file then drops that segment.
//
// Known prefixes are the ones already naming review files in ~/pr-reviews/<project>/,
// so the list grows as reviews are saved.
//
// Usage: <pr body on stdin> | ticket-key.mjs --branch <name> [--reviews-dir <dir>]
// Prints the key, or nothing. Always exits 0 on valid arguments.
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const KEY = '([A-Za-z][A-Za-z0-9]{1,9})-(\\d+)';
const BRANCH_KEY = new RegExp(`(?:^|/)${KEY}(?=$|[/_.-])`, 'g');
const LINK_KEY = new RegExp(`(?:linear\\.app/[^/\\s]+/issue|/browse)/${KEY}\\b`, 'g');
const BARE_KEY = new RegExp(`\\b${KEY}\\b`, 'g');
const REVIEW_FILE = /^([A-Z][A-Z0-9]{1,9})-\d+_/;

export function knownPrefixesFrom(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const prefixes = new Set();
  for (const name of names) {
    const m = REVIEW_FILE.exec(name);
    // PR-50_slug.md is the no-ticket form, not a ticket prefix.
    if (m && m[1] !== 'PR') prefixes.add(m[1]);
  }
  return [...prefixes];
}

export function ticketKey({ branch = '', body = '', knownPrefixes = [] }) {
  const known = new Set(knownPrefixes.map((p) => p.toUpperCase()));
  const key = (m) => `${m[1].toUpperCase()}-${m[2]}`;

  for (const m of branch.matchAll(BRANCH_KEY)) {
    const isUpper = m[1] === m[1].toUpperCase() && /[A-Z]/.test(m[1]);
    if (isUpper || known.has(m[1].toUpperCase())) return key(m);
  }
  for (const m of body.matchAll(LINK_KEY)) return key(m);
  for (const m of body.matchAll(BARE_KEY)) {
    if (known.has(m[1].toUpperCase())) return key(m);
  }
  return null;
}

async function readStdin() {
  // Not readFileSync(0): on a pipe from a slow writer such as `gh`, stdin starts empty
  // and non-blocking, and a synchronous read throws EAGAIN instead of waiting.
  if (process.stdin.isTTY) return '';
  let body = '';
  for await (const chunk of process.stdin) body += chunk;
  return body;
}

async function main(argv) {
  const args = { branch: '', reviewsDir: null };
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--branch') args.branch = argv[i + 1] ?? '';
    else if (argv[i] === '--reviews-dir') args.reviewsDir = argv[i + 1];
    else {
      process.stderr.write(`ticket-key: unknown argument ${argv[i]}\n`);
      process.exit(2);
    }
  }
  const body = await readStdin();
  const knownPrefixes = args.reviewsDir ? knownPrefixesFrom(args.reviewsDir) : [];
  const found = ticketKey({ branch: args.branch, body, knownPrefixes });
  if (found) process.stdout.write(`${found}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
