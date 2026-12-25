#!/usr/bin/env node
// Check a finished /explain-diff page before it's published.
//
//   node check-page.mjs <page.html>
//
// Exit 0: prints "ok: …" with the counts. Exit 1: prints one problem per line.
// Exit 2: usage, or the file can't be read.
//
// What it checks, and why:
//   - <body data-mode> names the mode (summary, teach-me or expert), and no
//     block marked data-mode-only for another mode is left in the page
//   - summary: change cards, no quiz. expert: #intent, #delta (table.audit),
//     #impact, #focus (table.focus: file:line, concern, failure scenario) and
//     #questions, no quiz. teach-me: everything below. Secrets, placeholders,
//     the title and script hosts are checked in every mode.
//   - no data-placeholder left: the template's example content must not ship
//   - a <title> in the first 8KB that names the page (no "X: explainer")
//   - the quiz data parses, and every question is fair and answerable: 3-4
//     options, exactly one correct, a "why" on every option, a section that
//     exists on the page, and the right answer not always in the same slot
//   - every change card is tested by at least one question
//   - the page is visual: at least one diagram, and one in #how
//   - mermaid blocks have no raw "<" (it ends the block in HTML), and a page
//     with mermaid blocks carries the runtime `share.mjs mermaid` inlines:
//     nothing else draws them, so without it they show as source text. The
//     runtime must be exactly what share.mjs writes today, so a page can't
//     ship an older mermaid, or one loaded without its integrity hash
//   - scripts load only from the artifact CDN allowlist
//   - no secret-looking value copied from the diff
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { inlinedMermaid, inlineMermaid, loadMermaid, mermaidBlocks } from './share.mjs';

const MODES = ['summary', 'teach-me', 'expert'];
const EXPERT_SECTIONS = ['intent', 'delta', 'impact', 'focus', 'questions'];
const KINDS = new Set(['recall', 'predict', 'why', 'apply', 'locate']);
const SCRIPT_HOSTS = ['https://cdnjs.cloudflare.com/', 'https://cdn.jsdelivr.net/npm/', 'https://unpkg.com/', 'https://cdn.tailwindcss.com/', 'https://code.jquery.com/'];
const SECRETS = [
  [/AKIA[0-9A-Z]{16}/, 'an AWS access key id'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'a GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{30,}/, 'a GitHub token'],
  [/\bsk-[A-Za-z0-9_-]{20,}/, 'an API key (sk-…)'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, 'a Slack token'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
  [/\b(?:password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*["']?[A-Za-z0-9+/_\-]{16,}/i, 'a credential assignment'],
];

const idsOf = (html) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
const sectionBody = (html, id) => {
  const start = html.search(new RegExp(`<section\\b[^>]*\\bid="${id}"`));
  if (start < 0) return null;
  const end = html.indexOf('</section>', start);
  return html.slice(start, end < 0 ? undefined : end);
};

// The text of each body row (<tr> with <td>s) of the table with this class.
const tableRows = (html, cls) => {
  const table = html.match(new RegExp(`<table\\b[^>]*\\bclass="[^"]*\\b${cls}\\b[^"]*"[^>]*>([\\s\\S]*?)</table>`));
  if (!table) return null;
  return [...table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)]
    .map((tr) => [...tr[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((td) => td[1].replace(/<[^>]*>/g, '').trim()))
    .filter((cells) => cells.length > 0);
};

// What share.mjs writes, loosely: used only when the browse skill, which holds the
// real pin, isn't installed to compare against.
const PINNED_LOADER = /<script async src="https:\/\/cdn\.jsdelivr\.net\/npm\/mermaid@\d+\.\d+\.\d+\/dist\/mermaid\.min\.js" integrity="sha384-[A-Za-z0-9+\/]{64}" crossorigin="anonymous"/;

// `loader` is browse/mermaid-loader.mjs (share.mjs's loadMermaid()), or null/undefined
// when the browse skill isn't installed.
export function check(page, loader) {
  const problems = [];
  // Comments (the template's own instructions among them) aren't page content.
  const html = page.replace(/<!--[\s\S]*?-->/g, '');

  if (/\bdata-placeholder\b/.test(html)) problems.push('template content left in: remove every data-placeholder element\'s example content and the attribute');

  const title = html.slice(0, 8192).match(/<title>([^<]*)<\/title>/);
  if (!title || !title[1].trim()) problems.push('no <title> in the first 8KB');
  else if (/[:|]| [-–—] /.test(title[1])) problems.push(`title "${title[1]}" carries an explanation; name the change in two to five words, and put the explanation in the hero's answer`);
  else if (title[1].length > 60) problems.push(`title is ${title[1].length} characters; name it in a few words`);

  const mode = (html.match(/<body\b[^>]*\bdata-mode="([^"]*)"/) || [])[1];
  if (mode === undefined) problems.push(`no data-mode on <body>; set it to one of ${MODES.join(', ')}`);
  else if (!MODES.includes(mode)) problems.push(`unknown data-mode "${mode}"; use one of ${MODES.join(', ')}`);
  for (const m of html.matchAll(/<(\w+)\b[^>]*\sdata-mode-only="([^"]*)"[^>]*>/g)) {
    const only = m[2].trim().split(/\s+/);
    if (MODES.includes(mode) && !only.includes(mode)) problems.push(`left a ${only.join('/')} block in a ${mode} page: remove the <${m[1]}${(m[0].match(/\sid="([^"]+)"/) || [])[0] ? ` id="${m[0].match(/\sid="([^"]+)"/)[1]}"` : ''}> block`);
  }
  const teach = mode === 'teach-me';
  const expert = mode === 'expert';

  const ids = idsOf(html);
  const cards = [...html.matchAll(/<article\b[^>]*>/g)]
    .map((m) => m[0])
    .filter((tag) => /\bclass="[^"]*\bchange\b/.test(tag))
    .map((tag) => (tag.match(/\sid="([^"]+)"/) || [])[1]);
  if (cards.length === 0 && !expert) problems.push('no article.change cards: explain the diff by concern, one card each');
  if (cards.some((id) => !id)) problems.push('a change card has no id, so no question can point at it');

  const diagrams = (html.match(/<figure\b[^>]*\bclass="[^"]*\bdiagram\b/g) || []).length;
  if (teach) {
    if (diagrams === 0) problems.push('no figure.diagram: the page explains with pictures first');
    const how = sectionBody(html, 'how');
    if (!how) problems.push('no section#how');
    else if (!/\bclass="[^"]*\bdiagram\b/.test(how)) problems.push('section#how has no diagram of the mechanism');
  }

  if (expert) {
    for (const id of EXPERT_SECTIONS) if (!sectionBody(html, id)) problems.push(`no section#${id}: an expert page has ${EXPERT_SECTIONS.map((x) => '#' + x).join(', ')}`);
    const delta = sectionBody(html, 'delta');
    const audit = delta && tableRows(delta, 'audit');
    if (delta && !audit) problems.push('section#delta has no table.audit of removed behavior');
    else if (audit && audit.length === 0) problems.push('table.audit has no rows; write one row, or a single "None" row');
    const focus = sectionBody(html, 'focus');
    const rows = focus && tableRows(focus, 'focus');
    if (focus && !rows) problems.push('section#focus has no table.focus (location, concern, failure scenario)');
    else if (rows && rows.length === 0) problems.push('table.focus has no rows; rank where a reviewer should look first');
    (rows || []).forEach((cells, i) => {
      const at = `focus row ${i + 1}`;
      if (!/\S+:\d+/.test(cells[0] || '')) problems.push(`${at}: location needs file:line`);
      if (!(cells[1] || '').trim()) problems.push(`${at}: no concern`);
      if (!(cells[2] || '').trim()) problems.push(`${at}: no failure scenario; name the input that breaks`);
    });
  }

  const blocks = mermaidBlocks(page);
  for (const src of blocks) {
    if (src.includes('<')) problems.push(`a mermaid block contains a raw "<"; write &lt; (near: ${src.trim().slice(0, 40)})`);
  }
  const inlined = inlinedMermaid(page);
  // With the pin to hand, the page must be what `share.mjs mermaid` would leave: that
  // one comparison catches a missing half, an old pin and a hand-edited loader.
  const current = !inlined ? blocks.length === 0
    : loader ? inlineMermaid(page, loader) === page
    : inlined.includes('window.mermaidRuntime = function') && PINNED_LOADER.test(inlined);
  if (blocks.length && !inlined) problems.push(`${blocks.length} mermaid block${blocks.length === 1 ? '' : 's'} but no mermaid loader, so they'd show as source text: run share.mjs mermaid <page.html>`);
  else if (!current) problems.push('the inlined mermaid runtime isn\'t what share.mjs writes (an older pin, a missing part, or a hand edit): run share.mjs mermaid <page.html> again');
  // Mermaid from anywhere else skips the pin and its integrity hash.
  const outside = (inlined ? page.replace(inlined, '') : page).replace(/<!--[\s\S]*?-->/g, '');
  if (/<script\b[^>]*\bsrc=["'][^"']*\/mermaid@/.test(outside)) problems.push('a script loads mermaid outside the inlined runtime, without its pin: remove it and run share.mjs mermaid <page.html>');

  for (const m of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)) {
    if (!SCRIPT_HOSTS.some((h) => m[1].startsWith(h))) problems.push(`script from ${m[1]} is blocked in artifacts`);
  }

  // The whole file, comments included: they aren't content, but they ship.
  for (const [re, what] of SECRETS) {
    const hit = page.match(re);
    if (hit) problems.push(`looks like ${what} ("${hit[0].slice(0, 12)}…"); replace the value with <redacted>`);
  }

  let quiz;
  const raw = html.match(/<script\b[^>]*\bid="quiz-data"[^>]*>([\s\S]*?)<\/script>/);
  if (raw && MODES.includes(mode) && !teach) problems.push(`a ${mode} page carries a quiz: remove the quiz section and its quiz-data`);
  else if (!raw && teach) problems.push('no quiz-data script');
  else if (raw && teach) {
    try { quiz = JSON.parse(raw[1]); } catch (e) { problems.push(`quiz-data isn't valid JSON: ${e.message}`); }
  }
  const qs = (quiz && Array.isArray(quiz.questions)) ? quiz.questions : null;
  if (quiz && !qs) problems.push('quiz-data has no questions array');
  if (qs) {
    if (qs.length < 3 || qs.length > 10) problems.push(`${qs.length} questions; write 3 to 10 (5 to 8 for most diffs)`);
    const seen = new Set();
    const rightSlots = [];
    qs.forEach((q, i) => {
      const at = `question ${i + 1}${q && q.id ? ` (${q.id})` : ''}`;
      if (!q || typeof q !== 'object') { problems.push(`${at} isn't an object`); return; }
      if (!/^[a-z0-9][a-z0-9-]*$/.test(q.id || '')) problems.push(`${at}: id must be lowercase letters, digits and hyphens`);
      else if (seen.has(q.id)) problems.push(`${at}: duplicate id`);
      seen.add(q.id);
      if (!KINDS.has(q.kind)) problems.push(`${at}: kind must be one of ${[...KINDS].join(', ')}`);
      if (!q.prompt || !String(q.prompt).trim()) problems.push(`${at}: no prompt`);
      if (!q.section || !ids.has(q.section)) problems.push(`${at}: section "${q.section}" isn't an id on the page`);
      const opts = Array.isArray(q.options) ? q.options : [];
      if (opts.length < 3 || opts.length > 4) problems.push(`${at}: ${opts.length} options; give 3 or 4`);
      const right = opts.filter((o) => o && o.correct === true).length;
      if (right !== 1) problems.push(`${at}: ${right} correct options; exactly one must be correct`);
      opts.forEach((o, oi) => {
        if (!o || !String(o.text || '').trim()) problems.push(`${at}, option ${oi + 1}: no text`);
        if (!o || !String(o.why || '').trim()) problems.push(`${at}, option ${oi + 1}: no "why"; every option explains itself`);
      });
      rightSlots.push(opts.findIndex((o) => o && o.correct === true));
    });
    if (qs.length >= 3 && new Set(rightSlots).size === 1) problems.push(`the right answer is option ${rightSlots[0] + 1} in every question; vary its position`);
    const tested = new Set(qs.map((q) => q && q.section));
    for (const id of cards.filter(Boolean)) if (!tested.has(id)) problems.push(`change card #${id} has no question; test each change at least once`);
  }

  return { problems, counts: { questions: qs ? qs.length : 0, changes: cards.length, diagrams } };
}

// import.meta.url is realpathed by Node, argv[1] is not: through the symlink the
// global install creates they differ, and the check would silently not run.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const file = process.argv[2];
  if (!file || process.argv.length > 3) { console.error('usage: check-page.mjs <page.html>'); process.exit(2); }
  let html;
  try { html = readFileSync(file, 'utf8'); } catch (e) { console.error(`can't read ${file}: ${e.message}`); process.exit(2); }
  const { problems, counts } = check(html, await loadMermaid());
  if (problems.length) { for (const p of problems) console.log(p); process.exit(1); }
  console.log(`ok: ${counts.questions} questions, ${counts.changes} changes, ${counts.diagrams} diagrams`);
}
