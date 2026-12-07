// install/hooks.json itself: the matchers and the shell pre-filter that decide whether
// the script ever runs. The other test files call the script directly, so without this
// one a wrong matcher would leave the guard inert with every test still passing.
// Run from the repo root:
//   node --test '.claude/skills/link-refs-guard/test/*.test.mjs'
import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { hooks } = JSON.parse(readFileSync(path.join(SKILL_DIR, 'install', 'hooks.json'), 'utf8'));
const [bashHook, mcpHook] = hooks.PreToolUse;

const dir = mkdtempSync(path.join(tmpdir(), 'link-refs-guard-hooks-'));
const env = {
  ...process.env,
  LINK_REFS_GUARD_CONFIG: path.join(dir, 'missing.yml'),
  LINK_REFS_GUARD_STATE: path.join(dir, 'state'),
};

// Runs a hook's command the way the installer writes it into settings.json: with
// {{SKILL_DIR}} filled in, through sh, with the tool call as JSON on stdin.
function runHook(hook, input, skillDir = SKILL_DIR) {
  const command = hook.hooks[0].command.replaceAll('{{SKILL_DIR}}', skillDir);
  return spawnSync('sh', ['-c', command], { input: JSON.stringify(input), env, encoding: 'utf8' });
}
const bashCall = (command) => ({ tool_name: 'Bash', cwd: dir, tool_input: { command } });

test('the Bash hook matches the Bash tool', () => {
  assert.strictEqual(bashHook.matcher, 'Bash');
});

test('the Bash hook blocks a gh post with a bare ref', () => {
  const r = runHook(bashHook, bashCall('gh pr comment 1 --body "see #9"'));
  assert.strictEqual(r.status, 2, r.stderr);
  assert.match(r.stderr, /#9/);
});

test('the Bash hook blocks a notion publish of a file with a bare ref', () => {
  // The file doesn't exist, so only the command text is scanned.
  const r = runHook(bashHook, bashCall('notion-publish-md.py nope.md --title x # see #9'));
  assert.strictEqual(r.status, 2, r.stderr);
});

// The pre-filter reads the JSON on stdin, where a tab in the command is the two
// characters \t, not whitespace.
test('the Bash hook blocks a gh post whose words are separated by a tab', () => {
  const r = runHook(bashHook, bashCall('gh\tpr comment 1 --body "see #9"'));
  assert.strictEqual(r.status, 2, r.stderr);
});

test('the Bash hook passes a gh post with no bare ref', () => {
  const r = runHook(bashHook, bashCall('gh pr comment 1 --body "all linked"'));
  assert.strictEqual(r.status, 0, r.stderr);
});

// With a skill dir that doesn't exist, node exits 1 if it starts at all. So exit 0
// proves the pre-filter skipped it, and exit 1 proves the filter let it through.
test('the pre-filter never starts node for a command that posts nothing', () => {
  const r = runHook(bashHook, bashCall('git log --grep "#32" && echo LAR-9'), '/nonexistent');
  assert.strictEqual(r.status, 0, r.stderr);
});

test('the pre-filter starts node for gh and notion-publish-md commands', () => {
  for (const command of ['gh pr view 3', 'python3 notion-publish-md.py doc.md']) {
    const r = runHook(bashHook, bashCall(command), '/nonexistent');
    assert.strictEqual(r.status, 1, command);
  }
});

// Claude Code matches a matcher against the whole tool name.
const mcpMatcher = new RegExp(`^(?:${mcpHook.matcher})$`);
const MUST_MATCH = [
  'mcp__linear__save_issue',
  'mcp__linear__save_comment',
  'mcp__linear__save_document',
  'mcp__linear__save_status_update',
  'mcp__linear__save_project',
  'mcp__linear__save_milestone',
  'mcp__linear__save_release',
  'mcp__linear__save_release_note',
  'mcp__claude_ai_Linear__save_issue',
  'mcp__claude_ai_Claude_Docs__batch',
  'mcp__claude_ai_Claude_Docs__create',
  'mcp__claude_ai_Claude_Docs__update',
];
const MUST_NOT_MATCH = [
  'Bash',
  'mcp__linear__list_issues',
  'mcp__linear__get_issue',
  'mcp__linear__save_issue_label', // a label has no markdown body
  'mcp__claude_ai_Claude_Docs__read',
  'mcp__claude_ai_Claude_Docs__delete',
];

for (const tool of MUST_MATCH) {
  test(`the MCP hook matches ${tool}`, () => assert.match(tool, mcpMatcher));
}
for (const tool of MUST_NOT_MATCH) {
  test(`the MCP hook ignores ${tool}`, () => assert.doesNotMatch(tool, mcpMatcher));
}

test('the MCP hook blocks a write with a bare ref in a markdown field', () => {
  const r = runHook(mcpHook, {
    tool_name: 'mcp__linear__save_comment', cwd: dir, tool_input: { issueId: 'X-1', body: 'see #9' },
  });
  assert.strictEqual(r.status, 2, r.stderr);
});

test('the Stop hook runs the script in stop mode and blocks a bare ref', () => {
  assert.strictEqual(hooks.Stop.length, 1);
  const r = runHook(hooks.Stop[0], { session_id: 'hooks-test', cwd: dir, last_assistant_message: 'Merged #61.' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(JSON.parse(r.stdout).decision, 'block');
});
