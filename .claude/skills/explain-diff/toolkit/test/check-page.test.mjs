// /explain-diff page checker. Run:
//   node --test '.claude/skills/explain-diff/toolkit/test/*.test.mjs'
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { check } from '../scripts/check-page.mjs';
import { inlinedMermaid, inlineMermaid } from '../scripts/share.mjs';
import * as MERMAID from '../../../browse/mermaid-loader.mjs';

const SKILL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE = readFileSync(path.join(SKILL, 'assets', 'template.html'), 'utf8');

// Remove every element whose data-mode-only list leaves out `mode`, the way
// the filler does by hand: count same-name tags to find the matching close.
function dropOtherModes(html, mode) {
  const open = /<(\w+)\b[^>]*\sdata-mode-only="([^"]*)"[^>]*>/g;
  let out = html;
  for (let m, from = 0; (m = (open.lastIndex = from, open.exec(out)));) {
    if (m[2].split(/\s+/).includes(mode)) { from = m.index + m[0].length; continue; }
    const tag = new RegExp(`<(/?)${m[1]}\\b`, 'g');
    tag.lastIndex = m.index + m[0].length;
    let depth = 1, t, end = out.length;
    while (depth && (t = tag.exec(out))) { depth += t[1] ? -1 : 1; end = out.indexOf('>', t.index) + 1; }
    out = out.slice(0, m.index) + out.slice(end);
    from = m.index;
  }
  return out;
}
const MODES = ['summary', 'teach-me', 'expert'];
// The template for one mode. By default also with its example content
// accepted as real: a finished page. `placeholders` keeps the markers;
// `otherBlocks` keeps blocks that belong to other modes. The diagram runtime
// is inlined the way `share.mjs mermaid` does it before the check.
const build = (mode, { placeholders = false, otherBlocks = false } = {}) => {
  let h = otherBlocks ? TEMPLATE : dropOtherModes(TEMPLATE, mode);
  if (!placeholders) h = h.replace(/ data-placeholder/g, '');
  h = inlineMermaid(h, MERMAID);
  return h.replace(/(<body\b[^>]*\bdata-mode=")[^"]*"/, `$1${mode}"`);
};
const PAGE = build('teach-me');
const EXPERT = build('expert');
const inSection = (html, id, edit) => html.replace(
  new RegExp(`(<section\\b[^>]*\\bid="${id}"[\\s\\S]*?)(</section>)`), (_, a, b) => edit(a) + b);

const quizOf = (html) => JSON.parse(html.match(/id="quiz-data"[^>]*>([\s\S]*?)<\/script>/)[1]);
const withQuiz = (html, edit) => {
  const q = quizOf(html); edit(q);
  return html.replace(/(id="quiz-data"[^>]*>)[\s\S]*?(<\/script>)/, (_, a, b) => `${a}\n${JSON.stringify(q, null, 2)}\n${b}`);
};
const problemsOf = (html) => check(html, MERMAID).problems;
const expectProblem = (html, re) => {
  const p = problemsOf(html);
  assert.ok(p.some((x) => re.test(x)), `expected a problem matching ${re}, got:\n${p.join('\n') || '(none)'}`);
};

test('the template itself is refused, and only for its placeholders', () => {
  for (const mode of MODES) {
    const p = problemsOf(build(mode, { placeholders: true }));
    assert.deepStrictEqual(p, [p.find((x) => /data-placeholder/.test(x))], mode);
  }
});

test('a finished page passes, in every mode', () => {
  for (const mode of MODES) assert.deepStrictEqual(problemsOf(build(mode)), [], mode);
  assert.deepStrictEqual(check(PAGE).counts, { questions: 3, changes: 2, diagrams: 2 });
  assert.deepStrictEqual(check(build('summary')).counts, { questions: 0, changes: 2, diagrams: 0 });
  assert.deepStrictEqual(check(EXPERT).counts, { questions: 0, changes: 2, diagrams: 1 });
});

test('mode: missing, unknown, or a block left from another mode', () => {
  expectProblem(PAGE.replace(/ data-mode="[^"]*"/, ''), /no data-mode/);
  expectProblem(PAGE.replace(/data-mode="[^"]*"/, 'data-mode="novice"'), /unknown data-mode "novice"/);
  for (const mode of MODES) expectProblem(build(mode, { otherBlocks: true }), new RegExp(`left a \\S+ block in a ${mode} page`));
});

test('summary: change cards required, no quiz', () => {
  const S = build('summary');
  expectProblem(S.replace(/<article\b/g, '<div').replace(/<\/article>/g, '</div>'), /no article\.change cards/);
  expectProblem(S.replace('</main>', '</main><script type="application/json" id="quiz-data">{"questions":[]}</script>'), /summary page carries a quiz/);
});

test('expert: the five sections, a focus row with file:line, an audit row', () => {
  for (const id of ['intent', 'delta', 'impact', 'focus', 'questions']) {
    expectProblem(EXPERT.replace(new RegExp(`<section id="${id}"`), '<section id="x-gone"'), new RegExp(`no section#${id}`));
  }
  expectProblem(inSection(EXPERT, 'delta', (s) => s.replace(/<table class="audit">[\s\S]*?<\/table>/, '')), /section#delta has no table\.audit/);
  expectProblem(inSection(EXPERT, 'focus', (s) => s.replace(/<tbody>[\s\S]*?<\/tbody>/, '<tbody></tbody>')), /table\.focus has no rows/);
  expectProblem(inSection(EXPERT, 'focus', (s) => s.replace(/<td class="loc">[^<]*<code>[^<]*<\/code>/, '<td class="loc"><code>guard-secrets.sh</code>')), /focus row 1: location needs file:line/);
  expectProblem(inSection(EXPERT, 'focus', (s) => s.replace(/(<tr>\s*<td[^>]*>[\s\S]*?<\/td>\s*<td[^>]*>)[\s\S]*?(<\/td>)/, '$1 $2')), /focus row 1: .*concern/);
  expectProblem(inSection(EXPERT, 'focus', (s) => s.replace(/(<tr>(?:\s*<td[^>]*>[\s\S]*?<\/td>){2}\s*<td[^>]*>)[\s\S]*?(<\/td>)/, '$1$2')), /focus row 1: .*failure scenario/);
});

test('expert: a single None audit row is accepted, an empty table is not', () => {
  const none = inSection(EXPERT, 'delta', (s) => s.replace(/(<table class="audit">[\s\S]*?<tbody>)[\s\S]*?(<\/tbody>)/, '$1<tr><td>None</td><td></td><td></td></tr>$2'));
  assert.deepStrictEqual(problemsOf(none), []);
  expectProblem(inSection(EXPERT, 'delta', (s) => s.replace(/(<table class="audit">[\s\S]*?<tbody>)[\s\S]*?(<\/tbody>)/, '$1$2')), /table\.audit has no rows/);
});

test('expert: a quiz is refused', () => {
  expectProblem(EXPERT.replace('</main>', '</main><script type="application/json" id="quiz-data">{"questions":[]}</script>'), /expert page carries a quiz/);
});

// Light/dark: parse the token blocks out of the template's own CSS.
const tokensIn = (css) => new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
const hexOf = (css) => Object.fromEntries([...css.matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]]));
const COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|color-mix)\(/i;
const darkMediaOf = (t) => t.match(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\)\s*\{([^}]*)\}/)[1];
const darkForcedOf = (t) => t.match(/html\[data-theme="dark"\]\s*\{([^}]*)\}/)[1];
// Every plain :root block: the colour tokens must be mirrored in both dark
// blocks, and a block of non-colour tokens (the fonts) must hold no colour.
function themeProblems(t) {
  const out = [];
  const blocks = [...t.matchAll(/:root\s*\{([^}]*)\}/g)].map((m) => m[1]);
  const decls = blocks.flatMap((b) => [...b.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
  const light = new Set(decls.filter(([, v]) => COLOUR.test(v)).map(([n]) => n));
  for (const b of blocks) {
    if (/--font-/.test(b) && COLOUR.test(b)) out.push('a colour value sits in the typography :root block');
  }
  for (const [name, dark] of [['media', darkMediaOf(t)], ['forced', darkForcedOf(t)]]) {
    const names = tokensIn(dark);
    for (const n of light) if (!names.has(n)) out.push(`${n} has no dark value in the ${name} block`);
    for (const n of names) if (!light.has(n)) out.push(`${n} is dark-only in the ${name} block`);
  }
  return out;
}
const lightCss = TEMPLATE.match(/:root\s*\{([^}]*)\}/)[1];
const darkMedia = darkMediaOf(TEMPLATE);
const darkForced = darkForcedOf(TEMPLATE);

test('every light token has a dark counterpart', () => {
  assert.deepStrictEqual(themeProblems(TEMPLATE), []);
  assert.ok(tokensIn(lightCss).size > 10);
  assert.deepStrictEqual(hexOf(darkMedia), hexOf(darkForced), 'the two dark blocks must match');
  assert.match(TEMPLATE, /html\[data-theme="light"\]/);
});

test('a colour token added to the fonts :root block is caught', () => {
  const mutated = TEMPLATE.replace('--font-display:', '--tint: #ff00ff;\n  --font-display:');
  assert.notStrictEqual(mutated, TEMPLATE);
  const p = themeProblems(mutated);
  assert.ok(p.some((x) => /--tint has no dark value/.test(x)), p.join('\n') || '(none)');
  assert.ok(p.some((x) => /colour value sits in the typography/.test(x)), p.join('\n') || '(none)');
});

test('ink and muted text keep 4.5:1 on every surface, light and dark', () => {
  const lum = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  for (const [name, css] of [['light', lightCss], ['dark', darkMedia]]) {
    const t = hexOf(css);
    for (const fg of ['--ink', '--muted']) for (const bg of ['--paper', '--surface', '--code-bg']) {
      assert.ok(ratio(t[fg], t[bg]) >= 4.5, `${name} ${fg} on ${bg}: ${ratio(t[fg], t[bg]).toFixed(2)}`);
    }
  }
});

test('theme switch: Light / System / Dark, System by default, storage in try/catch', () => {
  const labels = [...TEMPLATE.matchAll(/<button\b[^>]*\bdata-theme-choice="(\w+)"[^>]*>([^<]*)<\/button>/g)].map((m) => [m[1], m[2]]);
  assert.deepStrictEqual(labels, [['light', 'Light'], ['system', 'System'], ['dark', 'Dark']]);
  assert.match(TEMPLATE, /data-theme-choice="system"[^>]*aria-pressed="true"/);
  assert.match(TEMPLATE, /try \{[^}]*localStorage\.getItem\('explain-diff:theme'\)[^}]*\} catch/);
  assert.match(TEMPLATE, /try \{[^}]*localStorage\.setItem\(KEY[^}]*\} catch/);
});

test('title: missing, or carrying an explanation', () => {
  expectProblem(PAGE.replace(/<title>[^<]*<\/title>/, ''), /no <title>/);
  expectProblem(PAGE.replace(/<title>[^<]*<\/title>/, '<title>PR 52: an explainer</title>'), /carries an explanation; .*hero's answer/);
  assert.doesNotMatch(problemsOf(PAGE.replace(/<title>[^<]*<\/title>/, '<title>PR 52: an explainer</title>')).join('\n'), /publish/);
});

test('quiz: one correct option, a why on each, a real section', () => {
  expectProblem(withQuiz(PAGE, (q) => { q.questions[0].options[0].correct = true; }), /2 correct options/);
  expectProblem(withQuiz(PAGE, (q) => { q.questions[1].options.forEach((o) => { o.correct = false; }); }), /0 correct options/);
  expectProblem(withQuiz(PAGE, (q) => { q.questions[0].options[2].why = ' '; }), /no "why"/);
  expectProblem(withQuiz(PAGE, (q) => { q.questions[0].section = 'nowhere'; }), /isn't an id on the page/);
  expectProblem(withQuiz(PAGE, (q) => { q.questions[0].options.splice(1, 2); }), /1 options/);
  expectProblem(withQuiz(PAGE, (q) => { q.questions[1].id = q.questions[0].id; }), /duplicate id/);
  expectProblem(withQuiz(PAGE, (q) => { q.questions[0].kind = 'trivia'; }), /kind must be/);
  expectProblem(withQuiz(PAGE, (q) => { q.questions.splice(2); }), /2 questions/);
});

test('quiz: the right answer moves around', () => {
  const page = withQuiz(PAGE, (q) => q.questions.forEach((x) => {
    const right = x.options.find((o) => o.correct);
    x.options = [right, ...x.options.filter((o) => o !== right)];
  }));
  expectProblem(page, /option 1 in every question/);
});

test('quiz: every change card is tested', () => {
  expectProblem(withQuiz(PAGE, (q) => { q.questions[2].section = 'change-hook'; }), /#change-uninstall has no question/);
});

test('quiz: broken JSON is reported, not thrown', () => {
  expectProblem(PAGE.replace(/(id="quiz-data"[^>]*>)/, '$1{'), /isn't valid JSON/);
});

test('visual: a diagram, and one in #how', () => {
  const noHowDiagram = PAGE.replace(/(<section id="how"[\s\S]*?)<figure class="diagram">[\s\S]*?<\/figure>/, '$1');
  expectProblem(noHowDiagram, /section#how has no diagram/);
  expectProblem(PAGE.replace(/<figure class="diagram">/g, '<figure>'), /no figure\.diagram/);
});

test('mermaid: a raw < is caught', () => {
  expectProblem(PAGE.replace('A[Bash call] --> B[runs]', 'A[Bash call] --> B[<runs>]'), /raw "<"/);
});

test('mermaid: blocks with no loader are caught, since they would show as raw text', () => {
  const bare = PAGE.replace(inlinedMermaid(PAGE), '');
  assert.notEqual(bare, PAGE, 'the built page carries the inlined runtime');
  expectProblem(bare, /^3 mermaid blocks but no mermaid loader.*share\.mjs mermaid/);
  // A page with no mermaid blocks needs no loader.
  const noBlocks = bare.replace(/<pre class="mermaid">[\s\S]*?<\/pre>/g, '<svg></svg>');
  assert.ok(!problemsOf(noBlocks).some((x) => /loader/.test(x)));
});

test('mermaid: the inlined runtime must be exactly what share.mjs writes', () => {
  const stale = /inlined mermaid runtime isn't what share\.mjs writes/;
  const loaderTag = /<script async src="[^"]*mermaid[^"]*"[^>]*><\/script>\n/;
  assert.match(PAGE, loaderTag);
  // Each half missing on its own, an older pin, and a loader without its hash.
  const broken = {
    'no loader tag': PAGE.replace(loaderTag, ''),
    'no runtime': PAGE.replace(/window\.mermaidRuntime = function[\s\S]*?\n};\n/, ''),
    'older pin': PAGE.replace(MERMAID.MERMAID_URL, MERMAID.MERMAID_URL.replace(/@[\d.]+\//, '@11.4.1/')),
    'no integrity': PAGE.replace(/ integrity="[^"]*"/, ''),
  };
  for (const [what, html] of Object.entries(broken)) {
    assert.notEqual(html, PAGE, what);
    expectProblem(html, stale);
  }
  // Without the browse skill there's no pin to compare with: the shape is checked.
  const shapeOf = (html) => check(html).problems.filter((x) => stale.test(x)).length;
  assert.equal(shapeOf(PAGE), 0);
  assert.equal(shapeOf(broken['no loader tag']), 1);
  assert.equal(shapeOf(broken['no runtime']), 1);
  assert.equal(shapeOf(broken['no integrity']), 1);
});

test('mermaid: a second copy loaded outside the inlined runtime is refused', () => {
  const stray = '<script src="https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.min.js"></script>';
  expectProblem(PAGE.replace('<script>', `${stray}<script>`), /loads mermaid outside the inlined runtime/);
  assert.deepStrictEqual(problemsOf(PAGE.replace('<script>', `<!-- ${stray} --><script>`)), []);
});

test('scripts: only allowlisted hosts', () => {
  expectProblem(PAGE.replace('<script>', '<script src="https://esm.sh/x.js"></script><script>'), /blocked in artifacts/);
  assert.deepStrictEqual(problemsOf(PAGE.replace('<script>', '<script src="https://cdnjs.cloudflare.com/ajax/libs/d3/7.9.0/d3.min.js"></script><script>')), []);
});

test('secrets copied from a diff are caught', () => {
  for (const s of ['AKIA' + 'ABCDEFGHIJKLMNOP', 'ghp_' + 'a'.repeat(36), 'sk-ant-' + 'b'.repeat(30), '-----BEGIN RSA PRIVATE KEY-----', 'API_KEY="' + 'c1'.repeat(10) + '"']) {
    expectProblem(PAGE.replace('<p class="lede">', `<p class="lede">${s} `), /replace the value with <redacted>/);
  }
});

test('the CLI exits 0 on a finished page, 1 with problems, 2 on bad usage', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'explain-diff-'));
  try {
    const good = path.join(dir, 'good.html'); writeFileSync(good, PAGE);
    const bad = path.join(dir, 'bad.html'); writeFileSync(bad, build('teach-me', { placeholders: true }));
    const run = (...a) => spawnSync(process.execPath, [path.join(SKILL, 'scripts', 'check-page.mjs'), ...a], { encoding: 'utf8' });
    const ok = run(good);
    assert.strictEqual(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /^ok: 3 questions, 2 changes, 2 diagrams/);
    const no = run(bad);
    assert.strictEqual(no.status, 1);
    assert.match(no.stdout, /data-placeholder/);
    assert.strictEqual(run().status, 2);
    assert.strictEqual(run(path.join(dir, 'missing.html')).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
