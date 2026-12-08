#!/usr/bin/env node
// The toolkit's layer over upstream /explain-diff: where a page is written and
// how it is opened.
//
//   share.mjs path --owner O --repo R --key K   print the page path, make its folder
//   share.mjs local <page.html> [--no-open]     check the page, then serve it through /browse
//                                               and open it (exit 1 if it fails the check)
//   share.mjs key --kind K --mode M [--number N | --branch B | --from F --to T | --sha S]
//                                               print the page key for a target
//   share.mjs mermaid <page.html>               inline the diagram runtime, in place
//
// EXPLAIN_DIFF_STATE_DIR overrides the state root (default
// ~/.claude/state/explain-diff); EXPLAIN_DIFF_BROWSE_DIR overrides where the
// sibling browse skill lives. Both exist for tests.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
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

// Nothing renders <pre class="mermaid"> for a page: without a loader every diagram
// shows as its source text. So the page carries its own, and still works once it's
// published somewhere /browse isn't. The runtime and the mermaid pin are /browse's
// (browse/mermaid-loader.mjs), inlined rather than linked; `loader` is that module,
// or null when the browse skill isn't installed.
//
// Returns the page with the runtime before </body> when it has a mermaid block, and
// without one when it doesn't. A second pass replaces the first's scripts, so it is
// safe to re-run after an edit.
//
// The inlined part sits between two marker comments, as the last thing before
// </body>, and is found again by that position, never by searching the page for the
// markers: a page explains a diff, and the diff's text (this file's, say) can hold
// anything, markers included.
const OPEN = '<!-- explain-diff:mermaid -->';
const CLOSE = '<!-- /explain-diff:mermaid -->';

// Where the inlined part starts and ends in the page, or null when it has none.
function inlinedSpan(page) {
  const body = page.lastIndexOf('</body>');
  const close = body < 0 ? -1 : page.lastIndexOf(CLOSE, body);
  if (close < 0 || page.slice(close + CLOSE.length, body).trim() !== '') return null;
  const open = page.lastIndexOf(OPEN, close);
  return open < 0 ? null : [open, body];
}

// The inlined part itself, for check-page.mjs to inspect; null when the page has none.
export function inlinedMermaid(page) {
  const span = inlinedSpan(page);
  return span ? page.slice(...span) : null;
}

// The source of every mermaid block on the page: what the runtime's `pre.mermaid`
// selector will draw. Comments and scripts aren't page content (the template's own
// header comment spells out a block, and quiz data may quote one), so they're dropped
// first. check-page.mjs counts blocks with this too, so the two can't disagree about
// whether a page needs the runtime.
const NOT_CONTENT = /<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script>/g;
const MERMAID_BLOCK = /<pre\b[^>]*\bclass=(["'])(?:(?!\1).)*(?<![\w-])mermaid(?![\w-])(?:(?!\1).)*\1[^>]*>([\s\S]*?)<\/pre>/g;
export const mermaidBlocks = (page) => [...page.replace(NOT_CONTENT, '').matchAll(MERMAID_BLOCK)].map((m) => m[2]);

export function inlineMermaid(page, loader) {
  const span = inlinedSpan(page);
  const html = span ? page.slice(0, span[0]) + page.slice(span[1]) : page;
  if (mermaidBlocks(html).length === 0) return html;
  if (!loader) throw new Error('the page has mermaid diagrams, and drawing them needs the browse skill (its mermaid-loader.mjs) installed beside this one; install it, or redraw the diagrams as inline SVG');
  const end = html.lastIndexOf('</body>');
  if (end < 0) throw new Error('the page has no </body> to put the diagram runtime before');
  // The template's theme switch sets html[data-theme] for Light and Dark and removes
  // it for System, where the OS setting decides and changes without touching <html>.
  const scripts = `${OPEN}
<script>
${loader.MERMAID_RUNTIME}
window.explainDiffMermaid = function (mermaid) {
  var root = document.documentElement;
  var system = window.matchMedia("(prefers-color-scheme: dark)");
  return window.mermaidRuntime(mermaid, {
    isDark: function () {
      var choice = root.getAttribute("data-theme");
      return choice ? choice === "dark" : system.matches;
    },
    attribute: "data-theme",
    media: system,
    event: "explain-diff:mermaid-rendered",
    label: "explain-diff",
  });
};
</script>
${loader.mermaidLoader('window.explainDiffMermaid')}
${CLOSE}
`;
  return html.slice(0, end) + scripts + html.slice(end);
}

export async function loadMermaid() {
  const file = join(browseDir(), 'mermaid-loader.mjs');
  return existsSync(file) ? import(pathToFileURL(file).href) : null;
}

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

async function main(argv) {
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
    // Check before opening, so a page that fails check-page never reaches a
    // reader even when the caller skipped the check. Run as its own process:
    // check-page.mjs imports this file, so importing it back from here would
    // wait on itself.
    const c = spawnSync(process.execPath, [join(HERE, 'check-page.mjs'), page], { encoding: 'utf8' });
    if (c.status !== 0) {
      process.stderr.write(c.stdout + c.stderr);
      if (c.status === 1) console.error(`not opened: ${page} fails check-page. Fix the problems above, then run share.mjs local again.`);
      return c.status ?? 1;
    }
    const ctl = join(browseDir(), 'browse-ctl.mjs');
    if (!existsSync(ctl)) { console.log(`page: ${page}`); return 0; }
    const r = spawnSync(process.execPath, [ctl, 'ensure', page, ...(args.includes('--no-open') ? [] : ['--open'])], { stdio: 'inherit' });
    return r.status ?? 1;
  }
  if (cmd === 'mermaid') {
    const page = args[0];
    if (!page || args.length > 1) { console.error('usage: share.mjs mermaid <page.html>'); return 2; }
    let html;
    try { html = readFileSync(page, 'utf8'); } catch (e) { console.error(`can't read ${page}: ${e.message}`); return 2; }
    const out = inlineMermaid(html, await loadMermaid());
    if (out !== html) writeFileSync(page, out);
    return 0;
  }
  console.error('usage: share.mjs (path --owner O --repo R --key K | local <page.html> [--no-open] | key --kind K --mode M ... | mermaid <page.html>)');
  return 2;
}

// import.meta.url is realpathed by Node, argv[1] is not: through the symlink the
// global install creates they differ, so compare real paths.
const isMain = process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (isMain) {
  try { process.exitCode = await main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 1; }
}
