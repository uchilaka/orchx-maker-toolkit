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

// Writes a validator that prints its label, so a test can tell which one ran.
function addValidator(nodeModules, label) {
  const file = path.join(nodeModules, VALIDATOR);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `console.log('validated by ${label}');\n`);
}

// Runs the script with an `npm` that answers `npm root -g` and a `brew` that
// answers `brew --prefix gemini-cli`. A location left out makes that command fail.
function run({ npmRoot, brewPrefix }) {
  const bin = tempDir();
  const stub = (name, args, answer) => fs.writeFileSync(
    path.join(bin, name),
    answer ? `#!/bin/sh\n[ "$*" = "${args}" ] && echo ${JSON.stringify(answer)}\n` : '#!/bin/sh\nexit 1\n',
    { mode: 0o755 },
  );
  fs.symlinkSync(process.execPath, path.join(bin, 'node')); // the script runs `node <validator>`
  stub('npm', 'root -g', npmRoot);
  stub('brew', '--prefix gemini-cli', brewPrefix);
  return spawnSync(process.execPath, [SCRIPT], {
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
