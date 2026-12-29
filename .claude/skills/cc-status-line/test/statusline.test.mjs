import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { tmpRoot } from './helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(here, '..', 'scripts', 'statusline.sh');
const tmpHome = () => tmpRoot('abw-statusline-');
const stateDir = (home) => path.join(home, '.claude', 'state', 'statusline');
const stateFile = (home) => path.join(stateDir(home), 'rate-limits.json');
const payload = (rate_limits) => JSON.stringify({ model: { display_name: 'O' }, rate_limits });
// The snapshot is written by a detached subshell; ABW_STATUSLINE_FOREGROUND runs it inline so
// sequential assertions are deterministic. Tests of the detached path pass sync = false.
const run = (home, rate_limits, sync = true) =>
  spawnSync('bash', [SCRIPT], {
    input: payload(rate_limits),
    encoding: 'utf8',
    env: {
      ...process.env, HOME: home, COLUMNS: '', ABW_LOCK_WAIT_S: '1',
      ...(sync ? { ABW_STATUSLINE_FOREGROUND: '1' } : {}),
    },
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const leftovers = (home) => readdirSync(stateDir(home)).filter((f) => f !== 'rate-limits.json');
const settle = async (home, done) => {
  for (let i = 0; i < 200; i++) {
    if (done() && leftovers(home).length === 0) return;
    await sleep(50);
  }
};
const saved = (home) => JSON.parse(readFileSync(stateFile(home), 'utf8')).rate_limits;
// Resets are offsets from an hour ahead: only a window that is still open is worth saving.
const T0 = Math.floor(Date.now() / 1000) + 3600;
const w = (used_percentage, resets) => ({ used_percentage, resets_at: T0 + resets });

// Sequential runs share one state file; each step is [input, expected saved rate_limits].
test('merge: fresh, stale idle keeps higher, growth, new 5h window replaces, older ignored', () => {
  const home = tmpHome();
  const steps = [
    [{ five_hour: w(28, 100), seven_day: w(54, 900) }, { five_hour: w(28, 100), seven_day: w(54, 900) }],
    [{ seven_day: w(7, 900) }, { five_hour: w(28, 100), seven_day: w(54, 900) }],
    [{ five_hour: w(30, 100), seven_day: w(55, 900) }, { five_hour: w(30, 100), seven_day: w(55, 900) }],
    [{ five_hour: w(2, 200), seven_day: w(55, 900) }, { five_hour: w(2, 200), seven_day: w(55, 900) }],
    [{ five_hour: w(90, 50) }, { five_hour: w(2, 200), seven_day: w(55, 900) }],
  ];
  steps.forEach(([input, expected], i) => {
    const r = run(home, input);
    assert.strictEqual(r.status, 0, `step ${i + 1}: ${r.stderr}`);
    assert.deepStrictEqual(saved(home), expected, `step ${i + 1}`);
  });
});

test('no rate_limits: prints placeholder line and writes no file', () => {
  const home = tmpHome();
  const r = run(home, undefined);
  assert.strictEqual(r.stdout.trim(), 'O · 5h – · 7d –');
  assert.ok(!existsSync(stateFile(home)));
});

// The guard that stops the worker reads this file, so a reading no real window could have must
// not get in: the merge keeps the latest reset, and every true reading would lose to it.
test('a reset no real window could have is never saved, and a stored one heals', () => {
  const ms = { used_percentage: 5, resets_at: T0 * 1000 };
  const home = tmpHome();
  run(home, { five_hour: ms });
  assert.ok(!existsSync(stateFile(home)));
  for (const bad of [ms, w(5, 7 * 3600), { used_percentage: 5, resets_at: 1e18 }, { used_percentage: '5', resets_at: T0 }, 7]) {
    mkdirSync(stateDir(home), { recursive: true });
    writeFileSync(stateFile(home), JSON.stringify({ captured_at: 1, rate_limits: { five_hour: bad } }));
    const r = run(home, { five_hour: w(99, 0) });
    assert.match(r.stdout, /99%/, JSON.stringify(bad));
    assert.deepStrictEqual(saved(home), { five_hour: w(99, 0) }, JSON.stringify(bad));
  }
});

test('windows that have all reset write nothing: a fresh snapshot of them reads as not capped', () => {
  const home = tmpHome();
  run(home, { five_hour: w(90, -7200), seven_day: w(90, -7200) });
  assert.ok(!existsSync(stateFile(home)));
  run(home, { five_hour: w(90, -7200), seven_day: w(40, 0) });
  assert.strictEqual(saved(home).seven_day.used_percentage, 40, 'one open window is enough');
});

// A fresh snapshot with no window in it reads as "not capped" to the worker, so a gateway
// session that only has a spend limit must not write one.
test('a spend limit alone writes no snapshot, and never lands in one', () => {
  const home = tmpHome();
  run(home, { spend_limit: w(42, 900) });
  assert.ok(!existsSync(stateFile(home)));
  run(home, { five_hour: w(28, 100), spend_limit: w(42, 900) });
  assert.deepStrictEqual(saved(home), { five_hour: w(28, 100) });
});

test('20 parallel writers: valid JSON, max reading wins, no temp files left', async () => {
  const home = tmpHome();
  const readings = Array.from({ length: 20 }, (_, i) => 10 + i * 3);
  // A writer gives up after ~3s by design, and on a busy CI runner that can be the one
  // with the max. This test is about the merge, so let every writer get its turn.
  // In the foreground each writer has finished when it exits. Detached, one could still be
  // queued for the lock after the others looked done, and leave it there for the last assertion.
  const env = { ...process.env, HOME: home, ABW_LOCK_WAIT_S: '9', ABW_STATUSLINE_FOREGROUND: '1' };
  await Promise.all(readings.map((p) => new Promise((resolve, reject) => {
    const c = spawn('bash', [SCRIPT], { env, stdio: ['pipe', 'ignore', 'ignore'] });
    c.on('error', reject);
    c.on('close', resolve);
    c.stdin.end(payload({ five_hour: w(p, 500) }));
  })));
  const max = Math.max(...readings);
  const reached = () => existsSync(stateFile(home)) && saved(home).five_hour.used_percentage === max;
  await settle(home, reached);
  assert.strictEqual(saved(home).five_hour.used_percentage, max);
  assert.deepStrictEqual(readdirSync(stateDir(home)), ['rate-limits.json']);
});

const lockDir = (home) => `${stateFile(home)}.lock`;
const withLock = (home, ageSec) => {
  mkdirSync(stateDir(home), { recursive: true });
  mkdirSync(lockDir(home));
  const t = new Date(Date.now() - ageSec * 1000);
  utimesSync(lockDir(home), t, t);
};

test('render is not blocked by a fresh lock (returns within 500ms)', () => {
  const home = tmpHome();
  withLock(home, 0);
  const t0 = Date.now();
  const r = run(home, { five_hour: w(19, 500) }, false);
  assert.ok(Date.now() - t0 < 500, `took ${Date.now() - t0}ms`);
  assert.ok(r.stdout.includes('19%'));
});

test('a lock whose mtime is 60s old is broken and the write lands', async () => {
  const home = tmpHome();
  withLock(home, 60);
  run(home, { five_hour: w(19, 500) }, false);
  await settle(home, () => existsSync(stateFile(home)));
  assert.strictEqual(saved(home).five_hour.used_percentage, 19);
  assert.ok(!existsSync(lockDir(home)));
});

test('a fresh foreign lock is left in place and the write is skipped', async () => {
  const home = tmpHome();
  withLock(home, 0);
  run(home, { five_hour: w(19, 500) }, false);
  await sleep(2000); // longer than the ~1s wait (ABW_LOCK_WAIT_S)
  assert.ok(existsSync(lockDir(home)), 'foreign lock must survive');
  assert.ok(!existsSync(stateFile(home)), 'write must be skipped');
  assert.deepStrictEqual(leftovers(home), ['rate-limits.json.lock']);
});

test('a corrupt state file self-heals', () => {
  const home = tmpHome();
  mkdirSync(stateDir(home), { recursive: true });
  writeFileSync(stateFile(home), '{not json');
  run(home, { five_hour: w(19, 500) });
  assert.deepStrictEqual(saved(home), { five_hour: w(19, 500) });
  assert.deepStrictEqual(leftovers(home), []);
});

test('stale-lock break works with a GNU-style stat (-f is a junk report, -c %Y is the epoch)', async () => {
  const home = tmpHome();
  withLock(home, 60);
  const bin = tmpRoot('abw-stat-');
  const stub = path.join(bin, 'stat');
  writeFileSync(stub, [
    '#!/bin/bash',
    'if [ "$1" = "-c" ]; then exec /usr/bin/env stat_real_epoch "$3"; fi',
    'echo "  File: \\"$2\\"  ID: 0 Namelen: 255 Type: ext2/ext3"; exit 1',
  ].join('\n'));
  // The stub's "-c %Y" answers with the real mtime via a second helper on PATH. GNU form
  // first: GNU `stat -f` prints a filesystem report to stdout before failing, which would
  // pollute the captured epoch on Linux CI; BSD `stat -c` fails with stderr only.
  writeFileSync(path.join(bin, 'stat_real_epoch'),
    '#!/bin/bash\n/usr/bin/stat -c %Y "$1" 2>/dev/null || /usr/bin/stat -f %m "$1"\n');
  for (const f of ['stat', 'stat_real_epoch']) spawnSync('chmod', ['+x', path.join(bin, f)]);
  spawnSync('bash', [SCRIPT], {
    input: payload({ five_hour: w(19, 500) }),
    encoding: 'utf8',
    env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` },
  });
  await settle(home, () => existsSync(stateFile(home)));
  assert.strictEqual(saved(home).five_hour.used_percentage, 19);
});

test('an old lock that is a regular file cannot be removed: job gives up within 3s', () => {
  const home = tmpHome();
  mkdirSync(stateDir(home), { recursive: true });
  writeFileSync(lockDir(home), '');
  const t = new Date(Date.now() - 60_000);
  utimesSync(lockDir(home), t, t);
  const t0 = Date.now();
  const r = run(home, { five_hour: w(19, 500) }, true); // foreground, so the job's lifetime is observable
  assert.ok(r.error === undefined && r.status === 0, `did not exit cleanly: ${r.error}`);
  assert.ok(Date.now() - t0 < 3000, `took ${Date.now() - t0}ms`);
  assert.ok(!existsSync(stateFile(home)), 'write must be skipped');
});

// Live review SEC5: idle sessions re-send old cached readings on every tick. If each one freshened
// captured_at, a stale percentage would look current forever and the guard would never cap.
// captured_at is pinned to an old value by hand rather than waiting for the clock to move.
test('captured_at advances only when a reading changes', () => {
  const home = tmpHome();
  const before = Math.floor(Date.now() / 1000);
  run(home, { five_hour: w(28, 100), seven_day: w(54, 900) });
  const first = JSON.parse(readFileSync(stateFile(home), 'utf8'));
  assert.ok(first.captured_at >= before, 'no prev: captured_at is now');
  writeFileSync(stateFile(home), JSON.stringify({ ...first, captured_at: 1000 }));
  // The same reading again, and an older one the merge ignores: neither is news.
  run(home, { five_hour: w(28, 100), seven_day: w(54, 900) });
  assert.strictEqual(JSON.parse(readFileSync(stateFile(home), 'utf8')).captured_at, 1000);
  run(home, { five_hour: w(20, 100) });
  assert.strictEqual(JSON.parse(readFileSync(stateFile(home), 'utf8')).captured_at, 1000);
  // A higher reading, then a new window: each one advances it.
  run(home, { five_hour: w(29, 100) });
  const grown = JSON.parse(readFileSync(stateFile(home), 'utf8'));
  assert.ok(grown.captured_at >= before, 'changed used_percentage advances captured_at');
  writeFileSync(stateFile(home), JSON.stringify({ ...grown, captured_at: 1000 }));
  run(home, { seven_day: w(1, 2000) });
  assert.ok(JSON.parse(readFileSync(stateFile(home), 'utf8')).captured_at >= before,
    'changed resets_at advances captured_at');
});

// Live review SEC8: ABW_LOCK_WAIT_S went into $(( )), where bash expands a[$(cmd)] subscripts.
test('a hostile ABW_LOCK_WAIT_S runs nothing', () => {
  const home = tmpHome();
  withLock(home, 60); // a stale lock: the wait (and its arithmetic) runs, then the lock breaks
  const pwned = path.join(home, 'PWNED');
  const r = spawnSync('bash', [SCRIPT], {
    input: payload({ five_hour: w(19, 500) }),
    encoding: 'utf8',
    env: {
      ...process.env, HOME: home, ABW_STATUSLINE_FOREGROUND: '1',
      ABW_LOCK_WAIT_S: `a[$(touch ${pwned})]`,
    },
  });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(!existsSync(pwned), 'the payload in ABW_LOCK_WAIT_S must not run');
  assert.strictEqual(saved(home).five_hour.used_percentage, 19);
});

// Remote Control: the payload doesn't carry it, so the script reads the session's own
// file under ~/.claude/sessions. runRc writes this session's file as 2.json (or none when
// null) beside a connected neighbour and any other files given, and returns the rendered line.
const SID = '11111111-2222-3333-4444-555555555555';
const runRc = (sessionFile, session_id = SID, others = {}) => {
  const home = tmpHome();
  const dir = path.join(home, '.claude', 'sessions');
  mkdirSync(dir, { recursive: true });
  // A neighbour that is connected, to prove another session's state is never shown.
  writeFileSync(path.join(dir, '1.json'), JSON.stringify({ pid: 1, sessionId: 'other', bridgeSessionId: 'session_x' }));
  for (const [name, content] of Object.entries(others)) writeFileSync(path.join(dir, name), content);
  if (sessionFile !== null) writeFileSync(path.join(dir, '2.json'), sessionFile);
  const r = spawnSync('bash', [SCRIPT], {
    input: JSON.stringify({ model: { display_name: 'O' }, session_id }),
    encoding: 'utf8',
    env: { ...process.env, HOME: home, COLUMNS: '', ABW_STATUSLINE_FOREGROUND: '1' },
  });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout.trim();
};

test('remote control: on when this session has a bridge id, off when it has none', () => {
  const on = runRc(JSON.stringify({ pid: 2, sessionId: SID, bridgeSessionId: 'session_abc' }));
  assert.strictEqual(on, 'O · 5h – · 7d – · \x1b[32mRC on\x1b[0m');
  const off = runRc(JSON.stringify({ pid: 2, sessionId: SID }));
  assert.strictEqual(off, 'O · 5h – · 7d – · RC off');
  const nulled = runRc(JSON.stringify({ pid: 2, sessionId: SID, bridgeSessionId: null }));
  assert.strictEqual(nulled, 'O · 5h – · 7d – · RC off', 'a null bridge id reads as off');
});

test('remote control: a file that only mentions the id, sorting first, does not hide this session', () => {
  // 0.json sorts before 2.json and holds the id in another field. The lookup must
  // skip it and still find this session's own file.
  const decoy = JSON.stringify({ pid: 0, sessionId: 'decoy', parent: SID });
  const on = runRc(JSON.stringify({ pid: 2, sessionId: SID, bridgeSessionId: 'session_abc' }), SID, { '0.json': decoy });
  assert.strictEqual(on, 'O · 5h – · 7d – · \x1b[32mRC on\x1b[0m');
});

test('remote control: no segment when the state is unknown, and the bar still prints', () => {
  const bare = 'O · 5h – · 7d –';
  assert.strictEqual(runRc(null), bare, 'no file for this session');
  assert.strictEqual(runRc(`{"sessionId":"${SID}", broken`), bare, 'corrupt session file');
  assert.strictEqual(runRc(JSON.stringify({ sessionId: SID, bridgeSessionId: 'session_abc' }), null), bare, 'payload with no session id');
  // The id sits in the file, but as another field: not this session's file.
  assert.strictEqual(runRc(JSON.stringify({ sessionId: 'other', parent: SID, bridgeSessionId: 'session_abc' })), bare, 'id matched outside sessionId');
  // Valid JSON that isn't an object: the array one matches the lookup's sessionId
  // pair, so only jq's type check keeps it out.
  assert.strictEqual(runRc(JSON.stringify([{ sessionId: SID, bridgeSessionId: 'session_abc' }])), bare, 'array');
  assert.strictEqual(runRc(JSON.stringify(SID)), bare, 'bare string');
  assert.strictEqual(runRc('null'), bare, 'null');
});

// These pin the outcome: nothing runs and no other session's state shows. They can't
// prove the id pattern or grep's -F -- by themselves, since jq's equality check would
// reject a wrong file anyway.
test('remote control: a session_id with shell or glob characters shows no segment and runs nothing', () => {
  const home = tmpHome(); // only a place for the canary; runRc makes its own home
  const pwned = path.join(home, 'pwned');
  const out = runRc(JSON.stringify({ sessionId: SID, bridgeSessionId: 'session_abc' }), `$(touch ${pwned})*`);
  assert.strictEqual(out, 'O · 5h – · 7d –');
  assert.ok(!existsSync(pwned));
});

test('remote control: a session_id starting with "-" is matched as data, not read as a grep option', () => {
  const id = '-r-e-x';
  const out = runRc(JSON.stringify({ pid: 2, sessionId: id, bridgeSessionId: 'session_abc' }), id);
  assert.strictEqual(out, 'O · 5h – · 7d – · \x1b[32mRC on\x1b[0m');
});
