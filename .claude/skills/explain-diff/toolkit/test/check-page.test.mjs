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

const SKILL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE = readFileSync(path.join(SKILL, 'assets', 'template.html'), 'utf8');
// The template with its example content accepted as real: a finished page.
const PAGE = TEMPLATE.replace(/ data-placeholder/g, '');

const quizOf = (html) => JSON.parse(html.match(/id="quiz-data">([\s\S]*?)<\/script>/)[1]);
const withQuiz = (html, edit) => {
  const q = quizOf(html); edit(q);
  return html.replace(/(id="quiz-data">)[\s\S]*?(<\/script>)/, (_, a, b) => `${a}\n${JSON.stringify(q, null, 2)}\n${b}`);
};
const problemsOf = (html) => check(html).problems;
const expectProblem = (html, re) => {
  const p = problemsOf(html);
  assert.ok(p.some((x) => re.test(x)), `expected a problem matching ${re}, got:\n${p.join('\n') || '(none)'}`);
};

test('the template itself is refused, and only for its placeholders', () => {
  const p = problemsOf(TEMPLATE);
  assert.deepStrictEqual(p, [p.find((x) => /data-placeholder/.test(x))]);
});

test('a finished page passes', () => {
  assert.deepStrictEqual(problemsOf(PAGE), []);
  assert.deepStrictEqual(check(PAGE).counts, { questions: 3, changes: 2, diagrams: 2 });
});

test('title: missing, or carrying an explanation', () => {
  expectProblem(PAGE.replace(/<title>[^<]*<\/title>/, ''), /no <title>/);
  expectProblem(PAGE.replace(/<title>[^<]*<\/title>/, '<title>PR 52: an explainer</title>'), /carries an explanation/);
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
  expectProblem(PAGE.replace(/(id="quiz-data">)/, '$1{'), /isn't valid JSON/);
});

test('visual: a diagram, and one in #how', () => {
  const noHowDiagram = PAGE.replace(/(<section id="how"[\s\S]*?)<figure class="diagram">[\s\S]*?<\/figure>/, '$1');
  expectProblem(noHowDiagram, /section#how has no diagram/);
  expectProblem(PAGE.replace(/<figure class="diagram">/g, '<figure>'), /no figure\.diagram/);
});

test('mermaid: a raw < is caught', () => {
  expectProblem(PAGE.replace('A[Bash call] --> B[runs]', 'A[Bash call] --> B[<runs>]'), /raw "<"/);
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
    const bad = path.join(dir, 'bad.html'); writeFileSync(bad, TEMPLATE);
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
