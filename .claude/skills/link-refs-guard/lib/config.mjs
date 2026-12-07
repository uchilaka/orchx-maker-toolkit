// Config for link-refs-guard, from ~/.config/link-refs-guard/config.yml. A missing or
// unreadable file means the defaults, never an error: a broken config must not block
// every post.
//
// The YAML is deliberately small, so no dependency is needed: top-level `key: value`
// scalars, plus one map, `trackers:`, whose indented `PREFIX: url` lines name each
// ticket prefix to check. `{id}` in the URL is replaced by the full id (LAR-9). A
// prefix with no URL is still checked; the block message just can't suggest the link.
//
//   trackers:
//     LAR: https://linear.app/<workspace>/issue/{id}
//   stop_max_blocks: 2
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const DEFAULTS = Object.freeze({
  // No prefixes by default: which ticket ids are yours is personal, and guessing a
  // generic pattern would flag UTF-8 and SHA-256.
  trackers: Object.freeze({}),
  // Times the Stop hook sends one reply back before letting it through with a warning,
  // so a fix that keeps failing can't loop forever.
  stop_max_blocks: 2,
});

// LINK_REFS_GUARD_* overrides are for tests.
export const configPath = () =>
  process.env.LINK_REFS_GUARD_CONFIG
  || path.join(homedir(), '.config', 'link-refs-guard', 'config.yml');
export const stateDir = () =>
  process.env.LINK_REFS_GUARD_STATE
  || path.join(homedir(), '.claude', 'state', 'link-refs-guard');

const unquote = (v) => v.replace(/^(['"])(.*)\1$/, '$2');

export function parseConfig(text) {
  const config = { trackers: {}, stop_max_blocks: DEFAULTS.stop_max_blocks };
  let inTrackers = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').replace(/^#.*$/, '');
    if (!line.trim()) continue;
    const m = line.match(/^(\s*)([\w-]+):\s*(.*)$/);
    if (!m) continue;
    const [, indent, key, value] = m;
    if (indent && inTrackers) {
      config.trackers[key] = unquote(value.trim());
      continue;
    }
    inTrackers = key === 'trackers';
    if (key === 'stop_max_blocks') {
      // Number('') is 0, which would turn blocking off, so an empty value isn't a number.
      const scalar = unquote(value.trim());
      const n = scalar === '' ? NaN : Number(scalar);
      if (Number.isInteger(n) && n >= 0) config.stop_max_blocks = n;
    }
  }
  return config;
}

export function loadConfig() {
  try {
    return parseConfig(readFileSync(configPath(), 'utf8'));
  } catch {
    return { trackers: {}, stop_max_blocks: DEFAULTS.stop_max_blocks };
  }
}
