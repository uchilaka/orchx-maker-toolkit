#!/usr/bin/env node
// Blocks PR numbers and ticket ids that aren't links, before they reach a reader.
//
//   link-refs-guard.mjs pre    PreToolUse: Bash (gh posts, notion-publish-md.py) and
//                              MCP writes (Linear, Claude Docs). Exit 2 blocks the
//                              call, and stderr tells the agent what to link.
//   link-refs-guard.mjs stop   Stop: checks the final reply. Prints
//                              {"decision":"block"} so the agent rewrites it, at most
//                              stop_max_blocks times in a row, then lets it through
//                              with a warning.
//
// PreToolUse, not PostToolUse: after the tool runs, the comment is already posted.
//
// Fails open. Any error exits 1 (Claude Code shows it, the call goes ahead), never 2:
// a broken guard must not stop every post. "Reachable web docs" can't be checked by
// pattern, so that half of the rule stays in CLAUDE.md.
import { readFileSync, writeFileSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { findBareRefs } from '../lib/scan.mjs';
import { loadConfig, stateDir } from '../lib/config.mjs';

// Bash commands that publish markdown somewhere a reader will see it.
const POSTING = /\bgh\s+(?:pr|issue)\s+(?:create|edit|comment|review)\b|notion-publish-md/;
// gh api posts only when it sends something: fields or a request body, and no forced
// GET (with -X GET, fields become query parameters). A read that merely mentions an id,
// in a search query or a --jq filter, must not be blocked.
const GH_API = /\bgh\s+api\b/;
const API_SENDS = /(?<=\s)(?:-[fF]|--field|--raw-field|--input)(?=[\s=]|\w+=)/;
const API_GET = /(?<=\s)(?:-X|--method)[\s=]*['"]?GET\b/i;
const posts = (command) =>
  POSTING.test(command)
  || (GH_API.test(command) && API_SENDS.test(command) && !API_GET.test(command));

// MCP input keys whose values are markdown. Others (title, issueId, team, ...) are
// plain fields where a link can't render, so an id there is correct as it is.
const MARKDOWN_KEYS = new Set(['body', 'content', 'description', 'markdown', 'text', 'patch', 'payload']);

// One shell word: quoted and bare pieces run together, as in 'Don'\''t stop', where the
// shell joins three pieces into one argument.
const QUOTED = String.raw`(?:"(?:[^"\\]|\\.)*"|'[^']*'|\\.|[^\s'"\\])+`;
// A flag starts after whitespace. Without that, the -t in "fix-t #3" reads as a title
// flag and takes the reference after it out of the scan.
const FLAG = String.raw`(?<=\s)`;
// gh's --title/-t, and gh api's title= field: titles don't render links. The field is
// quoted either as a whole (-f 'title=a b') or after the key (-f title='a b').
const TITLE_ARG = new RegExp(
  String.raw`${FLAG}(?:--title|-t)(?:\s+|=)${QUOTED}`
    + String.raw`|${FLAG}-[fF]\s+(['"])title=[\s\S]*?\1`
    + String.raw`|${FLAG}-[fF]\s+title=${QUOTED}`,
  'g',
);
const BODY_FILE = new RegExp(String.raw`${FLAG}(?:--body-file|-F)(?:\s+|=)(${QUOTED})`, 'g');
const MD_ARG = /(?:^|\s)(['"]?)([^\s'"]+\.md)\1(?=\s|$)/g;

const unquote = (s) => s.replace(/^(['"])(.*)\1$/, '$2');

// TODO(LAR-715): take the repo from --repo/-R or a gh api repos/<o>/<r>/ path before
// the cwd's remote, and accept an ssh host alias or a trailing slash in the remote URL.
function repoOf(cwd) {
  const r = spawnSync('git', ['-C', cwd || '.', 'remote', 'get-url', 'origin'], { encoding: 'utf8' });
  const m = (r.stdout || '').trim().match(/github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?$/);
  return m ? m[1] : null;
}

function readIfFile(file, cwd) {
  const p = path.resolve(cwd || '.', file.replace(/^~(?=\/)/, homedir()));
  try {
    return statSync(p).isFile() ? readFileSync(p, 'utf8') : '';
  } catch {
    return '';
  }
}

// TODO(LAR-715): tokenise the command and scan only what it posts. Today the whole
// command is scanned, so a chained non-posting command can block it, and -F body=@file,
// --input, gh pr close --comment and gh release --notes aren't read at all.
function bashTexts(command, cwd) {
  if (!posts(command)) return [];
  const texts = [command.replace(TITLE_ARG, ' ')];
  // -F means --body-file for gh pr/issue, but a key=value field for gh api.
  for (const m of command.matchAll(BODY_FILE)) {
    const file = unquote(m[1]);
    if (file !== '-' && !file.includes('=')) texts.push(readIfFile(file, cwd));
  }
  if (/notion-publish-md/.test(command)) {
    for (const m of command.matchAll(MD_ARG)) texts.push(readIfFile(m[2], cwd));
  }
  return texts;
}

// TODO(LAR-717): check real Linear and Claude Docs payloads, then skip plain keys nested
// under a markdown one (title, name) and a patch's locating text (old_string, anchor).
// Every string under a markdown key, at any depth (Claude Docs nests its markdown).
function mcpTexts(value, underMarkdown = false, out = []) {
  if (typeof value === 'string') {
    if (underMarkdown) out.push(value);
  } else if (Array.isArray(value)) {
    for (const v of value) mcpTexts(v, underMarkdown, out);
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) mcpTexts(v, underMarkdown || MARKDOWN_KEYS.has(k), out);
  }
  return out;
}

function describe(refs) {
  return refs.map((r) => {
    if (!r.url) return `- ${r.ref} → no URL known; find it and link it`;
    const issue = r.kind === 'github' ? ` (or ${r.url.replace('/pull/', '/issues/')} if it's an issue)` : '';
    return `- ${r.ref} → ${r.url}${issue}`;
  }).join('\n');
}

function pre(input, config) {
  const { tool_name: tool, tool_input: args = {}, cwd } = input;
  const texts = tool === 'Bash' ? bashTexts(String(args.command || ''), cwd) : mcpTexts(args);
  if (!texts.length) return 0;
  const refs = findBareRefs(texts.join('\n\n'), { ...config, repo: repoOf(cwd) });
  if (!refs.length) return 0;
  process.stderr.write(
    'link-refs-guard: these references are not links. Rewrite each as [ref](url) '
    + `and try again:\n${describe(refs)}\n`,
  );
  return 2;
}

// Text of the final reply: the text blocks of the assistant entries after the last
// user entry (a prompt or a tool result). Earlier text in the turn was already shown.
function finalReply(input) {
  if (typeof input.last_assistant_message === 'string') return input.last_assistant_message;
  const lines = readFileSync(input.transcript_path, 'utf8').split('\n');
  const parts = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].trim()) continue;
    let entry;
    try { entry = JSON.parse(lines[i]); } catch { continue; }
    if (entry.type === 'user') break;
    if (entry.type !== 'assistant') continue;
    const content = entry.message?.content;
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content || [];
    for (const b of [...blocks].reverse()) if (b.type === 'text') parts.unshift(b.text);
  }
  return parts.join('\n');
}

function stop(input, config) {
  const refs = findBareRefs(finalReply(input), { ...config, repo: repoOf(input.cwd) });
  const counter = path.join(stateDir(), `${String(input.session_id || 'unknown').replace(/[^\w-]/g, '_')}.json`);
  if (!refs.length) {
    rmSync(counter, { force: true });
    return 0;
  }
  let blocks = 0;
  try { blocks = JSON.parse(readFileSync(counter, 'utf8')).blocks || 0; } catch { /* first block */ }
  if (blocks >= config.stop_max_blocks) {
    rmSync(counter, { force: true });
    process.stdout.write(JSON.stringify({
      systemMessage: `link-refs-guard: let the reply through after ${blocks} tries; still unlinked: `
        + refs.map((r) => r.ref).join(', '),
    }));
    return 0;
  }
  mkdirSync(stateDir(), { recursive: true });
  writeFileSync(counter, JSON.stringify({ blocks: blocks + 1 }));
  process.stdout.write(JSON.stringify({
    decision: 'block',
    reason: 'Your reply has references that are not links. Send it again with each one as '
      + `[ref](url):\n${describe(refs)}`,
  }));
  return 0;
}

try {
  const mode = process.argv[2];
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const config = loadConfig();
  if (mode === 'pre') process.exitCode = pre(input, config);
  else if (mode === 'stop') process.exitCode = stop(input, config);
  else throw new Error(`unknown mode "${mode}" (want pre or stop)`);
} catch (err) {
  process.stderr.write(`link-refs-guard failed, so nothing was checked: ${err.message}\n`);
  process.exitCode = 1;
}
