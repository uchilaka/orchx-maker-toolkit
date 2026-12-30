// Config for /playbook, from ~/.config/playbook/config.yml. Every key is optional, and a
// missing file means the defaults. A file that can't be read as written is an error,
// because it decides where a document gets published.
import fs from 'node:fs';
import path from 'node:path';
import { BUILTIN_LABELS } from './document.mjs';

export class PlaybookError extends Error {}

// The keys each destination type needs. Object.keys doubles as the list of known
// types, so adding a destination is one edit site, not two.
// artifact is deliberately here but not in REQUIRED beyond nothing: the page is
// saved by the agent's artifact tool, so the config needs no credential of its own.
export const ARTIFACT_KINDS = ['doc', 'slides', 'sheet', 'page'];
export const REQUIRED = { notion: ['parent', 'token_env'], folder: ['path'], manual: ['url'], gist: [], artifact: [] };
export const TYPES = Object.keys(REQUIRED);

const defaults = () => ({
  // {repo} is the current checkout, {project} its main repo's folder name.
  project_drafts: '{repo}/docs/playbooks',
  user_drafts: '~/playbooks',
  // Extra folders to look for playbooks in.
  search: [],
  // Extra private patterns that stop a publish: `label: regular expression`.
  private: {},
  // Whether every shell sample must open with a `# where: … | who: …` comment.
  shell_sample_label: true,
  destinations: {},
});

const scalar = (raw) => {
  const quoted = raw.match(/^(['"])(.*)\1$/);
  if (quoted) return quoted[1] === '"' ? quoted[2].replace(/\\(["\\])/g, '$1') : quoted[2];
  if (/^['"]/.test(raw)) return undefined;
  if (raw === 'true' || raw === 'false') return raw === 'true';
  return /^-?\d+$/.test(raw) ? Number(raw) : raw;
};

// The part of YAML this config needs, so there is no dependency: nested maps, scalars and
// inline `[a, b]` lists. Anything else is refused rather than half-read.
export function parseYaml(text) {
  const top = {};
  const open = [{ indent: -1, map: top }];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/(^|\s)#.*$/, '').trimEnd();
    if (!line.trim()) return;
    const fail = () => { throw new PlaybookError(`line ${i + 1} isn't something this config supports`); };
    const m = line.match(/^( *)(?:"([^"]+)"|([^\s"':[\]{}-][^:]*?)):(?:\s+(.*))?$/) ?? fail();
    const indent = m[1].length;
    const key = m[2] ?? m[3];
    const value = (m[4] ?? '').trim();
    while (open.at(-1).indent >= indent) open.pop();
    const { map } = open.at(-1);
    // A line nested under a scalar has no map to go in.
    if (key === '__proto__' || !map || Object.hasOwn(map, key)) fail();
    if (!value) {
      map[key] = {};
      open.push({ indent, map: map[key] });
      return;
    }
    if (value.startsWith('[')) {
      if (!value.endsWith(']')) fail();
      const items = value.slice(1, -1).split(',').map((v) => v.trim()).filter(Boolean).map(scalar);
      // A quoted item holding a comma would have split into unbalanced pieces, and
      // scalar() returns undefined for those: refuse rather than carry a hole.
      if (items.includes(undefined)) fail();
      map[key] = items;
    } else if (/^[{|>&*!]/.test(value)) fail();
    else map[key] = scalar(value) ?? fail();
    open.push({ indent, map: null });
  });
  return top;
}

export const expand = (value, env) => value.replace(/^~(?=\/|$)/, env.HOME);

export function loadConfig(env) {
  const file = env.PLAYBOOK_CONFIG || path.join(env.HOME, '.config', 'playbook', 'config.yml');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return defaults();
    throw new PlaybookError(`${file}: ${e.message}`);
  }
  let given;
  try {
    given = parseYaml(text);
  } catch (e) {
    throw new PlaybookError(`${file}: ${e.message}`);
  }
  const config = defaults();
  for (const [key, value] of Object.entries(given)) {
    const want = config[key];
    if (want === undefined) throw new PlaybookError(`${file}: unknown key "${key}"`);
    if (typeof value !== typeof want || Array.isArray(value) !== Array.isArray(want)) {
      throw new PlaybookError(`${file}: "${key}" has the wrong kind of value`);
    }
    config[key] = value;
  }
  // TODO(LAR-858): sub-fields are checked for truthiness only — `path: 2026` crashes later in
  // expand(); require strings for path/url/parent/token_env and a plain map for front_matter.
  // Also print the resolved config file (PLAYBOOK_CONFIG above) on check/publish, so a
  // redirected trust root is at least visible.
  for (const [name, d] of Object.entries(config.destinations)) {
    if (!TYPES.includes(d?.type)) {
      throw new PlaybookError(`${file}: destination "${name}" needs a type: ${TYPES.join(', ')}`);
    }
    const missing = REQUIRED[d.type].filter((key) => !d[key]);
    if (missing.length) throw new PlaybookError(`${file}: destination "${name}" needs ${missing.join(' and ')}`);
    // 'no' and 'false' are strings here, and a truthy string would quietly publish a secret gist.
    if (d.type === 'gist' && 'public' in d && typeof d.public !== 'boolean') {
      throw new PlaybookError(`${file}: destination "${name}" public must be true or false`);
    }
    if (d.type === 'artifact') {
      if ('kind' in d && !ARTIFACT_KINDS.includes(d.kind)) {
        throw new PlaybookError(`${file}: destination "${name}" kind must be one of ${ARTIFACT_KINDS.join(', ')}`);
      }
      if ('dir' in d && typeof d.dir !== 'string') {
        throw new PlaybookError(`${file}: destination "${name}" dir must be a path, like ~/pages`);
      }
    }
  }
  for (const [label, pattern] of Object.entries(config.private)) {
    // A label naming a built-in would replace it — silently opening the one gate
    // that stands between a draft and a public gist. Refuse the collision.
    if (BUILTIN_LABELS.includes(label)) {
      throw new PlaybookError(`${file}: "${label}" names a built-in pattern and can't be replaced; rename your label`);
    }
    // An empty or map value would become RegExp("[object Object]") — a character
    // class matching almost every line, blocking every publish under a mystery label.
    if (typeof pattern !== 'string') {
      throw new PlaybookError(`${file}: the pattern for "${label}" must be a quoted regular expression`);
    }
    try {
      RegExp(pattern);
    } catch {
      throw new PlaybookError(`${file}: the pattern for "${label}" isn't a valid regular expression`);
    }
  }
  return config;
}
