// Config for link-refs-guard, from ~/.config/link-refs-guard/config.yml. A missing or
// unreadable file means the defaults, never an error: a broken config must not block
// every post.
//
// The YAML is deliberately small, so no dependency is needed: top-level `key: value`
// scalars, plus two maps. `linear:` names a Linear workspace and its team keys once,
// and each team becomes a prefix linked to https://linear.app/<workspace>/issue/<id>.
// `teams` is `[LAR, OPS]`, one bare key, or `- LAR` lines; a key that isn't a capital
// then capitals or digits is ignored, and a workspace that isn't a plain slug leaves
// its teams checked with no link. `teams: LAR, OPS` without brackets is one key, so
// it's ignored and neither team is checked.
// `trackers:` names any other prefix with its own URL template (`{id}` becomes the full
// id, LAR-9), and wins over a team of the same name. A prefix with no URL is still
// checked; the block message just can't suggest the link.
//
//   linear:
//     workspace: <workspace>
//     teams: [LAR]
//   trackers:
//     LWS:
//   stop_max_blocks: 2
//
// The `linear:` key names are the shape a shared orchx-maker config would use too, so
// moving them there later renames a file, not the keys.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

// The one copy of the defaults. A function, because parseConfig fills in the object it
// gets back.
const defaults = () => ({
  // No prefixes by default: which ticket ids are yours is personal, and guessing a
  // generic pattern would flag UTF-8 and SHA-256.
  trackers: {},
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

// Both feed a regex or a URL, so a typo can't widen what gets flagged or where the link
// points: a prefix is a capital letter then capitals or digits (A11Y), a workspace slug
// a plain URL segment. Linear slugs are lowercase, so `Acme` is read as `acme`.
const TEAM_KEY = /^[A-Z][A-Z0-9]*$/;
const WORKSPACE = /^[a-z0-9][a-z0-9-]*$/;

// `[LAR, OPS]` on one line, or a bare `LAR` for one team, which is the likeliest way to
// write a single key; the block form arrives as `- LAR` items instead. Empty entries
// are left for TEAM_KEY to drop.
const inlineList = (v) => {
  const m = v.match(/^\[(.*)\]$/);
  return m ? m[1].split(',').map((t) => unquote(t.trim())) : [unquote(v)];
};

export function parseConfig(text) {
  const config = defaults();
  const trackers = {};
  const linear = { workspace: '', teams: [] };
  let section = null; // top-level map being read: 'trackers', 'linear' or null
  // After a bare `teams:`, `- LAR` items are teams, until the next key of any kind.
  let inTeams = false;
  for (const raw of text.split(/\r?\n/)) {
    // TODO(LAR-732): this strip is quadratic on a long whitespace run; make it linear.
    const line = raw.replace(/\s+#.*$/, '').replace(/^#.*$/, '');
    if (!line.trim()) continue;
    const item = line.match(/^\s+-\s*(.+)$/);
    if (item) {
      if (inTeams) linear.teams.push(unquote(item[1].trim()));
      continue;
    }
    const m = line.match(/^(\s*)([\w-]+):\s*(.*)$/);
    if (!m) continue;
    const [, indent, key, rawValue] = m;
    const value = rawValue.trim();
    if (indent && section === 'trackers') {
      // TODO(LAR-731): validate these keys and URL templates as linear: values are.
      trackers[key] = unquote(value);
      continue;
    }
    if (indent && section === 'linear') {
      inTeams = key === 'teams' && !value;
      if (key === 'workspace') linear.workspace = unquote(value).toLowerCase();
      if (key === 'teams' && value) linear.teams.push(...inlineList(value));
      continue;
    }
    section = ['trackers', 'linear'].includes(key) ? key : null;
    inTeams = false;
    if (key === 'stop_max_blocks') {
      // Number('') is 0, which would turn blocking off, so an empty value isn't a number.
      const scalar = unquote(value);
      const n = scalar === '' ? NaN : Number(scalar);
      if (Number.isInteger(n) && n >= 0) config.stop_max_blocks = n;
    }
  }
  const base = WORKSPACE.test(linear.workspace)
    ? `https://linear.app/${linear.workspace}/issue/{id}`
    : '';
  const derived = {};
  for (const team of linear.teams) if (TEAM_KEY.test(team)) derived[team] = base;
  config.trackers = { ...derived, ...trackers };
  return config;
}

export function loadConfig() {
  try {
    return parseConfig(readFileSync(configPath(), 'utf8'));
  } catch {
    return defaults();
  }
}
