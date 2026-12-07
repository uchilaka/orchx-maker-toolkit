// Tests spawn-tab.sh against a stub `herdr` on PATH, so nothing opens a real
// tab. The stub logs each call as one JSON line and answers from STUB_* env
// vars. Runs under /bin/bash to hold the script to macOS's stock bash 3.2.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'spawn-tab.sh');

const STUB = `#!/bin/bash
printf '%s\\n' "$(jq -cn '$ARGS.positional' --args -- "$@")" >> "$STUB_LOG"
case "$1 $2" in
  "agent list")
    if [ "$STUB_LIST" = fail ]; then echo 'socket error' >&2; exit 7; fi
    echo "{\\"result\\":{\\"agents\\":\${STUB_AGENTS:-[]}}}" ;;
  "tab list")
    if [ "$STUB_TABS_LIST" = fail ]; then echo 'socket error' >&2; exit 7; fi
    echo "{\\"result\\":{\\"tabs\\":\${STUB_TABS:-[]}}}" ;;
  "tab create") echo '{"result":{"tab":{"tab_id":"w9:t2"},"root_pane":{"pane_id":"w9:p2"}}}' ;;
  "pane split") echo '{"result":{"pane":{"pane_id":"w9:p3"}}}' ;;
  "pane rename") echo '{}' ;;
  "agent start")
    if [ "$STUB_START" = blocked ]; then
      echo '{"error":{"code":"agent_not_ready","message":"blocked during startup"}}'; exit 1
    elif [ -n "$STUB_BUSY" ] && [ "$(wc -l < "$STUB_LOG" | xargs)" -le "$STUB_BUSY" ]; then
      echo '{"error":{"code":"agent_pane_busy","message":"not an available shell"}}'; exit 1
    elif [ "$STUB_START" = fail ]; then
      echo '{"error":{"code":"pane_busy","message":"not at a prompt"}}'; exit 1
    fi
    echo '{"result":{}}' ;;
  "agent prompt")
    if [ "$STUB_PROMPT" = fail ]; then echo '{"error":{"code":"agent_prompt_stalled"}}'; exit 1; fi
    echo '{"result":{}}' ;;
  *) echo "unexpected: $*" >&2; exit 9 ;;
esac
`;

function run(args, env = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'spawn-tab-')));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'herdr'), STUB);
  chmodSync(join(bin, 'herdr'), 0o755);
  const log = join(dir, 'calls.jsonl');
  const r = spawnSync('/bin/bash', [SCRIPT, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      PATH: `${bin}:/usr/bin:/bin:/opt/homebrew/bin`,
      HOME: dir,
      HERDR_ENV: '1',
      HERDR_WORKSPACE_ID: 'w9',
      STUB_LOG: log,
      ...env,
    },
  });
  const calls = existsSync(log)
    ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l))
    : [];
  return { code: r.status, out: r.stdout, err: r.stderr, calls, dir };
}

const sub = (calls, a, b) => calls.filter(c => c[0] === a && c[1] === b);

test('opens a tab, starts claude in its root pane, then sends the prompt', () => {
  const r = run(['--label', 'Explainer F2 check', '--prompt', '/explain-diff expert --html 48', '--', '--model', 'sonnet']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(sub(r.calls, 'tab', 'create')[0],
    ['tab', 'create', '--workspace', 'w9', '--cwd', r.dir, '--no-focus', '--label', 'Explainer F2 check']);
  assert.deepEqual(sub(r.calls, 'agent', 'start')[0],
    ['agent', 'start', 'explainer-f2-check', '--kind', 'claude', '--pane', 'w9:p2', '--', '--model', 'sonnet']);
  assert.deepEqual(sub(r.calls, 'agent', 'prompt')[0].slice(0, 4),
    ['agent', 'prompt', 'explainer-f2-check', '/explain-diff expert --html 48']);
  assert.match(r.out, /started claude as "explainer-f2-check" in herdr pane w9:p2/);
});

test('--focus switches to the new tab', () => {
  const r = run(['--focus', '--label', 'Look']);
  assert.equal(r.code, 0, r.err);
  assert.ok(sub(r.calls, 'tab', 'create')[0].includes('--focus'));
});

test('--split makes a sibling pane and labels it instead of opening a tab', () => {
  const r = run(['--split', 'down', '--label', 'Side job']);
  assert.equal(r.code, 0, r.err);
  assert.equal(sub(r.calls, 'tab', 'create').length, 0);
  assert.deepEqual(sub(r.calls, 'pane', 'split')[0].slice(0, 5), ['pane', 'split', '--current', '--direction', 'down']);
  assert.deepEqual(sub(r.calls, 'pane', 'rename')[0], ['pane', 'rename', 'w9:p3', 'Side job']);
  assert.equal(sub(r.calls, 'agent', 'start')[0][6], 'w9:p3');
});

test('no claude args and no prompt: starts bare claude and sends nothing', () => {
  const r = run(['--label', 'Plain']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(sub(r.calls, 'agent', 'start')[0], ['agent', 'start', 'plain', '--kind', 'claude', '--pane', 'w9:p2']);
  assert.equal(sub(r.calls, 'agent', 'prompt').length, 0);
});

test('a live agent with the same name gets the next free suffix', () => {
  const r = run(['--label', 'Review'], { STUB_AGENTS: '[{"name":"review"},{"name":"review-2"},{"name":null}]' });
  assert.equal(r.code, 0, r.err);
  assert.equal(sub(r.calls, 'agent', 'start')[0][2], 'review-3');
});

test('a label with no letters falls back to the agent name "claude"', () => {
  const r = run(['--label', '123 !!']);
  assert.equal(r.code, 0, r.err);
  assert.equal(sub(r.calls, 'agent', 'start')[0][2], 'claude');
});

test('a startup question exits 4 and does not send the prompt', () => {
  const r = run(['--label', 'Trust me', '--prompt', 'hello'], { STUB_START: 'blocked' });
  assert.equal(r.code, 4);
  assert.match(r.err, /waiting on a startup question/);
  assert.equal(sub(r.calls, 'agent', 'prompt').length, 0);
});

test("any other start failure exits 1 with herdr's error", () => {
  const r = run(['--prompt', 'hello'], { STUB_START: 'fail' });
  assert.equal(r.code, 1);
  assert.match(r.err, /pane_busy/);
  assert.equal(sub(r.calls, 'agent', 'prompt').length, 0);
});

test('outside any supported terminal: exit 3, no herdr calls', () => {
  const r = run(['--label', 'x'], { HERDR_ENV: '' });
  assert.equal(r.code, 3);
  assert.match(r.err, /supported: herdr/);
  assert.equal(r.calls.length, 0);
});

test('an unknown forced backend is treated as unsupported', () => {
  const r = run([], { SPAWN_TAB_BACKEND: 'wezterm' });
  assert.equal(r.code, 3);
  assert.equal(r.calls.length, 0);
});

test('usage errors exit 2 before creating anything', () => {
  for (const args of [['--split', 'sideways'], ['--cwd', '/no/such/dir'], ['--label'], ['--bogus'], ['--name', 'Bad Name']]) {
    const r = run(args);
    assert.equal(r.code, 2, `${args.join(' ')}: ${r.err}`);
    assert.equal(sub(r.calls, 'tab', 'create').length + sub(r.calls, 'pane', 'split').length, 0, args.join(' '));
  }
});

test('--dry-run prints the commands and changes nothing', () => {
  const r = run(['--dry-run', '--label', 'Dry', '--prompt', 'p']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /dry-run: herdr tab create/);
  assert.match(r.out, /dry-run: herdr agent start dry --kind claude --pane PANE/);
  assert.match(r.out, /dry-run: herdr agent prompt dry p/);
  assert.deepEqual(r.calls.map(c => c.slice(0, 2).join(' ')), ['agent list', 'tab list']);
});

test('control characters are stripped from the label', () => {
  const r = run(['--label', 'Bad\u001b]0;pwn\u0007Label']);
  assert.equal(r.code, 0, r.err);
  const create = sub(r.calls, 'tab', 'create')[0];
  assert.equal(create[create.length - 1], 'Bad]0;pwnLabel');
});

test('a forced backend name that is a path is refused, not sourced', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'spawn-tab-evil-')));
  const marker = join(dir, 'sourced');
  writeFileSync(join(dir, 'evil.sh'), `touch '${marker}'\nbackend_spawn() { exit 0; }\n`);
  const backends = join(dirname(SCRIPT), 'backends');
  const r = run([], { SPAWN_TAB_BACKEND: relative(backends, join(dir, 'evil')) });
  assert.equal(r.code, 3);
  assert.equal(existsSync(marker), false);
});

const TABS = '[{"tab_id":"w2:t7","label":"F2 Expert Page","agent_status":"working"},{"tab_id":"w2:t8","label":null}]';

test('a tab already open with the same label (any case) exits 5 and opens nothing', () => {
  const r = run(['--label', 'F2 expert page', '--prompt', '/explain-diff expert --html 48'], { STUB_TABS: TABS });
  assert.equal(r.code, 5);
  assert.match(r.err, /already open \(w2:t7, working\).*herdr tab focus w2:t7/);
  assert.equal(sub(r.calls, 'tab', 'create').length + sub(r.calls, 'agent', 'start').length + sub(r.calls, 'agent', 'prompt').length, 0);
});

test('--force opens a second tab despite the same label', () => {
  const r = run(['--force', '--label', 'F2 expert page'], { STUB_TABS: TABS, STUB_AGENTS: '[{"name":"f2-expert-page"}]' });
  assert.equal(r.code, 0, r.err);
  assert.equal(sub(r.calls, 'tab', 'list').length, 0);
  assert.equal(sub(r.calls, 'agent', 'start')[0][2], 'f2-expert-page-2');
});

test('a different label, or no label, is not a duplicate', () => {
  assert.equal(run(['--label', 'F2 expert page v2'], { STUB_TABS: TABS }).code, 0);
  const bare = run([], { STUB_TABS: TABS });
  assert.equal(bare.code, 0, bare.err);
  assert.equal(sub(bare.calls, 'tab', 'list').length, 0);
});

test('--dry-run still reports a duplicate', () => {
  const r = run(['--dry-run', '--label', 'f2 EXPERT page'], { STUB_TABS: TABS });
  assert.equal(r.code, 5);
  assert.doesNotMatch(r.out, /dry-run:/);
});

test('a failing agent list exits 1 and says so, before opening anything', () => {
  const r = run(['--label', 'X'], { STUB_LIST: 'fail' });
  assert.equal(r.code, 1);
  assert.match(r.err, /herdr agent list failed: socket error/);
  assert.equal(sub(r.calls, 'tab', 'create').length, 0);
});

test('a failing tab list exits 1 and says so, before opening anything', () => {
  const r = run(['--label', 'X'], { STUB_TABS_LIST: 'fail' });
  assert.equal(r.code, 1);
  assert.match(r.err, /herdr tab list failed: socket error/);
  assert.equal(sub(r.calls, 'tab', 'create').length, 0);
});

test('a prompt that does not land exits 1 and points at the session', () => {
  const r = run(['--label', 'P', '--prompt', 'hello'], { STUB_PROMPT: 'fail' });
  assert.equal(r.code, 1);
  assert.match(r.err, /started p in w9:p2, but the prompt may not have landed/);
});

// The stub answers agent_pane_busy while its call log has at most STUB_BUSY
// lines: agent list, tab list and tab create come first, so 4 means one busy
// answer, then a start.
test('a shell still loading (agent_pane_busy) is retried until claude starts', () => {
  const r = run(['--label', 'Slow shell'], { STUB_BUSY: '4' });
  assert.equal(r.code, 0, r.err);
  assert.equal(sub(r.calls, 'agent', 'start').length, 2);
});

test('a pane that stays busy gives up after SPAWN_TAB_BUSY_WAIT and exits 1', () => {
  const r = run(['--label', 'Stuck', '--prompt', 'p'], { STUB_BUSY: '999', SPAWN_TAB_BUSY_WAIT: '1' });
  assert.equal(r.code, 1);
  assert.match(r.err, /agent_pane_busy/);
  assert.equal(sub(r.calls, 'agent', 'start').length, 3);
  assert.equal(sub(r.calls, 'agent', 'prompt').length, 0);
});
