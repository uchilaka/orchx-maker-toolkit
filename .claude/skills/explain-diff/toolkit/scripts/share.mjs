#!/usr/bin/env node
// The toolkit's layer over upstream /explain-diff: where a page is written and
// how it is opened.
//
//   share.mjs path --owner O --repo R --key K   print the page path, make its folder
//   share.mjs local <page.html> [--no-open]     serve the page through /browse and open it
//   share.mjs key --kind K --mode M [--number N | --branch B | --from F --to T | --sha S]
//                                               print the page key for a target
//
// EXPLAIN_DIFF_STATE_DIR overrides the state root (default
// ~/.claude/state/explain-diff); EXPLAIN_DIFF_BROWSE_DIR overrides where the
// sibling browse skill lives. Both exist for tests.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

// One path segment, safe to join: lowercase, anything outside [a-z0-9._-]
// collapses to "-", and no leading or trailing "-" or "." (so no ".." either).
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
const short = (sha) => String(sha).slice(0, 7);

export function pageKey(target, mode) {
  switch (target.kind) {
    case 'pr': return `pr-${target.number}-${mode}`;
    case 'branch': return `${slug(target.branch)}-${mode}`;
    case 'range': return `${short(target.from)}..${short(target.to)}-${mode}`;
    case 'commit': return `${short(target.sha)}-${mode}`;
    case 'worktree': return `${slug(target.branch)}-wip-${mode}`;
    default: throw new Error(`unknown target kind: ${target.kind}`);
  }
}

const segment = (name, v) => {
  if (!v || v === '.' || v === '..' || /[/\\]/.test(v)) throw new Error(`unsafe ${name}: ${JSON.stringify(v)}`);
  return v;
};

export function pagePath(stateDir, owner, repo, key) {
  return join(stateDir, 'pages', segment('owner', owner), segment('repo', repo), `${segment('key', key)}.html`);
}

const stateDir = () => process.env.EXPLAIN_DIFF_STATE_DIR || join(homedir(), '.claude', 'state', 'explain-diff');
// share.mjs sits at <skills>/explain-diff/toolkit/scripts, browse at <skills>/browse.
const browseDir = () => process.env.EXPLAIN_DIFF_BROWSE_DIR || join(HERE, '..', '..', '..', 'browse');

const MODES = ['summary', 'teach-me', 'expert'];
// The flags each target kind needs for `key`, as [pageKey property, flag name].
const KEY_FIELDS = {
  pr: [['number', 'number']],
  branch: [['branch', 'branch']],
  range: [['from', 'from'], ['to', 'to']],
  commit: [['sha', 'sha']],
  worktree: [['branch', 'branch']],
};

const flag = (args, name) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? undefined : args[i + 1];
};

function main(argv) {
  const [cmd, ...args] = argv;
  if (cmd === 'key') {
    const kind = flag(args, 'kind');
    const mode = flag(args, 'mode');
    if (!MODES.includes(mode)) { console.error(`key: --mode must be one of ${MODES.join(', ')}`); return 2; }
    const fields = KEY_FIELDS[kind];
    if (!fields) { console.error(`key: --kind must be one of ${Object.keys(KEY_FIELDS).join(', ')}`); return 2; }
    const target = { kind };
    for (const [prop, name] of fields) {
      const v = flag(args, name);
      if (!v) { console.error(`key: --kind ${kind} needs --${name}`); return 2; }
      target[prop] = v;
    }
    console.log(pageKey(target, mode));
    return 0;
  }
  if (cmd === 'path') {
    const file = pagePath(stateDir(), flag(args, 'owner'), flag(args, 'repo'), flag(args, 'key'));
    mkdirSync(dirname(file), { recursive: true });
    console.log(file);
    return 0;
  }
  if (cmd === 'local') {
    const page = args.find((a) => !a.startsWith('--'));
    if (!page) { console.error('usage: share.mjs local <page.html> [--no-open]'); return 2; }
    const ctl = join(browseDir(), 'browse-ctl.mjs');
    if (!existsSync(ctl)) { console.log(`page: ${page}`); return 0; }
    const r = spawnSync(process.execPath, [ctl, 'ensure', page, ...(args.includes('--no-open') ? [] : ['--open'])], { stdio: 'inherit' });
    return r.status ?? 1;
  }
  console.error('usage: share.mjs (path --owner O --repo R --key K | local <page.html> [--no-open] | key --kind K --mode M ...)');
  return 2;
}

// import.meta.url is realpathed by Node, argv[1] is not: through the symlink the
// global install creates they differ, so compare real paths.
const isMain = process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (isMain) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 1; }
}
