// Self-test for validate_skills.test.cjs. Stub `npm` and `brew` commands on PATH
// point the script at fake gemini-cli installs, so no real one is needed.
//
//   node --test scripts/validate_skills.selftest.cjs

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, 'validate_skills.test.cjs');
const VALIDATOR = '@google/gemini-cli/bundle/builtin/skill-creator/scripts/validate_skill.cjs';

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'validate-skills-'));

const MISE_TOML = fs.readFileSync(path.join(__dirname, '..', 'mise.toml'), 'utf8');
const PIN = MISE_TOML.match(/@google\/gemini-cli@([\w.-]+)/)[1];

// Writes a validator that prints its label, so a test can tell which one ran.
function addValidator(nodeModules, label, version = PIN) {
  const file = path.join(nodeModules, VALIDATOR);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `console.log('validated by ${label}');\n`);
  fs.writeFileSync(path.join(nodeModules, '@google/gemini-cli/package.json'), JSON.stringify({ version }));
}

// Runs the script with an `npm` that answers `npm root -g` and a `brew` that
// answers `brew --prefix gemini-cli`. A location left out makes that command fail.
function run({ npmRoot, brewPrefix }, ...args) {
  const bin = tempDir();
  const stub = (name, args, answer) => fs.writeFileSync(
    path.join(bin, name),
    answer ? `#!/bin/sh\n[ "$*" = "${args}" ] && echo ${JSON.stringify(answer)}\n` : '#!/bin/sh\nexit 1\n',
    { mode: 0o755 },
  );
  fs.symlinkSync(process.execPath, path.join(bin, 'node')); // the script runs `node <validator>`
  stub('npm', 'root -g', npmRoot);
  stub('brew', '--prefix gemini-cli', brewPrefix);
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` },
  });
}

test('a global npm install of gemini-cli is enough, with no Homebrew', () => {
  const npmRoot = tempDir();
  addValidator(npmRoot, 'npm');
  const r = run({ npmRoot });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /validated by npm/);
});

test('a machine that still has the Homebrew install keeps working', () => {
  const brewPrefix = tempDir();
  addValidator(path.join(brewPrefix, 'libexec/lib/node_modules'), 'brew');
  const r = run({ npmRoot: tempDir(), brewPrefix });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /validated by brew/);
});

test('with both installed, the npm one validates', () => {
  const npmRoot = tempDir();
  const brewPrefix = tempDir();
  addValidator(npmRoot, 'npm');
  addValidator(path.join(brewPrefix, 'libexec/lib/node_modules'), 'brew');
  const r = run({ npmRoot, brewPrefix });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /validated by npm/);
  assert.doesNotMatch(r.stdout, /validated by brew/);
});

test('a missing or moved validator fails once, naming where it looked and how to install it', () => {
  const npmRoot = tempDir();
  const brewPrefix = tempDir();
  const r = run({ npmRoot, brewPrefix });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /skill validator not found/);
  assert.ok(r.stderr.includes(path.join(npmRoot, VALIDATOR)), r.stderr);
  assert.ok(r.stderr.includes(path.join(brewPrefix, 'libexec/lib/node_modules', VALIDATOR)), r.stderr);
  assert.match(r.stderr, /mise run install:gemini-cli/);
  assert.doesNotMatch(r.stderr, /failed validation/, 'not blamed on each skill');
});

test('with neither npm nor brew answering, it fails with the install command', () => {
  const r = run({});
  assert.equal(r.status, 1);
  assert.match(r.stderr, /mise run install:gemini-cli/);
});

test('an npm install that has moved off the pin still validates, with a warning', () => {
  const npmRoot = tempDir();
  addValidator(npmRoot, 'npm', '99.0.0');
  const r = run({ npmRoot });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /validated by npm/);
  assert.match(r.stderr, /99\.0\.0/);
  assert.ok(r.stderr.includes(PIN), r.stderr);
  assert.match(r.stderr, /mise run install:gemini-cli/);
});

test('the pinned version gets no warning', () => {
  const npmRoot = tempDir();
  addValidator(npmRoot, 'npm');
  assert.equal(run({ npmRoot }).stderr, '');
});

test('--has-validator says whether one is installed, without validating anything', () => {
  const npmRoot = tempDir();
  addValidator(npmRoot, 'npm');
  const found = run({ npmRoot }, '--has-validator');
  assert.equal(found.status, 0, found.stderr);
  assert.doesNotMatch(found.stdout, /validated by/);
  assert.equal(run({}, '--has-validator').status, 1);
});

// Runs the real install:extensions command with every tool it calls stubbed.
function installExtensions({ gemini, npmRoot }) {
  const bin = tempDir();
  const log = path.join(bin, 'log');
  const stub = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  stub('npm', npmRoot ? `echo ${JSON.stringify(npmRoot)}` : 'exit 1');
  stub('brew', 'exit 1');
  stub('mise', `echo "mise $*" >> ${JSON.stringify(log)}`);
  if (gemini) stub('gemini', `echo "gemini $*" >> ${JSON.stringify(log)}`);
  const task = MISE_TOML.split('[tasks."install:extensions"]')[1].match(/^run = (".*")$/m)[1];
  spawnSync('/bin/sh', ['-c', JSON.parse(task)], { cwd: path.join(__dirname, '..'), env: { PATH: `${bin}:/usr/bin:/bin` } });
  return fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
}

test('install:extensions installs the pinned CLI unless gemini and its validator are both there', () => {
  const npmRoot = tempDir();
  addValidator(npmRoot, 'npm');
  const installs = /mise run install:gemini-cli/;
  assert.doesNotMatch(installExtensions({ gemini: true, npmRoot }), installs);
  assert.match(installExtensions({ gemini: true }), installs, 'a gemini the tests cannot use');
  assert.match(installExtensions({ gemini: false, npmRoot }), installs, 'no gemini command');
  assert.match(installExtensions({ gemini: true }), /gemini extensions install/);
});
