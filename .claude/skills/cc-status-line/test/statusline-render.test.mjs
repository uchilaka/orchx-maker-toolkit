// What the status line says and how it fits the terminal. The snapshot it writes is covered
// by statusline.test.mjs. Rows are compared with their colors stripped, and colors on their own.
import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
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
// What the 5h window says beside its meter, and the first color on the line.
const said = (used, opts) => {
  const out = render({ limits: five(used), ...opts });
  return [plain(out).match(/([^─━┃╋]+) ↻10:00/)[1].trim(), colors(out)[0]?.[0]];
};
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
  // 1 - 0.9 is a hair under 0.1, which used to draw the tick one cell early.
  assert.strictEqual(meter({ limits: five(0, 4.5 * HOUR) }), '─┃────────');
  assert.strictEqual(meter({ limits: five(30, 5.5 * HOUR) }), '╋━━───────', 'a clock a little behind clamps');
});

test('meter: use hidden behind the tick still shows, as a cross', () => {
  // Seen in Rex and iTerm2: 7% used, 7% of the way into the 7d window, read as an unused meter.
  const seven_day = w(7, NOW + 156 * HOUR);
  assert.match(line({ limits: { ...LIMITS, seven_day } }), /7d ╋───────── 7% /);
  assert.match(line({ limits: { ...LIMITS, seven_day: w(0, NOW + 156 * HOUR) } }), /7d ┃───────── 0% /);
});

test('limits: with the worker here, a warning names its cap in words', () => {
  assert.deepStrictEqual(said(74, { config: '' }), ['74%', '90']);
  assert.deepStrictEqual(said(75, { config: '' }), ['75% at cap', '33']);
  assert.deepStrictEqual(said(82, { config: '' }), ['82% over cap', '33']);
  assert.deepStrictEqual(said(95, { config: '' }), ['95% almost out', '31']);
  assert.deepStrictEqual(said(100, { config: '' }), ['limit hit', '31']);
});

test('limits: without the worker, warnings start at 90% and never mention a cap', () => {
  assert.deepStrictEqual(said(75), ['75%', '90']);
  assert.deepStrictEqual(said(89.9), ['89%', '90']);
  assert.deepStrictEqual(said(90), ['90% running low', '33']);
  assert.deepStrictEqual(said(95), ['95% almost out', '31']);
  assert.deepStrictEqual(said(100), ['limit hit', '31']);
});

test('limits: a run file alone also means the worker is here', () => {
  assert.match(line({ limits: five(82), run: ended([]) }), /82% over cap/);
});

test('limits: the caps come from the worker config, and a bad one falls back to 75', () => {
  const at = (config) => line({ limits: five(60), config }).includes('over cap');
  assert.ok(at('usage_cap_5h: 50\n'));
  assert.ok(at('teams: [LAR]\n  usage_cap_5h : 50 # lower while I am travelling\r\n'));
  assert.ok(!at('usage_cap_7d: 50\n'), 'the other window');
  assert.ok(!at('# usage_cap_5h: 50\n'), 'a comment');
  for (const bad of ['usage_cap_5h: 0\n', 'usage_cap_5h: 101\n', 'usage_cap_5h: a[$(id)]\n', 'usage_cap_5h: 0.5\n', 'usage_cap_5h: 100.5\n', 'usage_cap_5h: 50.\n']) {
    assert.ok(!at(bad), bad);
  }
});

test('limits: a cap is read as the worker reads it, decimals and leading zeros included', () => {
  const at = (used, config) => line({ limits: five(used), config });
  assert.match(at(80, 'usage_cap_5h: 92.5\n'), / 80% ↻/);
  assert.match(at(92.4, 'usage_cap_5h: 92.5\n'), / 92% ↻/);
  assert.match(at(92.5, 'usage_cap_5h: 92.5\n'), / 92% at cap ↻/);
  assert.match(at(94, 'usage_cap_5h: 92.5\n'), / 94% over cap ↻/);
  assert.match(at(60, 'usage_cap_5h: 050\n'), / 60% over cap ↻/);
  assert.match(at(99.9, 'usage_cap_5h: 100.0\n'), / 99% almost out ↻/);
});

test('limits: the 7d window has its own cap, and none without the worker', () => {
  const at = (used, opts) => line({ limits: { ...LIMITS, seven_day: w(used, NOW + 96 * HOUR) }, ...opts });
  assert.match(at(60, { config: 'usage_cap_7d: 50\n' }), /7d .* 60% over cap/);
  assert.match(at(60, { config: 'usage_cap_5h: 50\n' }), /7d .* 60% ↻/);
  assert.match(at(76, { config: '' }), /7d .* 76% over cap/);
  assert.match(at(82), /7d .* 82% ↻/);
});

test('limits: an idle session shows the newest shared reading, not its own old one', () => {
  const snap = { captured_at: NOW, rate_limits: five(64) };
  assert.match(line({ snap }), / 64% /);
  assert.match(line({ snap, limits: null, ctx: null }), / 64% /, 'before the first reply');
  assert.match(line({ snap: { rate_limits: { ...LIMITS, seven_day: w(64, NOW + 96 * HOUR) } }, limits: null, ctx: null }), /7d .* 64% /, 'the 7d window too');
  assert.match(line({ snap, limits: { seven_day: LIMITS.seven_day } }), / 64% /, 'one window of its own is enough to trust the other');
  assert.match(line({ snap: { rate_limits: five(12) } }), / 19% /, 'a higher own reading wins');
  assert.match(line({ snap: { rate_limits: five(12, 4 * HOUR) } }), / 12% ↻12:00/, 'a newer window wins');
});

test('limits: a window that has reset reads as open, one never seen as a dash', () => {
  assert.match(line({ limits: five(90, -60) }), /· 5h open ·/);
  assert.match(line({ limits: null, ctx: null }), /· 5h – · 7d – ·/);
});

test('limits: a reply with no reading hides the window, since none is coming (API key, Bedrock)', () => {
  assert.strictEqual(line({ limits: null }), 'Opus 5.6 · ctx 34% · RC on');
  assert.strictEqual(line({ limits: null, ctx: null, payload: { cost: { total_api_duration_ms: 900 } } }), 'Opus 5.6 · RC on',
    'context is empty again after /compact, but there was a reply');
  assert.strictEqual(line({ limits: null, ctx: null, payload: { cost: { total_api_duration_ms: 0 } } }), 'Opus 5.6 · 5h – · 7d – · RC on');
  assert.doesNotMatch(line({ limits: { five_hour: LIMITS.five_hour } }), /7d/, 'each window on its own');
  for (const cols of [10, 20, 30]) assert.strictEqual(line({ limits: null, cols, rc: null }).split(' · ')[0], 'Opus 5.6', `${cols}`);
});

test('limits: after a reply with no window, a snapshot from another account is not shown', () => {
  for (const snap of [{ rate_limits: LIMITS }, { rate_limits: { five_hour: w(91, NOW - 1), seven_day: w(92, NOW - 1) } }]) {
    assert.strictEqual(line({ snap, limits: null }), 'Opus 5.6 · ctx 34% · RC on');
    assert.strictEqual(line({ snap, limits: { spend_limit: w(42, NOW + 48 * HOUR) } }), 'Opus 5.6 · ctx 34% · spend 42% ↻Sun · RC on');
  }
});

const spend = (used, extra = {}) => ({ spend_limit: { ...w(used, NOW + 48 * HOUR), ...extra } });

test('spend: a gateway spend limit shows with its reset, and in dollars when they are sent', () => {
  assert.strictEqual(line({ limits: spend(42.7) }), 'Opus 5.6 · ctx 34% · spend 42% ↻Sun · RC on');
  assert.match(line({ limits: spend(42, { used_usd: 21, limit_usd: 50, period: 'monthly' }) }), / spend 42% of \$50 ↻Sun /);
  assert.match(line({ limits: spend(42, { limit_usd: 12.5 }) }), / 42% of \$12\.5 /);
  assert.match(line({ limits: { ...LIMITS, ...spend(42) } }), / 5h .* 7d .* spend 42% /);
});

test('spend: a reset over 6 days away is a date, not a weekday that could be this week', () => {
  assert.match(line({ limits: { spend_limit: w(42, NOW + 17 * 24 * HOUR) } }), / ↻Feb 1 /);
  assert.match(line({ limits: { spend_limit: w(42, NOW + 5 * 24 * HOUR) } }), / ↻Wed /);
  assert.match(line({ limits: { spend_limit: w(42, NOW + 2 * HOUR) } }), / ↻10:00 /);
  assert.match(line({ limits: { ...LIMITS, seven_day: w(41, NOW + 2 * HOUR) } }), /7d .* 41% ↻10:00 /, 'and 7d on its last day is a time');
});

test('spend: warns like the other windows, never by the worker caps', () => {
  const spendSaid = (used, opts) => {
    const out = render({ limits: spend(used, { limit_usd: 50 }), ...opts });
    return [plain(out).match(/spend (.*?) ↻/)[1], colors(out)[0]];
  };
  assert.deepStrictEqual(spendSaid(82, { config: 'usage_cap_5h: 50\n' })[0], '82% of $50');
  assert.deepStrictEqual(spendSaid(91), ['91% of $50 running low', ['33', 'spend 91% of $50 running low']]);
  assert.deepStrictEqual(spendSaid(96)[0], '96% of $50 almost out');
  assert.deepStrictEqual(spendSaid(130), ['limit hit', ['31', 'spend limit hit']]);
});

test('spend: a reset, malformed or hostile limit shows nothing and keeps the line', () => {
  for (const bad of [w(42, NOW - 1), w('42', NOW + HOUR), w(42, null), {}, [], 7, 'x', null]) {
    assert.strictEqual(line({ limits: { spend_limit: bad } }), 'Opus 5.6 · ctx 34% · RC on', JSON.stringify(bad));
  }
  assert.match(line({ limits: spend(42, { limit_usd: '\u001b[31m' }) }), / spend 42% ↻Sun /);
});

test('standalone: an empty HOME, no worker and no ABW settings', () => {
  const HOME = tmpRoot('cc-status-line-bare-');
  const env = { PATH: process.env.PATH, HOME, TZ: 'UTC', LC_ALL: 'C' };
  const bare = (input) => {
    const r = spawnSync('/bin/bash', [SCRIPT], { input: JSON.stringify({ model: { display_name: 'Opus 5.6' }, ...input }), encoding: 'utf8', env });
    assert.deepStrictEqual([r.status, r.stderr], [0, '']);
    return plain(r.stdout.trim());
  };
  assert.strictEqual(bare({}), 'Opus 5.6 · 5h – · 7d –');
  assert.strictEqual(bare({ context_window: { used_percentage: 12 } }), 'Opus 5.6 · ctx 12%');
  // The real clock here, so the window is built from it.
  const rate_limits = { five_hour: w(82, Math.floor(Date.now() / 1000) + 3 * HOUR) };
  assert.match(bare({ context_window: { used_percentage: 12 }, rate_limits }), /^Opus 5\.6 · ctx 12% · 5h [━─┃╋]+ 82% ↻\d\d:\d\d$/);
});

test('limits: a reset no real window could have costs its segment, never the line', () => {
  // jq aborts outright on a date this far off, which used to blank every session's line.
  for (const resets_at of [NOW * 1000, 1e18, 1e300]) {
    const bad = { five_hour: w(5, resets_at), seven_day: w(5, resets_at), spend_limit: w(5, resets_at) };
    assert.strictEqual(line({ limits: bad }), 'Opus 5.6 · ctx 34% · RC on', `${resets_at}`);
    assert.match(line({ snap: { rate_limits: bad } }), / 19% .* 41% /, `${resets_at}`);
  }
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

test('worker: waits only while the 5h window is over the worker cap', () => {
  const says = (limits, config) => line({ run: active([ticket('LAR-1', 'queued')]), limits, config }).match(/^abw ([^·]*) · /)[1];
  assert.strictEqual(says(five(60), 'usage_cap_5h: 50\n'), 'waiting until 10:00');
  assert.strictEqual(says(five(80), 'usage_cap_5h: 90\n'), 'working');
  assert.strictEqual(says(five(90, -60)), 'working', 'that window has reset');
});

test('worker: a run with no heartbeat is stopped, and a hand-off is yellow', () => {
  assert.match(line({ run: active([], { heartbeatAt: undefined }) }), /^abw stopped, resume it ·/);
  assert.deepStrictEqual(colors(render({ run: active([ticket('LAR-1', 'handoff')]) }))[0], ['33', 'abw 1 needs you, working']);
  assert.deepStrictEqual(colors(render({ run: ended([ticket('LAR-1', 'handoff')]) }))[0], ['33', 'abw 1 needs you']);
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

test('worker: a ticket id with a newline cannot split the row', () => {
  assert.match(line({ run: active([ticket('LAR-1\n', 'running')]) }), /^abw a ticket · Opus/);
});

test('files: a FIFO where a file should be is skipped, not waited on', () => {
  const root = tmpRoot('cc-status-line-fifo-');
  const env = { ...lineEnv(root), ABW_STATUSLINE_FOREGROUND: '1' };
  const snap = path.join(env.HOME, '.claude/state/statusline/rate-limits.json');
  for (const f of [snap, path.join(env.ABW_STATE_DIR, 'run.json'), env.ABW_CONFIG]) {
    mkdirSync(path.dirname(f), { recursive: true });
    assert.strictEqual(spawnSync('mkfifo', [f]).status, 0);
  }
  const r = spawnSync('bash', [SCRIPT], { input: '{"model":{"display_name":"M"}}', encoding: 'utf8', env, timeout: 5000 });
  assert.strictEqual(r.error, undefined);
  assert.match(r.stdout, /^M · 5h/);
});

test('worker: a run file larger than one argument may be still renders', () => {
  const many = Array.from({ length: 4000 }, (_, i) => ticket(`LAR-${i}`, 'queued', { reason: 'x'.repeat(60) }));
  assert.match(line({ run: active([ticket('LAR-9999', 'running'), ...many]) }), /^abw LAR-9999 ·/);
});

test('fit: never wider than COLUMNS - 4, at any width from 30 columns', () => {
  const runs = [undefined, active([ticket('LAR-412', 'running'), ticket('LAR-1', 'pr'), ticket('LAR-2', 'handoff')])];
  for (const run of runs) {
    for (const limits of [LIMITS, five(82), { ...LIMITS, ...spend(91, { limit_usd: 50 }) }, { five_hour: w(97, NOW + HOUR), seven_day: w(88, NOW + HOUR) }]) {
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

test('fit: a fallback segment never gains a meter it has no room for', () => {
  const payload = { model: { display_name: 'A model with a very long name' }, cost: { total_api_duration_ms: 1 } };
  const limits = { five_hour: w(91, NOW + 2 * HOUR) };
  for (const cols of [12, 16, 20, 24]) {
    assert.strictEqual(line({ cols, ctx: null, rc: null, limits, payload }).split(' ↻')[0], '5h 91% running low', `${cols}`);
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
  assert.strictEqual(line({ limits, cols: 46, config: '' }), '5h 19% ↻10:00 · 7d 88% over cap ↻Tue');
});

test('fit: a nearly full context outranks the model, and a window that has reset is not promoted', () => {
  assert.strictEqual(line({ ctx: 85, cols: 44 }), 'ctx 85% nearly full · 5h 19% ↻10:00');
  assert.strictEqual(line({ ctx: 34, cols: 44 }), 'Opus 5.6 · ctx 34% · 5h 19% ↻10:00');
  const reset = { ...LIMITS, seven_day: w(95, NOW - 1) };
  assert.strictEqual(line({ limits: reset, cols: 30, config: '' }), 'Opus 5.6 · 5h 19% ↻10:00');
});

test('fit: with room for one meter, 5h gets it', () => {
  assert.strictEqual(line({ cols: 74 }), 'Opus 5.6 · ctx 34% · 5h ━━────┃─── 19% ↻10:00 · 7d 41% ↻Tue · RC on');
});

test('fit: with no COLUMNS, or a bad one, nothing is dropped', () => {
  for (const cols of ['', 'a[$(id)]']) assert.match(line({ cols }), /RC on$/);
});
