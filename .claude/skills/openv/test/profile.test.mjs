// openv profile add / check, the profile builder (plan S9). Run from the repo root:
//   node --test '.claude/skills/openv/test/*.test.mjs'
//
// The stub pass-cli answers `item list` and `item view` like the one in
// items.test.mjs, with a canary in every value, and `run` by resolving the
// pass://<share>/<item>/<field> refs it knows to canary values. openv must
// write IDs, never names or values: no canary may reach stdout, stderr or the
// profile, which holds pass:// refs only.
import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync, execFileSync } from 'node:child_process';
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, chmodSync, statSync, realpathSync, rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'openv');
// Short, for the reason given in items.test.mjs (jq truncates quoted input).
const CANARY = 'cnry47';

const item = (id, title, type = 'login') => ({ id, share_id: 's1', vault_id: 'v', title, item_type: type, state: 'active' });
const LISTINGS = {
  '': { items: [item('i1', 'Stripe'), item('i2', 'Deploy key', 'custom'), { ...item('i3', 'Notes', 'note'), content: { note: `${CANARY}-list` } }] },
  dup: { items: [item('i1', 'Stripe'), item('i4', 'Stripe')] },
  badid: { items: [{ ...item('i1\nPATH=/tmp', 'Stripe') }] },
  slashid: { items: [{ ...item('i1/x', 'Stripe') }] },
};

const VIEWS = {
  Stripe: { item: { content: {
    note: `${CANARY}-note`,
    content: { Login: { username: `${CANARY}-user`, email: '', password: `${CANARY}-password`, totp_uri: '', urls: [] } },
    extra_fields: [{ name: 'API Key', content: { Hidden: `${CANARY}-extra` } }],
  } } },
  'Deploy key': { item: { content: { note: '', content: { Custom: { sections: [{ section_fields: [
    { name: 'TOKEN', content: { Hidden: `${CANARY}-token` } },
  ] }] } } } } },
};

// What `run` resolves each ID ref to. The note resolves to an empty string,
// so `profile check` has an unset variable to report; null stands for a ref
// pass-cli leaves out of the child's environment altogether, where only an
// inherited value could make the variable look set.
const RESOLVES = {
  'pass://s1/i1/password': `${CANARY}-password`,
  'pass://s1/i1/API Key': `${CANARY}-extra`,
  'pass://s1/i2/TOKEN': `${CANARY}-token`,
  'pass://s1/i1/note': '',
  'pass://s1/i1/urls': null,
};

// PASS_MODE: `fail` (exit 1, canary on stderr) or `garbage` (a JSON string
// holding the canary), as in items.test.mjs; a listing name from LISTINGS
// swaps the `item list` answer.
const STUB = `#!/usr/bin/env python3
import json, os, subprocess, sys
args = sys.argv[1:]
with open(os.environ['PASS_CALLS'], 'a') as f:
  f.write(' '.join(args) + '\\n')
mode = os.environ.get('PASS_MODE', '')
if mode == 'fail':
  sys.stderr.write('error near ${CANARY}-stderr\\n'); sys.exit(1)
if mode == 'garbage' and args[:1] != ['run']:
  print(json.dumps('${CANARY}-garbage')); sys.exit(0)
listings = ${JSON.stringify(LISTINGS)}
if args[:2] == ['item', 'list']:
  print(json.dumps(listings.get(mode, listings['']))); sys.exit(0)
if args[:2] == ['item', 'view']:
  title = args[args.index('--item-title') + 1]
  print(json.dumps(${JSON.stringify(VIEWS)}.get(title, {'item': {'content': {}}}))); sys.exit(0)
if args[:1] == ['run']:
  env_file = args[args.index('--env-file') + 1]
  cmd = args[args.index('--') + 1:]
  env = os.environ.copy()
  resolves = json.loads(${JSON.stringify(JSON.stringify(RESOLVES))})
  for line in open(env_file):
    line = line.rstrip('\\n')
    if not line or line.lstrip().startswith(('#', 'export ')) or '=' not in line:
      continue
    k, v = line.split('=', 1)
    if v.startswith('pass://'):
      if v not in resolves:
        sys.stderr.write('cannot resolve ' + v + ' ${CANARY}-run\\n'); sys.exit(1)
      v = resolves[v]
      if v is None:
        continue
    env[k] = v
  p = subprocess.run(cmd, env=env, capture_output=True, text=True)
  out, err = p.stdout, p.stderr
  for s in resolves.values():
    if s:
      out = out.replace(s, '<concealed by Proton Pass>'); err = err.replace(s, '<concealed by Proton Pass>')
  sys.stdout.write(out); sys.stderr.write(err); sys.exit(p.returncode)
sys.stderr.write('unexpected: ' + ' '.join(args) + '\\n'); sys.exit(2)
`;

function sandbox(t, { vaults = 'Work\n', git = false } = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'openv-s9-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = path.join(root, 'config');
  const bin = path.join(root, 'bin');
  const calls = path.join(root, 'pass-cli.calls');
  const cwd = path.join(root, 'myproj');
  for (const d of [config, bin, cwd]) mkdirSync(d, { recursive: true });
  if (git) execFileSync('git', ['init', '-q', cwd]);
  writeFileSync(path.join(bin, 'pass-cli'), STUB);
  chmodSync(path.join(bin, 'pass-cli'), 0o755);
  if (vaults !== null) writeFileSync(path.join(config, 'vaults'), vaults);
  const openv = (args, env = {}) => spawnSync('bash', [SCRIPT, ...args], {
    cwd, encoding: 'utf8',
    env: { HOME: root, PATH: `${bin}:/usr/bin:/bin:/opt/homebrew/bin`, OPENV_CONFIG_DIR: config, PASS_CALLS: calls, ...env },
  });
  const add = (name, v, ref, extra = ['--global'], env) => openv(['profile', 'add', name, '--var', v, '--ref', ref, ...extra], env);
  const passCalls = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []);
  const globalFile = (name) => path.join(config, 'global', `${name}.env`);
  return { root, config, openv, add, passCalls, globalFile };
}

const noCanary = (r, file) => {
  assert.ok(!r.stdout.includes(CANARY), `stdout leaked: ${r.stdout}`);
  assert.ok(!r.stderr.includes(CANARY), `stderr leaked: ${r.stderr}`);
  if (file && existsSync(file)) assert.ok(!readFileSync(file, 'utf8').includes(CANARY), 'profile leaked a value');
};
const mode = (f) => statSync(f).mode & 0o777;
const leftovers = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.startsWith('.openv.')) : []);

test('profile add writes an ID ref with its comment, mode 0600, from the two calls items makes', (t) => {
  const s = sandbox(t);
  const r = s.add('gvs5h', 'OPENROUTER_API_KEY', 'Work/Stripe/API Key');
  assert.strictEqual(r.status, 0, r.stderr);
  noCanary(r, s.globalFile('gvs5h'));
  assert.strictEqual(readFileSync(s.globalFile('gvs5h'), 'utf8'), [
    '# openv profile. References use share and item IDs rather than names,',
    "# so renaming a vault or item can't silently break them.",
    '',
    '# OPENROUTER_API_KEY: vault "Work", item "Stripe", field "API Key"',
    'OPENROUTER_API_KEY=pass://s1/i1/API Key',
    '',
  ].join('\n'));
  assert.strictEqual(mode(s.globalFile('gvs5h')), 0o600);
  assert.strictEqual(mode(path.join(s.config, 'global')), 0o700);
  assert.deepStrictEqual(s.passCalls(), ['item list Work --output json', 'item view --vault-name Work --item-title Stripe --output json']);
  // It ends with the profile as `status` shows it.
  assert.match(r.stdout, /^created .*gvs5h\.env\n {2}gvs5h {2}\[global\] {2}.*\n {4}OPENROUTER_API_KEY -> pass:\/\/s1\/i1\/API Key\n$/);
  assert.deepStrictEqual(leftovers(path.join(s.config, 'global')), []);
});

test('profile add --project writes under the main checkout name, and needs a git repo', (t) => {
  const s = sandbox(t, { git: true });
  const r = s.add('dev', 'STRIPE_KEY', 'Work/Stripe/password', ['--project']);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(readFileSync(path.join(s.config, 'myproj', 'dev.env'), 'utf8'), /^STRIPE_KEY=pass:\/\/s1\/i1\/password$/m);

  const s2 = sandbox(t);
  const out = s2.add('dev', 'STRIPE_KEY', 'Work/Stripe/password', ['--project']);
  assert.strictEqual(out.status, 1);
  assert.match(out.stderr, /--project needs a git repo/);
  assert.deepStrictEqual(s2.passCalls(), []);
});

test('profile add refuses a field --fields does not list, and writes nothing', (t) => {
  const s = sandbox(t);
  // The guess that motivated this: a sibling profile's field name.
  for (const ref of ['Work/Stripe/API_KEY', 'Work/Stripe/email', 'Work/Deploy key/password']) {
    const r = s.add('demo', 'KEY', ref);
    assert.strictEqual(r.status, 1, ref);
    assert.match(r.stderr, /has no field/);
    noCanary(r);
  }
  assert.ok(!existsSync(s.globalFile('demo')));
  assert.deepStrictEqual(leftovers(path.join(s.config, 'global')), []);
});

test('profile add refuses bad names, scopes and refs before calling pass-cli', (t) => {
  const s = sandbox(t);
  const cases = [
    ['Dev', 'KEY', 'Work/Stripe/password', ['--global'], /profile name/],
    ['dev_1', 'KEY', 'Work/Stripe/password', ['--global'], /profile name/],
    ['-dev', 'KEY', 'Work/Stripe/password', ['--global'], /unknown option|profile name/],
    ['../x', 'KEY', 'Work/Stripe/password', ['--global'], /profile name/],
    ['a/b', 'KEY', 'Work/Stripe/password', ['--global'], /profile name/],
    ['dev', '1KEY', 'Work/Stripe/password', ['--global'], /variable name/],
    ['dev', 'A-B', 'Work/Stripe/password', ['--global'], /variable name/],
    ['dev', 'PATH', 'Work/Stripe/password', ['--global'], /refusing PATH/],
    ['dev', 'LD_PRELOAD', 'Work/Stripe/password', ['--global'], /refusing LD_PRELOAD/],
    ['dev', 'KEY', 'Secrets/Stripe/password', ['--global'], /allowlist/],
    ['dev', 'KEY', 'Work/Stripe', ['--global'], /--ref takes/],
    ['dev', 'KEY', 'Work//password', ['--global'], /--ref takes/],
    ['dev', 'KEY', 'Work/-x/password', ['--global'], /--ref takes/],
    ['dev', 'KEY', 'Work/Stripe/', ['--global'], /--ref takes/],
    ['dev', 'KEY', 'Work/Stripe/pass\tword', ['--global'], /control character/],
    ['dev', 'KEY', 'Work/Stripe/password', ['--global', '--project'], /not both/],
  ];
  for (const [name, v, ref, extra, err] of cases) {
    const r = s.add(name, v, ref, extra);
    assert.strictEqual(r.status, 1, `${name} ${v} ${ref}: ${r.stderr}`);
    assert.match(r.stderr, err, `${name} ${v} ${ref}`);
  }
  // No scope at all is a usage error.
  assert.strictEqual(s.openv(['profile', 'add', 'dev', '--var', 'KEY', '--ref', 'Work/Stripe/password']).status, 64);
  assert.strictEqual(s.openv(['profile']).status, 64);
  assert.deepStrictEqual(s.passCalls(), []);
  assert.ok(!existsSync(path.join(s.config, 'global')));
});

test('profile add appends to an existing profile, refuses a duplicate, and --force replaces only that variable', (t) => {
  const s = sandbox(t);
  assert.strictEqual(s.add('demo', 'STRIPE_KEY', 'Work/Stripe/password').status, 0);
  const file = s.globalFile('demo');
  writeFileSync(file, `${readFileSync(file, 'utf8')}LOG_LEVEL=debug`); // a hand edit, no final newline
  chmodSync(file, 0o644);

  const r = s.add('demo', 'DEPLOY_TOKEN', 'Work/Deploy key/TOKEN');
  assert.strictEqual(r.status, 0, r.stderr);
  noCanary(r, file);
  let body = readFileSync(file, 'utf8');
  assert.match(body, /^STRIPE_KEY=pass:\/\/s1\/i1\/password$/m);
  assert.match(body, /^LOG_LEVEL=debug$/m);
  assert.match(body, /^# DEPLOY_TOKEN: vault "Work", item "Deploy key", field "TOKEN"\nDEPLOY_TOKEN=pass:\/\/s1\/i2\/TOKEN\n$/m);
  assert.strictEqual(mode(file), 0o600, 'appending tightens the mode');
  assert.match(r.stdout, /^updated /);

  const before = readFileSync(file, 'utf8');
  const calls = s.passCalls().length;
  const dup = s.add('demo', 'STRIPE_KEY', 'Work/Stripe/API Key');
  assert.strictEqual(dup.status, 1);
  assert.match(dup.stderr, /STRIPE_KEY is already set .* --force/);
  assert.strictEqual(readFileSync(file, 'utf8'), before);
  assert.strictEqual(s.passCalls().length, calls, 'a duplicate fails before pass-cli');

  const forced = s.add('demo', 'STRIPE_KEY', 'Work/Stripe/API Key', ['--global', '--force']);
  assert.strictEqual(forced.status, 0, forced.stderr);
  body = readFileSync(file, 'utf8');
  assert.strictEqual(body.match(/^STRIPE_KEY=/gm).length, 1);
  assert.strictEqual(body.match(/^# STRIPE_KEY: /gm).length, 1);
  assert.match(body, /^STRIPE_KEY=pass:\/\/s1\/i1\/API Key$/m);
  assert.match(body, /^DEPLOY_TOKEN=pass:\/\/s1\/i2\/TOKEN$/m);
  assert.match(body, /^LOG_LEVEL=debug$/m);
  assert.deepStrictEqual(leftovers(path.join(s.config, 'global')), []);
});

test('profile add treats an ignored "export VAR=" line as a duplicate', (t) => {
  const s = sandbox(t);
  mkdirSync(path.join(s.config, 'global'));
  writeFileSync(s.globalFile('demo'), 'export STRIPE_KEY=pass://s1/i1/password\n');
  const r = s.add('demo', 'STRIPE_KEY', 'Work/Stripe/password');
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /already set/);
  const f = s.add('demo', 'STRIPE_KEY', 'Work/Stripe/password', ['--global', '--force']);
  assert.strictEqual(f.status, 0, f.stderr);
  assert.doesNotMatch(readFileSync(s.globalFile('demo'), 'utf8'), /^export /m);
});

test('profile add refuses a missing or ambiguous title, and IDs it would not write safely', (t) => {
  const s = sandbox(t);
  const missing = s.add('demo', 'KEY', 'Work/Nope/password');
  assert.strictEqual(missing.status, 1);
  assert.match(missing.stderr, /no item titled "Nope"/);
  for (const [m, err] of [['dup', /2 items are titled "Stripe"/], ['badid', /won't write/], ['slashid', /won't write/]]) {
    const r = s.add('demo', 'KEY', 'Work/Stripe/password', ['--global'], { PASS_MODE: m });
    assert.strictEqual(r.status, 1, m);
    assert.match(r.stderr, err, m);
  }
  assert.ok(!existsSync(s.globalFile('demo')));
});

test('profile add shows nothing from pass-cli or jq when either fails, and writes nothing', (t) => {
  const s = sandbox(t);
  for (const m of ['fail', 'garbage']) {
    const r = s.add('demo', 'KEY', 'Work/Stripe/password', ['--global'], { PASS_MODE: m });
    assert.strictEqual(r.status, 1, m);
    noCanary(r);
    assert.match(r.stderr, /openv: couldn't/);
  }
  assert.ok(!existsSync(s.globalFile('demo')));
});

test('profile add notes when a project profile shadows the new global one', (t) => {
  const s = sandbox(t, { git: true });
  mkdirSync(path.join(s.config, 'myproj'));
  writeFileSync(path.join(s.config, 'myproj', 'demo.env'), 'X=1\n');
  const r = s.add('demo', 'KEY', 'Work/Stripe/password');
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /project profile .*demo\.env wins over this one/);
});

test('profile check resolves once and prints set or unset per variable, never a value', (t) => {
  const s = sandbox(t);
  mkdirSync(path.join(s.config, 'global'));
  writeFileSync(s.globalFile('demo'), [
    'STRIPE_KEY=pass://s1/i1/password', 'EMPTY_NOTE=pass://s1/i1/note', 'SKIPPED=pass://s1/i1/urls', 'LOG_LEVEL=debug',
    'export OLD=x', '',
  ].join('\n'));
  // An inherited value must not pass for a resolved one.
  const r = s.openv(['profile', 'check', 'demo'], { EMPTY_NOTE: `${CANARY}-inherited`, SKIPPED: `${CANARY}-inherited` });
  noCanary(r);
  assert.strictEqual(r.status, 1, 'an unset variable fails the check');
  assert.strictEqual(r.stdout, 'OLD ignored (pass-cli skips "export " lines)\nSTRIPE_KEY set\nEMPTY_NOTE unset\nSKIPPED unset\nLOG_LEVEL set\n');
  assert.strictEqual(s.passCalls().filter((c) => c.startsWith('run ')).length, 1, 'one pass-cli run');

  writeFileSync(s.globalFile('ok'), 'STRIPE_KEY=pass://s1/i1/password\n');
  const ok = s.openv(['profile', 'check', 'ok']);
  assert.strictEqual(ok.status, 0, ok.stderr);
  assert.strictEqual(ok.stdout, 'STRIPE_KEY set\n');
});

test('profile check hides pass-cli errors, and checks what add just wrote', (t) => {
  const s = sandbox(t);
  mkdirSync(path.join(s.config, 'global'));
  writeFileSync(s.globalFile('bad'), 'KEY=pass://s1/i9/password\n');
  for (const env of [{}, { PASS_MODE: 'fail' }]) {
    const r = s.openv(['profile', 'check', 'bad'], env);
    assert.strictEqual(r.status, 1);
    noCanary(r);
    assert.match(r.stderr, /could not resolve/);
  }
  assert.strictEqual(s.add('gvs5h', 'OPENROUTER_API_KEY', 'Work/Stripe/API Key').status, 0);
  const r = s.openv(['profile', 'check', 'gvs5h']);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout, 'OPENROUTER_API_KEY set\n');
  assert.strictEqual(s.openv(['profile', 'check']).status, 64);
  assert.strictEqual(s.openv(['profile', 'check', '../x']).status, 1);
});
