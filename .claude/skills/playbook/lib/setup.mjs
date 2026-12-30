// Adds a destination to the playbook config, so one is a command with flags rather
// than hand-edited YAML. The file stays the user's: this inserts a text block and
// keeps every other line (and takes a .bak first), never a rewrite from the parsed
// copy. A file that no longer parses after the insert is refused before anything is
// written: this config decides where documents get published.
// The block is written in the shape lib/config.mjs parses: two-space indentation,
// inline values only — no block scalars, which that parser refuses by design.
import fs from 'node:fs';
import path from 'node:path';
import { ARTIFACT_KINDS, parseYaml, PlaybookError, REQUIRED, TYPES } from './config.mjs';

const NAME = /^[a-z][a-z0-9-]{0,40}$/;

export const configPath = (env) => env.PLAYBOOK_CONFIG || path.join(env.HOME, '.config', 'playbook', 'config.yml');

export function destinationBlock(name, type, o = {}) {
  if (!NAME.test(o.name ?? name ?? '')) {
    throw new PlaybookError('a destination name is lowercase letters, digits and hyphens, like "press"');
  }
  if (!TYPES.includes(type)) throw new PlaybookError('--type is one of: ' + TYPES.join(', '));
  const flag = (key) => o[key] ?? o[key.replace(/_/g, '-')];
  const missing = REQUIRED[type].filter((key) => !flag(key));
  if (missing.length) {
    throw new PlaybookError('a ' + type + ' destination needs ' + missing.map((k) => '--' + k.replace(/_/g, '-')).join(' and '));
  }
  if (type === 'notion' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(flag('parent'))) {
    throw new PlaybookError('--parent is the page id from the page URL: 36 characters, like 44031362-3069-80a8-ac4b-e68ebf446837');
  }
  if (type === 'notion' && !/^[A-Z][A-Z0-9_]*$/.test(flag('token_env'))) {
    throw new PlaybookError('--token-env is the NAME of the variable holding the token, like NOTION_TOKEN — never the token itself');
  }
  if (type === 'gist' && o.public !== undefined && o.public !== true && o.public !== 'true' && o.public !== false && o.public !== 'false') {
    throw new PlaybookError('--public is a switch: give it or leave it');
  }
  const lines = ['  ' + name + ':', '    type: ' + type];
  if (type === 'gist') lines.push('    public: ' + (o.public === true || o.public === 'true'));
  if (type === 'notion') lines.push('    parent: ' + flag('parent'), '    token_env: ' + flag('token_env'));
  if (type === 'folder') lines.push('    path: ' + flag('path'));
  if (type === 'manual') lines.push('    url: ' + flag('url'));
  if (type === 'artifact') {
    if (o.kind !== undefined) {
      if (!ARTIFACT_KINDS.includes(o.kind)) throw new PlaybookError('--kind is one of: ' + ARTIFACT_KINDS.join(', '));
      lines.push('    kind: ' + o.kind);
    }
    if (flag('path') !== undefined) lines.push('    dir: ' + flag('path'));
  }
  if (o.note) {
    if (/[\r\n#]/.test(o.note)) throw new PlaybookError('--note is one line with no "#" in it');
    lines.push('    # ' + o.note);
  } else {
    lines.push('    # TODO: what this destination is — where it lives, who can read it.');
  }
  return lines.join('\n');
}

// Appends under the destinations: key, keeping every other line byte-for-byte.
export function insertDestination(text, block) {
  const withNl = text.endsWith('\n') ? text : text + '\n';
  const lines = withNl.split('\n');
  const at = lines.findIndex((l) => /^destinations:\s*$/i.test(l));
  if (at < 0) {
    const trimmed = withNl.replace(/\s+$/, '');
    return (trimmed ? trimmed + '\n\n' : '') + 'destinations:\n' + block + '\n';
  }
  let end = lines.findIndex((l, i) => i > at && l.trim() && !l.startsWith(' ') && !l.startsWith('\t'));
  if (end < 0) end = lines.length;
  return [...lines.slice(0, end), block, ...lines.slice(end)].join('\n');
}

export function setup(name, opts, { env, print }) {
  const file = configPath(env);
  const block = destinationBlock(name, opts.type, { ...opts, name });
  let text = '';
  if (fs.existsSync(file)) {
    text = fs.readFileSync(file, 'utf8');
    let parsed;
    try { parsed = parseYaml(text); }
    catch (e) { throw new PlaybookError(file + ': fix it first — setup refuses a config that does not parse (' + e.message + ')'); }
    if (parsed.destinations && Object.hasOwn(parsed.destinations, name)) {
      throw new PlaybookError(file + ' already has a destination "' + name + '"');
    }
  }
  const next = insertDestination(text, block);
  const check = parseYaml(next); // throws before anything is written when the merge would not parse
  if (!check.destinations || !check.destinations[name]) throw new PlaybookError('the inserted block did not land under destinations; nothing written');
  if (fs.existsSync(file)) {
    fs.copyFileSync(file, file + '.bak');
    print('Backed up the old config to ' + file + '.bak');
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, next);
  print('Added "' + name + '" (' + opts.type + ') to ' + file + ':');
  print(block);
  print('It publishes nothing yet — destinations only list what exists. A destination is not ready until its command and token are on this machine.');
  return 0;
}
