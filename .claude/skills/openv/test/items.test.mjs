// openv items (plan S4). Run from the repo root:
//   node --test '.claude/skills/openv/test/*.test.mjs'
//
// The stub pass-cli returns value-bearing JSON with a canary in every value
// (note, password, a hidden custom field, an extra field, and a `content` key on
// the listing that the real pass-cli leaves null). openv must print names and
// types only: no canary on stdout or stderr, whatever pass-cli or jq does.
import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'openv');
// Short, because jq cuts a quoted string to about 10 characters in its error
// messages; a longer canary would hide that its first characters leaked.
const CANARY = 'cnry91';

const LISTING = {
  items: [
    { id: 'i1', share_id: 's', vault_id: 'v', title: 'Stripe', item_type: 'login', state: 'active', content: { note: `${CANARY}-list` } },
    { id: 'i2', share_id: 's', vault_id: 'v', title: 'Deploy key', item_type: 'custom', state: 'active' },
  ],
  folders: [],
};

const ITEM = {
  item: {
    id: 'i1',
    content: {
      title: 'Stripe',
      note: `${CANARY}-note`,
      content: {
        Login: { username: `${CANARY}-user`, email: '', password: `${CANARY}-password`, totp_uri: '', urls: [`https://${CANARY}.example`], passkeys: [`${CANARY}-passkey`] },
      },
      extra_fields: [{ name: 'API_KEY', content: { Hidden: `${CANARY}-extra` } }],
    },
  },
};

const CUSTOM = {
  item: {
    content: {
      note: '',
      content: {
        Custom: { sections: [{ section_name: 'Prod', section_fields: [{ name: 'TOKEN', content: { Hidden: `${CANARY}-hidden` } }, { name: 'REGION', content: { Text: `${CANARY}-text` } }] }] },
      },
    },
  },
};

// A Note item whose content is a bare string, as serde writes a unit variant.
const NOTE = { item: { content: { note: `${CANARY}-note`, content: 'Note' } } };

// Fields whose content isn't the usual {<Type>: value}: the type must print as
// "unknown", never the content itself.
const BARE = { item: { content: { content: { Custom: { sections: [{ section_fields: [{ name: 'S', content: `${CANARY}-s` }] }] } }, extra_fields: [{ name: 'K', content: `${CANARY}-k` }] } } };

// A backslash must print as stored, or the name can't be copied into --fields.
const SLASHED = 'CORP\\svc';
const SLASHED_LISTING = { items: [{ id: 'i8', share_id: 's', title: SLASHED, item_type: 'login' }, { id: 'i7', share_id: 's', item_type: 'login' }] };
const SLASHED_ITEM = { item: { content: { extra_fields: [{ name: SLASHED, content: { Text: `${CANARY}-b` } }] } } };

// Titles and field names are set by whoever shares the vault: a tab or newline
// could forge rows, an escape sequence would reach the terminal, and invisible
// or bidirectional characters could reorder a row or hide text from a person.
const HOSTILE = 'a\tb\nWork\tlogin\tFake\tpass://s/zz\u001b]52;c;Zm9v\u0007\u202e\u2028\u2029\u200b\ufeff\u{e0041}';
const HOSTILE_LISTING = { items: [{ id: 'i9', share_id: 's', title: HOSTILE, item_type: 'login' }] };
const HOSTILE_ITEM = { item: { content: { content: { Custom: { sections: [{ section_fields: [{ name: HOSTILE, content: { Text: `${CANARY}-t` } }] }] } } } } };

// Mimics `pass-cli item list <vault> --output json` and
// `pass-cli item view --vault-name V --item-title T --output json`.
// PASS_MODE picks a behaviour. Failures: `fail` (exit 1, canary on stderr),
// `garbage` (a bare JSON string holding the canary, so the jq filter errors on
// it), and `shape` (an item whose Login is a string, which jq's error message
// quotes). Successes: `eat` (reads all of stdin first), `hostile` (a listing
// whose title carries control characters), `slashed` (a listing with a
// backslash in one title, and one title missing) and `wait` (the second vault
// answers only once the file READER_GONE names exists).
const STUB = `#!/usr/bin/env python3
import json, os, sys, time
args = sys.argv[1:]
with open(os.environ['PASS_CALLS'], 'a') as f:
  f.write(json.dumps(args) + '\\n')
mode = os.environ.get('PASS_MODE', '')
if mode == 'fail':
  sys.stderr.write('error near ${CANARY}-stderr\\n'); sys.exit(1)
if mode == 'garbage':
  print(json.dumps('${CANARY}-garbage')); sys.exit(0)
if mode == 'eat':
  sys.stdin.read()
if mode == 'wait' and args[2] == 'Personal':
  end = time.time() + 10
  while not os.path.exists(os.environ['READER_GONE']) and time.time() < end: time.sleep(0.02)
if mode == 'shape':
  print(json.dumps({'items': '${CANARY}-shape', 'item': {'content': {'content': {'Login': '${CANARY}-shape'}}}})); sys.exit(0)
if args[:2] == ['item', 'list']:
  listings = {'hostile': ${JSON.stringify(HOSTILE_LISTING)}, 'slashed': ${JSON.stringify(SLASHED_LISTING)}}
  print(json.dumps(listings.get(mode, ${JSON.stringify(LISTING)}))); sys.exit(0)
if args[:2] == ['item', 'view']:
  title = args[args.index('--item-title') + 1]
  items = {'Deploy key': ${JSON.stringify(CUSTOM)}, 'Note': ${JSON.stringify(NOTE)}, 'Bare': ${JSON.stringify(BARE)}, 'Hostile': ${JSON.stringify(HOSTILE_ITEM)}, 'Slashed': ${JSON.stringify(SLASHED_ITEM)}}
  print(json.dumps(items.get(title, ${JSON.stringify(ITEM)}))); sys.exit(0)
sys.stderr.write('unexpected: ' + ' '.join(args) + '\\n'); sys.exit(2)
`;

function sandbox(t, { vaults = 'Work\nPersonal\n' } = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'openv-s4-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = path.join(root, 'config');
  const bin = path.join(root, 'bin');
  const calls = path.join(root, 'pass-cli.calls');
  for (const d of [config, bin]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(bin, 'pass-cli'), STUB);
  chmodSync(path.join(bin, 'pass-cli'), 0o755);
  if (vaults !== null) writeFileSync(path.join(config, 'vaults'), vaults);
  const bash = (args, env) => spawnSync('bash', args, {
    cwd: root, encoding: 'utf8',
    env: { HOME: root, PATH: `${bin}:/usr/bin:/bin:/opt/homebrew/bin`, OPENV_CONFIG_DIR: config, PASS_CALLS: calls, ...env },
  });
  const run = (args, env = {}) => bash([SCRIPT, 'items', ...args], env);
  const sh = (script, env = {}) => bash(['-c', script], { SCRIPT, ...env });
  const passCalls = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { root, config, run, sh, passCalls };
}

// Calls are compared as argv arrays, so a name split into two arguments by a
// missing quote can't look the same as one passed whole.
const listCall = (vault) => ['item', 'list', vault, '--output', 'json'];
const viewCall = (vault, title) => ['item', 'view', '--vault-name', vault, '--item-title', title, '--output', 'json'];

const noCanary = (r) => {
  assert.ok(!r.stdout.includes(CANARY), `stdout leaked: ${r.stdout}`);
  assert.ok(!r.stderr.includes(CANARY), `stderr leaked: ${r.stderr}`);
};

test('items lists type, title and ID ref in every allowed vault, and nothing else', (t) => {
  const s = sandbox(t);
  const r = s.run([]);
  assert.strictEqual(r.status, 0, r.stderr);
  noCanary(r);
  // The last column is the ref a profile uses, from IDs, so a rename can't break it.
  assert.strictEqual(r.stdout, [
    'Work\tlogin\tStripe\tpass://s/i1', 'Work\tcustom\tDeploy key\tpass://s/i2',
    'Personal\tlogin\tStripe\tpass://s/i1', 'Personal\tcustom\tDeploy key\tpass://s/i2', '',
  ].join('\n'));
  assert.deepStrictEqual(s.passCalls(), [listCall('Work'), listCall('Personal')]);
});

test('items --vault lists one allowed vault, and refuses one outside the allowlist without calling pass-cli', (t) => {
  const s = sandbox(t);
  const r = s.run(['--vault', 'Personal']);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(s.passCalls(), [listCall('Personal')]);

  const s2 = sandbox(t);
  const denied = s2.run(['--vault', 'Secrets']);
  assert.strictEqual(denied.status, 1);
  assert.match(denied.stderr, /"Secrets" isn't in the vault allowlist/);
  assert.deepStrictEqual(s2.passCalls(), []);
});

test('items refuses when no vaults are allowed', (t) => {
  const s = sandbox(t, { vaults: null });
  const r = s.run([]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /no vaults allowed/);
  assert.deepStrictEqual(s.passCalls(), []);
});

test('items --fields prints a login item\'s field names and types, never values', (t) => {
  const s = sandbox(t);
  const r = s.run(['--fields', 'Work/Stripe']);
  assert.strictEqual(r.status, 0, r.stderr);
  noCanary(r);
  // Empty login fields (email, totp_uri) are left out, and so is a key openv
  // doesn't know (passkeys).
  assert.strictEqual(r.stdout, 'note\tnote\nusername\tlogin\npassword\tlogin\nurls\tlogin\nAPI_KEY\tHidden\n');
  assert.deepStrictEqual(s.passCalls(), [viewCall('Work', 'Stripe')]);
});

test('items --fields prints custom section fields by name and type', (t) => {
  const s = sandbox(t);
  const r = s.run(['--fields', 'Work/Deploy key']);
  assert.strictEqual(r.status, 0, r.stderr);
  noCanary(r);
  assert.strictEqual(r.stdout, 'TOKEN\tHidden\nREGION\tText\n');
});

test('items --fields refuses a vault outside the allowlist, and a malformed ref, without calling pass-cli', (t) => {
  const s = sandbox(t);
  for (const ref of ['Secrets/Stripe', 'Stripe', 'Work/', '/Stripe']) {
    const r = s.run(['--fields', ref]);
    assert.strictEqual(r.status, 1, ref);
  }
  assert.deepStrictEqual(s.passCalls(), []);
});

// TODO(LAR-582): a vault failing after another has printed, and an empty vault.
test('items shows nothing from pass-cli or jq when either fails', (t) => {
  const s = sandbox(t);
  for (const mode of ['fail', 'garbage', 'shape']) for (const args of [[], ['--vault', 'Work'], ['--fields', 'Work/Stripe']]) {
    const r = s.run(args, { PASS_MODE: mode });
    assert.strictEqual(r.status, 1, `${mode} ${args}`);
    noCanary(r);
    assert.match(r.stderr, /openv: couldn't/);
  }
});

test('items rejects unknown options and --vault with --fields', (t) => {
  const s = sandbox(t);
  assert.strictEqual(s.run(['--json']).status, 1);
  assert.strictEqual(s.run(['--vault']).status, 1);
  assert.strictEqual(s.run(['--vault', 'Work', '--fields', 'Work/Stripe']).status, 1);
  assert.deepStrictEqual(s.passCalls(), []);
});

test('items refuses a vault that only partly matches the allowlist, without calling pass-cli', (t) => {
  const s = sandbox(t);
  // grep -F reads a newline as a second pattern, so 'Work\nSecrets' once
  // matched the Work line and then listed Secrets.
  const bad = ['Work\nSecrets', 'Work\n--show-secrets', 'Work\r', '-Work', 'work', 'Wor', ''];
  for (const v of bad) {
    assert.strictEqual(s.run(['--vault', v]).status, 1, JSON.stringify(v));
  }
  for (const ref of ['Secrets\nWork/T', 'Work/-x', 'Work/a\nb', '']) {
    assert.strictEqual(s.run(['--fields', ref]).status, 1, JSON.stringify(ref));
  }
  assert.deepStrictEqual(s.passCalls(), []);
});

test('items --fields keeps a title with a slash whole', (t) => {
  const s = sandbox(t);
  assert.strictEqual(s.run(['--fields', 'Work/a/b']).status, 0);
  assert.deepStrictEqual(s.passCalls(), [viewCall('Work', 'a/b')]);
});

test('items --fields lists a Note whose content is a bare string', (t) => {
  const s = sandbox(t);
  const r = s.run(['--fields', 'Work/Note']);
  assert.strictEqual(r.status, 0, r.stderr);
  noCanary(r);
  assert.strictEqual(r.stdout, 'note\tnote\n');
});

test('items keeps a hostile title or field name on one row, with no control characters', (t) => {
  const s = sandbox(t);
  for (const args of [['--vault', 'Work'], ['--fields', 'Work/Hostile']]) {
    const r = s.run(args, { PASS_MODE: 'hostile' });
    assert.strictEqual(r.status, 0, r.stderr);
    noCanary(r);
    const lines = r.stdout.split('\n').filter(Boolean);
    assert.strictEqual(lines.length, 1, r.stdout);
    assert.strictEqual(lines[0].split('\t').length, args[0] === '--vault' ? 4 : 2, r.stdout);
    assert.doesNotMatch(r.stdout, /[\u0000-\u0008\u000b-\u001f\u007f]|\p{Cf}|\p{Zl}|\p{Zp}/u);
  }
});

test('items lists every allowed vault even when pass-cli reads its input', (t) => {
  const s = sandbox(t);
  const r = s.run([], { PASS_MODE: 'eat' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(s.passCalls(), [listCall('Work'), listCall('Personal')]);
});

test('items passes a vault or title with a space as one argument', (t) => {
  const s = sandbox(t, { vaults: 'Client Work\n' });
  assert.strictEqual(s.run([]).status, 0);
  assert.strictEqual(s.run(['--fields', 'Client Work/Deploy key']).status, 0);
  assert.deepStrictEqual(s.passCalls(), [listCall('Client Work'), viewCall('Client Work', 'Deploy key')]);
});

test("items reads a project's allowlist instead of the global one", (t) => {
  const s = sandbox(t);
  assert.strictEqual(spawnSync('git', ['init', '-q', s.root]).status, 0);
  const project = path.join(s.config, path.basename(s.root));
  mkdirSync(project);
  writeFileSync(path.join(project, 'vaults'), 'Narrow\n');
  assert.strictEqual(s.run(['--vault', 'Work']).status, 1);
  assert.strictEqual(s.run([]).status, 0);
  assert.deepStrictEqual(s.passCalls(), [listCall('Narrow')]);
});

test('items skips comment lines and blank lines in the allowlist', (t) => {
  const s = sandbox(t, { vaults: '# Secrets\n\n  Client Work  \n' });
  assert.strictEqual(s.run([]).status, 0);
  assert.deepStrictEqual(s.passCalls(), [listCall('Client Work')]);
});

test('items --fields prints "unknown", not the content, for a field stored as a bare string', (t) => {
  const s = sandbox(t);
  const r = s.run(['--fields', 'Work/Bare']);
  assert.strictEqual(r.status, 0, r.stderr);
  noCanary(r);
  assert.strictEqual(r.stdout, 'S\tunknown\nK\tunknown\n');
});

test('items refuses an allowlist entry pass-cli would read as an option', (t) => {
  const s = sandbox(t, { vaults: '--made-up-option\n' });
  const r = s.run([]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /"--made-up-option" in .*vaults can't start with -/);
  assert.deepStrictEqual(s.passCalls(), []);
});

test('items prints a backslash in a name as stored, and a missing title as an empty column', (t) => {
  const s = sandbox(t);
  const list = s.run(['--vault', 'Work'], { PASS_MODE: 'slashed' });
  assert.strictEqual(list.stdout, 'Work\tlogin\tCORP\\svc\tpass://s/i8\nWork\tlogin\t\tpass://s/i7\n');
  assert.strictEqual(s.run(['--fields', 'Work/Slashed']).stdout, 'CORP\\svc\tText\n');
});

test("items doesn't report a pass-cli failure when its reader stops early, as in `items | head -1`", (t) => {
  const s = sandbox(t);
  // The marker holds back the second vault until the pipe has closed.
  const r = s.sh('bash "$SCRIPT" items | { head -1; exec 0<&-; touch "$READER_GONE"; }', { PASS_MODE: 'wait', READER_GONE: path.join(s.root, 'gone') });
  assert.strictEqual(r.stdout, 'Work\tlogin\tStripe\tpass://s/i1\n');
  assert.doesNotMatch(r.stderr, /couldn't/);
  assert.deepStrictEqual(s.passCalls(), [listCall('Work'), listCall('Personal')]);
});
