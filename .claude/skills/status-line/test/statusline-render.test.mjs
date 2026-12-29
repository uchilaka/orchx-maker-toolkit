// What the status line says and how it fits the terminal. The snapshot it writes is covered
// by statusline.test.mjs. Rows are compared with their colors stripped, and colors on their own.
import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { lineEnv, NOW, tmpRoot, writeJson } from './helpers.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'statusline.sh');
const SID = '11111111-2222-3333-4444-555555555555';
const HOUR = 3600;
const w = (used_percentage, resets_at) => ({ used_percentage, resets_at });
// 08:00 UTC on a Friday, 3h into the 5h window and 3 days into the 7d one.
const LIMITS = { five_hour: w(19, NOW + 2 * HOUR), seven_day: w(41, NOW + 96 * HOUR) };
const ticket = (id, status, extra = {}) => ({ id, title: 't', status, ...extra });
const active = (tickets, extra = {}) => ({ id: 'run-20270115-070000', active: true, heartbeatAt: NOW, tickets, ...extra });
const ended = (tickets, extra = {}) => active(tickets, { active: false, stoppedAt: NOW - HOUR, ...extra });

function render({ limits = LIMITS, ctx = 34, cols = 120, rc = true, run, snap, config, payload = {} } = {}) {
  const root = tmpRoot('abw-render-');
  const env = { ...lineEnv(root), TZ: 'UTC', COLUMNS: String(cols), ABW_STATUSLINE_FOREGROUND: '1' };
  if (rc !== null) writeJson(path.join(env.HOME, '.claude/sessions/1.json'), { sessionId: SID, ...(rc ? { bridgeSessionId: 'b' } : {}) });
  if (run !== undefined) writeJson(path.join(env.ABW_STATE_DIR, 'run.json'), run);
  if (snap !== undefined) writeJson(path.join(env.HOME, '.claude/state/statusline/rate-limits.json'), snap);
  if (config !== undefined) writeJson(env.ABW_CONFIG, config);
  const r = spawnSync('bash', [SCRIPT], {
    input: JSON.stringify({
      session_id: SID, model: { display_name: 'Opus 5.6' }, context_window: { used_percentage: ctx },
      ...(limits ? { rate_limits: limits } : {}), ...payload,
    }),
    encoding: 'utf8',
    env,
  });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stderr, '');
  return r.stdout.replace(/\n$/, '');
}
const plain = (s) => s.replace(/\x1b\[\d+m/g, '');
const line = (opts) => plain(render(opts));
const colors = (s) => [...s.matchAll(/\x1b\[(\d+)m([^\x1b]*)/g)].filter((m) => m[1] !== '0').map((m) => [m[1], m[2]]);
const five = (used, resetsIn = 2 * HOUR) => ({ ...LIMITS, five_hour: w(used, NOW + resetsIn) });
const meter = (opts) => line(opts).match(/5h ([━─┃╋]+) /)?.[1];

test('at rest: every segment, and no warning color', () => {
  const out = render({ cols: 120 });
  assert.strictEqual(plain(out), 'Opus 5.6 · ctx 34% · 5h ━━────┃─── 19% ↻10:00 · 7d ━━━━╋───── 41% ↻Tue · RC on');
  assert.deepStrictEqual([...new Set(colors(out).map(([c]) => c))].sort(), ['32', '90'], 'only RC on and the unused rules');
});

test('meter: never full below 100%, never empty above 0%, and no shade blocks', () => {
  // iTerm2 draws the shade block U+2591 as a solid band, so 1% used to look full.
  assert.strictEqual(meter({ limits: five(0) }), '──────┃───');
  assert.strictEqual(meter({ limits: five(1) }), '━─────┃───');
  assert.strictEqual(meter({ limits: five(11) }), '━━────┃───');
  assert.strictEqual(meter({ limits: five(99.5) }), '━━━━━━╋━━─');
  assert.strictEqual(meter({ limits: five(100) }), '━━━━━━╋━━━');
  assert.doesNotMatch(line(), /[░▒▓█]/);
});

test('meter: the tick follows the time, not the usage, and stays inside the meter', () => {
  assert.strictEqual(meter({ limits: five(30, 5 * HOUR) }), '╋━━───────');
  assert.strictEqual(meter({ limits: five(30, 2.5 * HOUR) }), '━━━──┃────');
  assert.strictEqual(meter({ limits: five(30, 60) }), '━━━──────┃');
  assert.strictEqual(meter({ limits: five(30, 9 * HOUR) }), '╋━━───────', 'a reset beyond the window clamps');
});

test('meter: use hidden behind the tick still shows, as a cross', () => {
  // Seen in Rex and iTerm2: 7% used, 7% of the way into the 7d window, read as an unused meter.
  const seven_day = w(7, NOW + 156 * HOUR);
  assert.match(line({ limits: { ...LIMITS, seven_day } }), /7d ╋───────── 7% /);
  assert.match(line({ limits: { ...LIMITS, seven_day: w(0, NOW + 156 * HOUR) } }), /7d ┃───────── 0% /);
});

test('limits: a warning always carries its reason in words', () => {
  const said = (used) => {
    const out = render({ limits: five(used) });
    return [plain(out).match(/([^─━┃╋]+) ↻10:00/)[1].trim(), colors(out)[0]?.[0]];
  };
  assert.deepStrictEqual(said(74), ['74%', '90']);
  assert.deepStrictEqual(said(75), ['75% at cap', '33']);
  assert.deepStrictEqual(said(82), ['82% over cap', '33']);
  assert.deepStrictEqual(said(95), ['95% almost out', '31']);
  assert.deepStrictEqual(said(100), ['limit hit', '31']);
});

test('limits: the caps come from the worker config, and a bad one falls back to 75', () => {
  const at = (config) => line({ limits: five(60), config }).includes('over cap');
  assert.ok(at('usage_cap_5h: 50\n'));
  assert.ok(at('teams: [LAR]\n  usage_cap_5h : 50 # lower while I am travelling\r\n'));
  assert.ok(!at('usage_cap_7d: 50\n'), 'the other window');
  assert.ok(!at('# usage_cap_5h: 50\n'), 'a comment');
  for (const bad of ['usage_cap_5h: 0\n', 'usage_cap_5h: 101\n', 'usage_cap_5h: a[$(id)]\n', 'usage_cap_5h: 5.5\n']) {
    assert.ok(!at(bad), bad);
  }
});

test('limits: an idle session shows the newest shared reading, not its own old one', () => {
  const snap = { captured_at: NOW, rate_limits: five(64) };
  assert.match(line({ snap }), / 64% /);
  assert.match(line({ snap, limits: null }), / 64% /, 'before the first reply');
  assert.match(line({ snap: { rate_limits: five(12) } }), / 19% /, 'a higher own reading wins');
  assert.match(line({ snap: { rate_limits: five(12, 4 * HOUR) } }), / 12% ↻12:00/, 'a newer window wins');
});

test('limits: a window that has reset reads as open, one never seen as a dash', () => {
  assert.match(line({ limits: five(90, -60) }), /· 5h open ·/);
  assert.match(line({ limits: null }), /· 5h – · 7d – ·/);
});

test('context: warns from 80%, and says nothing before the first reply', () => {
  assert.match(line({ ctx: 79.9 }), /ctx 79% ·/);
  assert.match(line({ ctx: 80 }), /ctx 80% nearly full ·/);
  assert.doesNotMatch(line({ ctx: null }), /ctx/);
});

test('worker: each state of a run', () => {
  const says = (run, limits) => line({ run, limits }).match(/^abw ([^·]*) · /)?.[1];
  assert.strictEqual(says(active([ticket('LAR-412', 'running'), ticket('LAR-1', 'pr'), ticket('LAR-2', 'pr')])), 'LAR-412, 2 PRs');
  assert.strictEqual(says(active([ticket('LAR-1', 'running'), ticket('LAR-2', 'running')])), 'LAR-1 +1');
  assert.strictEqual(says(active([ticket('LAR-1', 'queued')]), five(82)), 'waiting until 10:00');
  assert.strictEqual(says(active([ticket('LAR-1', 'queued')])), 'working');
  assert.strictEqual(says(active([ticket('LAR-1', 'handoff'), ticket('LAR-2', 'running')])), '1 needs you, LAR-2');
  assert.strictEqual(says(ended([ticket('LAR-1', 'handoff'), ticket('LAR-2', 'handoff'), ticket('LAR-3', 'pr')])), '2 need you, 1 PR');
  assert.strictEqual(says(ended([ticket('LAR-1', 'capped')])), '1 to resume');
  assert.strictEqual(says(ended([ticket('LAR-1', 'pr')])), 'done, 1 PR');
});

test('worker: a heartbeat over 10 minutes old is a stopped run, as in the session-start report', () => {
  const run = (age) => active([ticket('LAR-1', 'running')], { heartbeatAt: NOW - age });
  assert.match(line({ run: run(600) }), /^abw LAR-1 ·/);
  const out = render({ run: run(601) });
  assert.match(plain(out), /^abw stopped, resume it ·/);
  assert.deepStrictEqual(colors(out)[0], ['31', 'abw stopped, resume it']);
});

test('worker: says nothing without a run, once closed out, or 12 hours after it finished', () => {
  for (const run of [undefined, ended([ticket('LAR-1', 'handoff', { acknowledged: true })]),
    ended([ticket('LAR-1', 'pr')], { stoppedAt: NOW - 12 * HOUR }), ended([ticket('LAR-1', 'queued')])]) {
    assert.doesNotMatch(line({ run }), /abw/);
  }
});

test('worker: the PRs a run opened are news for 12 hours, a hand-off until it is answered', () => {
  const tickets = [ticket('LAR-1', 'handoff'), ticket('LAR-2', 'pr')];
  const says = (age) => line({ run: ended(tickets, { stoppedAt: NOW - age }) }).match(/^abw ([^·]*) · /)[1];
  assert.strictEqual(says(12 * HOUR - 1), '1 needs you, 1 PR');
  assert.strictEqual(says(12 * HOUR), '1 needs you');
  const capped = ended([ticket('LAR-1', 'capped'), ticket('LAR-2', 'pr')], { stoppedAt: NOW - 13 * HOUR });
  assert.match(line({ run: capped }), /^abw 1 to resume ·/);
});

test('worker: a corrupt or odd run file costs its segment, never the line', () => {
  for (const run of ['{broken', '[]', 'null', '{"active":true,"tickets":7}', '{"active":false,"tickets":[1,null]}']) {
    assert.match(line({ run }), /Opus 5\.6 · ctx 34% · 5h /, run);
  }
});

test('worker: a ticket id cannot put escape codes on the terminal', () => {
  const out = render({ run: active([ticket('\u001b]0;owned\u0007', 'running')]) });
  assert.match(plain(out), /^abw a ticket ·/);
  assert.ok(!out.includes('owned'));
});

test('worker: a run file larger than one argument may be still renders', () => {
  const many = Array.from({ length: 4000 }, (_, i) => ticket(`LAR-${i}`, 'queued', { reason: 'x'.repeat(60) }));
  assert.match(line({ run: active([ticket('LAR-9999', 'running'), ...many]) }), /^abw LAR-9999 ·/);
});

test('fit: never wider than COLUMNS - 4, at any width from 30 columns', () => {
  const runs = [undefined, active([ticket('LAR-412', 'running'), ticket('LAR-1', 'pr'), ticket('LAR-2', 'handoff')])];
  for (const run of runs) {
    for (const limits of [LIMITS, five(82), { five_hour: w(97, NOW + HOUR), seven_day: w(88, NOW + HOUR) }]) {
      for (const cols of [30, 36, 40, 50, 60, 70, 80, 90, 100, 140]) {
        const out = line({ run, limits, cols, ctx: 85 });
        assert.ok([...out].length <= cols - 4, `${cols}: ${[...out].length} ${out}`);
        assert.ok(out.length > 0, `${cols}: blank`);
        // Narrower than this, a worker that needs you can take the space a long warning would.
        if (cols >= 50) assert.match(out, /5h /, `${cols}: ${out}`);
      }
    }
  }
});

test('fit: meters go first, then the quietest facts', () => {
  const run = active([ticket('LAR-412', 'running'), ticket('LAR-1', 'pr'), ticket('LAR-2', 'pr')]);
  assert.strictEqual(line({ run, cols: 80 }), 'abw LAR-412, 2 PRs · Opus 5.6 · ctx 34% · 5h ━━────┃─── 19% ↻10:00 · RC on');
  assert.strictEqual(line({ run, cols: 60 }), 'abw LAR-412, 2 PRs · Opus 5.6 · ctx 34% · 5h 19% ↻10:00');
  assert.strictEqual(line({ run, cols: 40 }), 'abw LAR-412, 2 PRs · 5h 19% ↻10:00');
});

test('fit: a window over its cap keeps its place when space runs out', () => {
  const limits = { ...LIMITS, seven_day: w(88, NOW + 96 * HOUR) };
  assert.strictEqual(line({ limits, cols: 46 }), '5h 19% ↻10:00 · 7d 88% over cap ↻Tue');
});

test('fit: with no COLUMNS, or a bad one, nothing is dropped', () => {
  for (const cols of ['', 'a[$(id)]']) assert.match(line({ cols }), /RC on$/);
});
