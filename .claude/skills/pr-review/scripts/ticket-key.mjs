#!/usr/bin/env node
// Finds the ticket key (LAR-522, COM-1053) that names a review file, for /pr-review and
// /live-code-review. A bare `[A-Z]+-\d+` over a PR body matches look-alikes such as
// UTF-8 or ISO-8601, so each source is trusted only as far as it can be:
//
//   1. Branch name. An uppercase key that is the whole first segment (`LAR-686/slug`,
//      this repo's `<ticket>/<slug>` convention) is trusted. Anywhere else, including
//      Linear's lowercase `uche/lar-686-slug`, the prefix must be known, since
//      `feat/utf-8-support` and `feature/API-2-migration` have the same shape.
//      `PR-<n>` is never a key: it's the review file's no-ticket form.
//   2. PR body. A key inside a Linear or Jira link is trusted; a bare key only when its
//      prefix is known.
//   3. Nothing trusted: no key. The review file then drops that segment.
//
// Known prefixes are the ones already naming review files in ~/pr-reviews/<project>/,
// so the list grows as reviews are saved.
//
// Usage:
//   gh pr view <n> --json headRefName,body | ticket-key.mjs [--reviews-dir <dir>]
//   ticket-key.mjs --current-branch [--reviews-dir <dir>]     (branch-only review)
// Prints the key, or nothing. Exits 2 on bad arguments or input.
//
// There is deliberately no --branch flag. A PR's head branch is chosen by its author and
// git allows `$(...)` in branch names, so a caller that typed one into a command line
// would run it. The branch only ever arrives as JSON on stdin, or from git itself.
import { execFileSync } from 'node:child_process';
import { readdirSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const KEY = '([A-Za-z][A-Za-z0-9]{1,9})-(\\d+)';
const FIRST_SEGMENT_KEY = /^([A-Z][A-Z0-9]{1,9})-(\d+)(?=$|\/)/;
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
  known.delete('PR');
  const key = (m) => `${m[1].toUpperCase()}-${m[2]}`;

  const first = FIRST_SEGMENT_KEY.exec(branch);
  if (first && first[1] !== 'PR') return key(first);
  for (const m of branch.matchAll(BRANCH_KEY)) {
    if (known.has(m[1].toUpperCase())) return key(m);
  }
  for (const m of body.matchAll(LINK_KEY)) {
    if (m[1].toUpperCase() !== 'PR') return key(m);
  }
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

function fail(message) {
  process.stderr.write(`ticket-key: ${message}\n`);
  process.exit(2);
}

async function main(argv) {
  let reviewsDir = null;
  let currentBranch = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--reviews-dir') reviewsDir = argv[++i];
    else if (argv[i] === '--current-branch') currentBranch = true;
    else fail(`unknown argument ${argv[i]} (the branch comes from gh JSON on stdin or --current-branch, never --branch)`);
  }

  let branch = '';
  let body = '';
  if (currentBranch) {
    // Doesn't read stdin, so an inherited stdin that never closes can't hang it.
    branch = execFileSync('git', ['branch', '--show-current'], { encoding: 'utf8' }).trim();
  } else {
    let pr;
    try {
      pr = JSON.parse(await readStdin());
    } catch {
      fail('expected `gh pr view <n> --json headRefName,body` on stdin');
    }
    branch = typeof pr?.headRefName === 'string' ? pr.headRefName : '';
    body = typeof pr?.body === 'string' ? pr.body : '';
  }

  const knownPrefixes = reviewsDir ? knownPrefixesFrom(reviewsDir) : [];
  const found = ticketKey({ branch, body, knownPrefixes });
  if (found) process.stdout.write(`${found}\n`);
}

// Run as a CLI only when this file is the entry point. node resolves symlinks in
// import.meta.url but not in argv[1], and the skills are mounted into ~/.claude/skills by
// symlink, so compare real paths: a plain === never matched there and printed nothing.
const isEntryPoint = () => {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false; // no argv[1], e.g. imported from `node -e`
  }
};

if (isEntryPoint()) await main(process.argv.slice(2));
