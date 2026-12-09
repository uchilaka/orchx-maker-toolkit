// check-setup.sh must fail unless the MCP launches the test browser from an app
// other than the default browser. macOS sends `open <url>` to the default
// browser's bundle, and to its oldest instance when several run, so a test
// browser built from that same bundle catches links clicked in the terminal.
// Each case gets a throwaway HOME, so the real ~/.claude.json is never read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'check-setup.sh');
const LABEL = 'test browser is a separate app (--executablePath)';
// The check reads bundle IDs with macOS's PlistBuddy. Elsewhere (the ubuntu CI
// job) every case would read FAIL, so the FAIL cases would pass vacuously: skip
// them all rather than report a result that proves nothing.
const MACOS = { skip: !existsSync('/usr/libexec/PlistBuddy') && 'needs macOS PlistBuddy' };

// A stand-in .app with the given bundle ID; returns its executable's path.
function fakeApp(root, name, bundleId) {
  const contents = join(root, `${name}.app`, 'Contents');
  mkdirSync(join(contents, 'MacOS'), { recursive: true });
  writeFileSync(join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${bundleId}</string></dict></plist>
`);
  const bin = join(contents, 'MacOS', name);
  writeFileSync(bin, '#!/bin/sh\n');
  chmodSync(bin, 0o755);
  return bin;
}

function run(args) {
  const home = mkdtempSync(join(tmpdir(), 'bta-home-'));
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { 'chrome-devtools': { args } } }));
  const res = spawnSync('bash', [SCRIPT], {
    env: { ...process.env, HOME: home, BTA_DEFAULT_BROWSER_ID: 'com.google.chrome' },
    encoding: 'utf8',
  });
  const line = res.stdout.split('\n').find((l) => l.endsWith(LABEL));
  return { res, line };
}

test('fails when no executable is set, so the MCP launches the default Chrome', MACOS, () => {
  const { line } = run(['-y', 'chrome-devtools-mcp@1.10.1']);
  assert.equal(line, `FAIL  ${LABEL}`);
});

test('fails when the executable is the default browser app, whatever the case of its ID', MACOS, () => {
  const root = mkdtempSync(join(tmpdir(), 'bta-apps-'));
  const bin = fakeApp(root, 'Google Chrome', 'com.google.Chrome');
  const { line } = run(['-y', 'chrome-devtools-mcp@1.10.1', `--executablePath=${bin}`]);
  assert.equal(line, `FAIL  ${LABEL}`);
});

test('fails when the executable does not exist', MACOS, () => {
  const { line } = run(['-y', 'chrome-devtools-mcp@1.10.1', '--executablePath=/nonexistent/Chrome.app/Contents/MacOS/Chrome']);
  assert.equal(line, `FAIL  ${LABEL}`);
});

// Only -x rejects this one: the bundle ID is fine and its plist is readable.
test('fails when the executable is not executable', MACOS, () => {
  const root = mkdtempSync(join(tmpdir(), 'bta-apps-'));
  const bin = fakeApp(root, 'Google Chrome for Testing', 'com.google.chrome.for.testing');
  chmodSync(bin, 0o644);
  const { line } = run(['-y', 'chrome-devtools-mcp@1.10.1', `--executablePath=${bin}`]);
  assert.equal(line, `FAIL  ${LABEL}`);
});

test('passes for Chrome for Testing, a path with spaces included', MACOS, () => {
  const root = mkdtempSync(join(tmpdir(), 'bta-apps-'));
  const bin = fakeApp(root, 'Google Chrome for Testing', 'com.google.chrome.for.testing');
  const { line } = run(['-y', 'chrome-devtools-mcp@1.10.1', `--executablePath=${bin}`]);
  assert.equal(line, `PASS  ${LABEL}`);
});
