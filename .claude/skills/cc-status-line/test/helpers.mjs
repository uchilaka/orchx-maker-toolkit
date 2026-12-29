// Shared fixtures for the cc-status-line tests. Run everything with:
//   node --test '.claude/skills/cc-status-line/test/*.test.mjs'   (from the repo root)
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// A fixed clock: 2027-01-15T08:00:00Z.
export const NOW = 1_800_000_000;

// A fresh temp dir with symlinks resolved (macOS's /var is /private/var).
export const tmpRoot = (prefix) => realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));

// Writes `value` as JSON (a string is written as-is, for corrupt fixtures), creating the
// parent dir. Returns the path.
export function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  return file;
}

// HOME and the worker files the line can read, all under `root`, so nothing touches the real
// ~/.claude or ~/.config, and the clock pinned to NOW. HOME is created; the rest appear on
// first write.
export function lineEnv(root) {
  const env = {
    ...process.env,
    HOME: path.join(root, 'home'),
    ABW_STATE_DIR: path.join(root, 'state'),
    ABW_CONFIG: path.join(root, 'config.yml'),
    ABW_NOW: String(NOW),
    LC_ALL: 'C',   // day and month names in the row follow the locale
  };
  mkdirSync(env.HOME, { recursive: true });
  return env;
}
