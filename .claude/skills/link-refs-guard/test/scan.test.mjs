// The scanner that finds unlinked PR and ticket references. Run from the repo root:
//   node --test '.claude/skills/link-refs-guard/test/*.test.mjs'
//
// MUST_NOT_MATCH matters as much as MUST_MATCH: a guard that blocks a correct post
// trains everyone to switch it off.
import { test } from 'node:test';
import assert from 'node:assert';
import { findBareRefs } from '../lib/scan.mjs';

const CONFIG = {
  repo: 'acme/widgets',
  trackers: {
    LAR: 'https://linear.app/acme/issue/{id}',
    LWS: '',
  },
};
const refs = (text, config = CONFIG) => findBareRefs(text, config).map((r) => r.ref);

// TODO(LAR-716): the html-anchor mask, the / in the PR lookbehind and the ticket
// lookahead each survive removal; add the cases that pin them.
const MUST_MATCH = [
  ['bare PR number', 'Fixed in #32.', ['#32']],
  ['PR number at line start', '#7 is the one', ['#7']],
  ['PR number in parentheses', 'merged (#61) today', ['#61']],
  ['Linear id', 'Tracked in LAR-465.', ['LAR-465']],
  ['Linear id after colon', 'LAR-601: revert path', ['LAR-601']],
  ['second prefix with no url', 'see LWS-12', ['LWS-12']],
  ['several, deduplicated', '#3 and LAR-9, then #3 again', ['#3', 'LAR-9']],
  ['ref beside a link to something else', '[docs](https://x.dev) and #4', ['#4']],
  ['ref after a fenced block closes', '```\n#1\n```\nthen #2', ['#2']],
  ['bold ref', '**LAR-5** is done', ['LAR-5']],
  ['ref in a paragraph between two stray backticks', 'Press the ` key.\n\nMerged #61.\n\nThen run `ls`.', ['#61']],
  ['ref after a longer fence closes', '````\n```\n#1\n````\nthen #2', ['#2']],
  ['ref after an indented fence closes', '- a\n  ```\n  #1\n  ```\n- then #2', ['#2']],
  ['bracketed ref that is not a link', 'the [#7] item and [LAR-8] too', ['#7', 'LAR-8']],
  // A known false positive, kept on purpose (SKILL.md, "What counts as a bare reference").
  ['ordinal in prose', 'go with option #2', ['#2']],
];

const MUST_NOT_MATCH = [
  ['already linked PR', '[#32](https://github.com/acme/widgets/pull/32)'],
  ['already linked Linear id', '[LAR-465](https://linear.app/acme/issue/LAR-465)'],
  ['linked with other text', 'see [the fix for LAR-9 and #3](https://example.com/x)'],
  ['id inside a bare URL', 'https://linear.app/acme/issue/LAR-465/some-slug'],
  ['PR inside a bare URL fragment', 'https://github.com/acme/widgets/pull/32#issuecomment-1'],
  ['autolink', '<https://linear.app/acme/issue/LAR-5>'],
  ['html anchor', '<a href="https://x.dev">LAR-5</a>'],
  ['inline code', 'the branch `LAR-601/revert-path-eval` and `#12`'],
  ['double-backtick code', 'use ``gh pr view #32`` here'],
  ['a backtick inside double-backtick code', '``a ` #1`` done'],
  ['fenced code', '```bash\ngh pr view #32\necho LAR-1\n```'],
  ['tilde fence', '~~~\n#5\n~~~'],
  ['hex colour', 'color: #fff; border: #a0b1c2'],
  ['markdown heading', '## Heading\n### 3 things'],
  ['html entity', 'use &#123; here'],
  ['branch name with slash', 'on LAR-601/revert-path-eval'],
  ['path containing an id', 'see worktrees/LAR-601 for it'],
  ['file name with underscore', 'LAR-601_PR-61_slug.md'],
  ['cross-repo shorthand', 'acme/widgets#12'],
  ['word before hash', 'issue#12 and C#7'],
  ['unknown prefix', 'UTF-8, SHA-256, ISO-8601, PR-61'],
  ['prefix inside a longer word', 'XLAR-5 and LAR-5b'],
  ['lowercase prefix', 'lar-5'],
  ['empty', ''],
  ['a longer fence wrapping a shorter one', '````md\n```\n#1\n```\n````'],
  ['tilde fence indented in a list', '- step\n  ~~~\n  #2\n  ~~~'],
  ['reference-style link', 'Fixed in [#7][1] and [LAR-8][].\n\n[1]: https://github.com/acme/widgets/pull/7'],
  ['link definition', '[LAR-8]: https://linear.app/acme/issue/LAR-8'],
  ['brackets inside link text', '[see [x] LAR-5](https://a.b/c)'],
];

for (const [name, text, want] of MUST_MATCH) {
  test(`flags: ${name}`, () => assert.deepStrictEqual(refs(text), want));
}

for (const [name, text] of MUST_NOT_MATCH) {
  test(`ignores: ${name}`, () => assert.deepStrictEqual(refs(text), []));
}

test('suggests a GitHub URL for a PR number, naming both PR and issue paths', () => {
  const [r] = findBareRefs('#32', CONFIG);
  assert.strictEqual(r.kind, 'github');
  assert.strictEqual(r.url, 'https://github.com/acme/widgets/pull/32');
});

test('fills the tracker URL template for a ticket id', () => {
  const [r] = findBareRefs('LAR-9', CONFIG);
  assert.strictEqual(r.kind, 'ticket');
  assert.strictEqual(r.url, 'https://linear.app/acme/issue/LAR-9');
});

test('a prefix with no template still flags, with no URL', () => {
  const [r] = findBareRefs('LWS-12', CONFIG);
  assert.strictEqual(r.url, null);
});

test('with no repo known, a PR number still flags, with no URL', () => {
  const [r] = findBareRefs('#3', { ...CONFIG, repo: null });
  assert.strictEqual(r.url, null);
});

test('with no trackers configured, ticket ids are not checked', () => {
  assert.deepStrictEqual(refs('LAR-9 and #3', { repo: 'acme/widgets', trackers: {} }), ['#3']);
});

// The inline-code mask once backtracked over every start and run length: 8k backticks
// then 8k letters took 3 s, and 50k chars outran the hook's timeout, which lets the call
// through unchecked.
test('a long run of backticks is scanned in linear time', () => {
  const text = `${'`'.repeat(8000)}${'a'.repeat(8000)} #12`;
  const started = performance.now();
  assert.deepStrictEqual(refs(text), ['#12']);
  assert.ok(performance.now() - started < 500, 'took longer than 500 ms');
});
