// The hook entry point, run the way Claude Code runs it: JSON on stdin, exit code and
// stdout/stderr out. Run from the repo root:
//   node --test '.claude/skills/link-refs-guard/test/*.test.mjs'
import { test, beforeEach } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(
  path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'link-refs-guard.mjs',
);

let dir; let repo; let env;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'link-refs-guard-'));
  repo = path.join(dir, 'repo');
  spawnSync('git', ['init', '-q', repo]);
  spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git']);
  const config = path.join(dir, 'config.yml');
  writeFileSync(config, [
    '# test config',
    'trackers:',
    '  LAR: https://linear.app/acme/issue/{id}',
    '  LWS:',
    'stop_max_blocks: 2',
    '',
  ].join('\n'));
  env = {
    ...process.env,
    LINK_REFS_GUARD_CONFIG: config,
    LINK_REFS_GUARD_STATE: path.join(dir, 'state'),
  };
});

function run(mode, input) {
  return spawnSync('node', [SCRIPT, mode], {
    input: typeof input === 'string' ? input : JSON.stringify(input), env, encoding: 'utf8',
  });
}
const bash = (command) => run('pre', {
  session_id: 's1', cwd: repo, tool_name: 'Bash', tool_input: { command },
});
const mcp = (tool_name, tool_input) => run('pre', {
  session_id: 's1', cwd: repo, tool_name, tool_input,
});

// --- PreToolUse: Bash ---------------------------------------------------------------

test('a Bash command that posts nothing is never scanned', () => {
  const r = bash('git log --grep "#32" && echo LAR-9');
  assert.strictEqual(r.status, 0, r.stderr);
});

test('gh pr comment with a bare PR number is blocked, naming the URL', () => {
  const r = bash('gh pr comment 40 --body "Fixed in #32."');
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /#32 → https:\/\/github\.com\/acme\/widgets\/pull\/32/);
});

test('gh pr create with linked refs passes, and its title is not scanned', () => {
  const r = bash(
    'gh pr create --title "LAR-9: fix it" --body "Closes [LAR-9](https://linear.app/acme/issue/LAR-9)"',
  );
  assert.strictEqual(r.status, 0, r.stderr);
});

test('a -t glued to a word in the body is not taken for the title flag', () => {
  const r = bash('gh pr comment 1 --body "use the fix-t #3"');
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /#3/);
});

test('the short -t title flag is not scanned', () => {
  const r = bash('gh pr create -t "LAR-9: fix it" --body ok');
  assert.strictEqual(r.status, 0, r.stderr);
});

test('a gh api title field quoted as a whole is not scanned', () => {
  const r = bash("gh api -f 'title=Fix LAR-9' -f body=ok repos/acme/widgets/issues");
  assert.strictEqual(r.status, 0, r.stderr);
});

test('a single-quoted title with an escaped apostrophe is not scanned', () => {
  const r = bash("gh pr create --title 'Don'\\''t break LAR-9' --body ok");
  assert.strictEqual(r.status, 0, r.stderr);
});

test('a heredoc body is scanned', () => {
  const r = bash("gh pr create --title 'x' --body \"$(cat <<'EOF'\nSee LAR-9\nEOF\n)\"");
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /LAR-9 → https:\/\/linear\.app\/acme\/issue\/LAR-9/);
});

test('a --body-file is read and scanned', () => {
  writeFileSync(path.join(repo, 'body.md'), 'Follow-up in LWS-12\n');
  const r = bash('gh pr edit 3 --body-file body.md');
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /LWS-12/);
});

test('a --body-file under ~ is read from the home directory', () => {
  env.HOME = dir;
  writeFileSync(path.join(dir, 'body.md'), 'Follow-up in LWS-12\n');
  const r = bash('gh pr edit 3 --body-file ~/body.md');
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /LWS-12/);
});

test('gh api with a -f body field is scanned', () => {
  const r = bash("gh api repos/acme/widgets/issues/3/comments -f body='same as #4'");
  assert.strictEqual(r.status, 2);
});

test('gh api reads are not scanned: they post nothing', () => {
  for (const command of [
    "gh api -X GET search/issues -f q='repo:acme/widgets LAR-9'",
    "gh api --method=GET search/issues -f q='#32'",
    `gh api repos/acme/widgets/pulls/32/comments --jq '.[] | select(.body | contains("#3"))'`,
    'gh api repos/acme/widgets/issues/9 # LAR-9',
  ]) {
    assert.strictEqual(bash(command).status, 0, command);
  }
});

test('gh api writes are scanned, however the method is spelled', () => {
  for (const command of [
    "gh api repos/acme/widgets/issues/3/comments -F body='same as #4'",
    "gh api repos/acme/widgets/issues/3/comments --raw-field body='same as #4'",
    "gh api -X PATCH repos/acme/widgets/issues/3 --field body='same as #4'",
    "gh api --method POST repos/acme/widgets/issues/3/comments -f body='same as #4'",
  ]) {
    assert.strictEqual(bash(command).status, 2, command);
  }
});

test('notion-publish-md.py reads its markdown argument', () => {
  writeFileSync(path.join(repo, 'doc.md'), '# Doc\n\nShipped in #61\n');
  const r = bash('python3 ~/.claude/scripts/notion-publish-md.py doc.md --page-id abc');
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /#61/);
});

// --- PreToolUse: MCP ----------------------------------------------------------------

test('Linear save_issue: a bare ref in the description blocks', () => {
  const r = mcp('mcp__linear__save_issue', { title: 'LAR-9 follow-up', description: 'see #3' });
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /#3/);
  assert.doesNotMatch(r.stderr, /LAR-9/); // the title is not markdown, so not scanned
});

test('Linear save_comment: an issue id field is not a reference', () => {
  const r = mcp('mcp__linear__save_comment', {
    issueId: 'LAR-9', body: 'Done in [#3](https://github.com/acme/widgets/pull/3)',
  });
  assert.strictEqual(r.status, 0, r.stderr);
});

test('Claude Docs batch: nested markdown is scanned', () => {
  const r = mcp('mcp__claude_ai_Claude_Docs__batch', {
    container: { kind: 'project', create: { name: 'LAR-9 notes', doc: { markdown: '# x\n\nLWS-12 is open' } } },
  });
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /LWS-12/);
  assert.doesNotMatch(r.stderr, /LAR-9/); // the name is not markdown, so not scanned
});

test('Claude Docs batch: a name beside clean markdown is not scanned', () => {
  const r = mcp('mcp__claude_ai_Claude_Docs__batch', {
    container: { kind: 'project', create: { name: 'LAR-9 notes', doc: { markdown: '# x\n\nAll linked.' } } },
  });
  assert.strictEqual(r.status, 0, r.stderr);
});

for (const key of ['body', 'content', 'description', 'markdown', 'text', 'patch', 'payload']) {
  test(`MCP: a bare ref under the markdown key "${key}" blocks`, () => {
    const r = mcp('mcp__linear__save_document', { title: 'x', [key]: 'see #3' });
    assert.strictEqual(r.status, 2);
    assert.match(r.stderr, /#3/);
  });
}

for (const key of ['title', 'name', 'issueId', 'summary']) {
  test(`MCP: a ref under the plain key "${key}" is left alone`, () => {
    const r = mcp('mcp__linear__save_document', { [key]: 'see #3' });
    assert.strictEqual(r.status, 0, r.stderr);
  });
}

// TODO(LAR-718): assert the fail-open contract itself (exit 1, "nothing was checked" on
// stderr), and cover an unknown mode, a corrupt transcript line and a missing origin.
test('input that is not JSON fails open, without blocking', () => {
  const r = run('pre', 'not json');
  assert.notStrictEqual(r.status, 2);
});

// --- Stop ---------------------------------------------------------------------------

// TODO(LAR-718): prove the retry counter is per session, that a session id like ../x
// stays inside the state dir, and that a corrupt counter file counts as zero.
let transcripts = 0;
function transcript(...entries) {
  const file = path.join(dir, `t${transcripts++}.jsonl`);
  writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return file;
}
const user = (text) => ({ type: 'user', message: { role: 'user', content: text } });
const toolResult = () => ({
  type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] },
});
const said = (text) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const toolUse = () => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: {} }] } });
const stop = (file) => run('stop', { session_id: 's1', cwd: repo, transcript_path: file, stop_hook_active: false });

test('Stop: a final reply with a bare ref is blocked with a reason', () => {
  const r = stop(transcript(user('status?'), said('Merged #61.')));
  assert.strictEqual(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.strictEqual(out.decision, 'block');
  assert.match(out.reason, /#61 → https:\/\/github\.com\/acme\/widgets\/pull\/61/);
});

test('Stop: only the final message counts, not text earlier in the turn', () => {
  const r = stop(transcript(
    user('go'), said('Looking at #61 first.'), toolUse(), toolResult(),
    said('Done: [#61](https://github.com/acme/widgets/pull/61) merged.'),
  ));
  assert.strictEqual(r.stdout.trim(), '');
});

test('Stop: a clean reply passes and writes no state', () => {
  const r = stop(transcript(user('hi'), said('Nothing to link here.')));
  assert.strictEqual(r.stdout.trim(), '');
  assert.deepStrictEqual(readdirSync(dir).includes('state') ? readdirSync(path.join(dir, 'state')) : [], []);
});

test('Stop: after stop_max_blocks blocks the reply goes through with a warning', () => {
  const file = transcript(user('status?'), said('Merged #61.'));
  assert.strictEqual(JSON.parse(stop(file).stdout).decision, 'block');
  assert.strictEqual(JSON.parse(stop(file).stdout).decision, 'block');
  const third = JSON.parse(stop(file).stdout);
  assert.strictEqual(third.decision, undefined);
  assert.match(third.systemMessage, /#61/);
  // The count resets, so the next bad reply is blocked again.
  assert.strictEqual(JSON.parse(stop(file).stdout).decision, 'block');
});

function setMaxBlocks(n) {
  writeFileSync(env.LINK_REFS_GUARD_CONFIG, `stop_max_blocks: ${n}\n`);
}

test('Stop: stop_max_blocks: 0 never blocks, it only warns', () => {
  setMaxBlocks(0);
  const out = JSON.parse(stop(transcript(user('status?'), said('Merged #61.'))).stdout);
  assert.strictEqual(out.decision, undefined);
  assert.match(out.systemMessage, /#61/);
});

test('Stop: stop_max_blocks: 1 blocks once, then warns', () => {
  setMaxBlocks(1);
  const file = transcript(user('status?'), said('Merged #61.'));
  assert.strictEqual(JSON.parse(stop(file).stdout).decision, 'block');
  assert.strictEqual(JSON.parse(stop(file).stdout).decision, undefined);
});

test('Stop: a clean reply resets the block count', () => {
  const bad = transcript(user('status?'), said('Merged #61.'));
  stop(bad);
  stop(transcript(user('ok'), said('All linked.')));
  assert.strictEqual(JSON.parse(stop(bad).stdout).decision, 'block');
  assert.strictEqual(JSON.parse(stop(bad).stdout).decision, 'block');
});

// last_assistant_message is what current Claude Code sends; the transcript is the
// fallback for versions that don't.
test('Stop: last_assistant_message is checked when there is no transcript', () => {
  const r = run('stop', { session_id: 's1', cwd: repo, last_assistant_message: 'Merged #61.' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(JSON.parse(r.stdout).decision, 'block');
});

test('Stop: last_assistant_message wins over the transcript', () => {
  const r = run('stop', {
    session_id: 's1',
    cwd: repo,
    last_assistant_message: 'All linked.',
    transcript_path: transcript(user('status?'), said('Merged #61.')),
  });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout.trim(), '');
});

test('Stop: a missing transcript fails open', () => {
  const r = stop(path.join(dir, 'nope.jsonl'));
  assert.strictEqual(r.stdout.trim(), '');
  assert.notStrictEqual(r.status, 2);
});

test('with no config file, ticket ids are not checked but PR numbers are', () => {
  env.LINK_REFS_GUARD_CONFIG = path.join(dir, 'missing.yml');
  assert.strictEqual(bash('gh pr comment 1 --body "LAR-9"').status, 0);
  assert.strictEqual(bash('gh pr comment 1 --body "#9"').status, 2);
});

test('a linear: block alone links its teams through the workspace', () => {
  const config = path.join(dir, 'linear.yml');
  writeFileSync(config, 'linear:\n  workspace: acme\n  teams: [LAR]\n');
  env.LINK_REFS_GUARD_CONFIG = config;
  const r = bash('gh pr comment 1 --body "See LAR-1"');
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /LAR-1 → https:\/\/linear\.app\/acme\/issue\/LAR-1/);
});
