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
//   share.mjs decide [<target>] [--unattended]  print, as one JSON line, whether the page may be
//                                               published: {action: ask|auto|local, reason?, warning?}.
//                                               <target> is a PR number or URL, a branch, A..B, a
//                                               sha, or absent for the working tree. Exits 0
//                                               whatever the decision. For a PR it adds `artifact`,
//                                               the same shape, for the `artifact` command.
//   share.mjs publish <page.html> --owner O --repo R --key K [--pr N] [--target T] [--unattended]
//                                               re-check the page and the publish gates, push the
//                                               page to the Pages repo and comment its URL on the
//                                               PR. Prints `published <url>` or `local <path>:
//                                               <reason>`. Never prompts: the overlay asks first.
//   share.mjs artifact <page.html> --owner O --repo R --key K --pr N --head SHA [--unattended]
//                                               draw the page's diagrams into a copy and attach it
//                                               to the PR with gh pr-artifact, tied to the commit
//                                               the page explains (its full sha). Prints
//                                               `attached <url>` or `local <path>: <reason>`.
//                                               Never prompts, never installs the extension.
//   share.mjs setup-pages [--unattended]        create the public Pages repo (robots.txt, index.html)
//                                               and enable Pages from main; refuses unattended.
//
// EXPLAIN_DIFF_STATE_DIR overrides the state root (default
// ~/.claude/state/explain-diff); EXPLAIN_DIFF_BROWSE_DIR overrides where the
// sibling browse skill lives, and EXPLAIN_DIFF_EXPORT_DIR the sibling
// check-mermaid-artifact skill. EXPLAIN_DIFF_CONFIG overrides the config file
// (default ~/.config/orchx-maker/config.yml) and EXPLAIN_DIFF_PAGES_REMOTE the
// Pages repo's clone URL. All of them exist for tests.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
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
const exportDir = () => process.env.EXPLAIN_DIFF_EXPORT_DIR || join(HERE, '..', '..', '..', 'check-mermaid-artifact');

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

// The text a browser reads from a block, for the entities a page escapes with.
const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: '\u00a0' };
const textOf = (html) => html.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec, hex, name) =>
  (dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ENTITIES[name] ?? all));

// A drawing goes into the page as markup, so it may carry nothing that runs or loads.
const UNSAFE_SVG = /<script\b|@import|\son\w+\s*=|\b(?:src|href)\s*=\s*["']?\s*(?:https?:|\/\/|javascript:|data:)|url\(\s*["']?\s*(?:https?:|\/\/)/i;

// The page with every mermaid block already drawn, for somewhere that runs a page's own
// scripts but loads none, as GitHub's pull request artifacts do (seen 2026-12-25: the
// quiz worked and the diagrams stayed source text). `render(source, id)` returns an SVG.
//
// The panel stays light in dark mode. A drawing has one set of colors, and restyling it
// from here would mean a rule for every part of every diagram type.
export function drawMermaid(page, render) {
  const span = inlinedSpan(page);
  const html = span ? page.slice(0, span[0]) + page.slice(span[1]) : page;
  let n = 0;
  // Comments and scripts are matched first, so a block named inside one is skipped.
  const out = html.replace(new RegExp(`${NOT_CONTENT.source}|${MERMAID_BLOCK.source}`, 'g'), (all, _quote, source) => {
    if (source === undefined) return all;
    n += 1;
    const svg = render(textOf(source), `diagram-${n}`);
    if (UNSAFE_SVG.test(svg)) throw new Error(`diagram ${n} was drawn with a script or an outside link in it, so it can't go into the page`);
    return `<div class="drawn">${svg}</div>`;
  });
  if (n === 0) return html;
  const end = out.lastIndexOf('</body>');
  const style = '<style>.drawn { background: #fff; color: #333; border-radius: 4px; padding: 0.75rem; } .drawn svg { display: block; margin: 0 auto; height: auto; }</style>\n';
  return end < 0 ? out + style : out.slice(0, end) + style + out.slice(end);
}

// Draws through check-mermaid-artifact, which holds the mermaid-cli pin and finds Chrome.
const svgRenderer = (dir) => (source, id) => {
  const script = join(exportDir(), 'scripts', 'mermaid-export.py');
  if (!existsSync(script)) throw new Error('drawing the diagrams needs the check-mermaid-artifact skill installed beside this one');
  const src = join(dir, `${id}.mmd`);
  writeFileSync(src, source);
  const r = spawnSync('python3', [script, src, '--format', 'svg', '--out', dir], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`couldn't draw the diagrams: ${(r.stderr || r.error?.message || '').trim()}`);
  return readFileSync(join(dir, `${id}.svg`), 'utf8').replace(/^<\?xml[^>]*\?>\s*/, '');
};

export async function loadMermaid() {
  const file = join(browseDir(), 'mermaid-loader.mjs');
  return existsSync(file) ? import(pathToFileURL(file).href) : null;
}

// ---- Publish gates --------------------------------------------------------
// Whether a page may leave this machine. Pure decision first, fact-gathering
// second, so the table of gates is testable without a repo or a network.

const isPublic = (r) => String(r.visibility).toLowerCase() === 'public';
const isSecurity = (label) => /security/i.test(label);

// facts: {repos: [{visibility}], checked: [slug] (the repos gh was asked about), uncommitted, unpushed, isDraft, labels, unattended,
// pagesRepoExists}. `repos` is the base repo, plus the head repo for a fork PR.
// `labels` null/undefined means the lookup failed (a non-PR target has none, and
// gatherFacts gives it []).
//
// The never-publish gates come first, in a fixed order, and the first to fail
// wins, so the reason is always the most fundamental one. They apply attended
// and unattended alike: a person's "yes" doesn't make a private repo's page safe.
export function publishDecision(facts) {
  const local = (reason) => ({ action: 'local', reason });
  // Pages publishing is github.com-only, and gh would answer for the wrong host.
  if (facts.foreignHost) return local(`The PR is on ${facts.foreignHost}, and pages are only published for github.com, so the page stays local.`);
  if (facts.repos.some((r) => r.visibility == null)) {
    return local("gh couldn't confirm the repo's visibility, so the page stays local. Check `gh auth status`, then try again.");
  }
  if (!facts.repos.every(isPublic)) {
    return local('The repo (or, for a fork PR, one side of it) is private or internal, so the page stays local.');
  }
  if (facts.uncommitted) return local('The working tree has uncommitted changes the page would describe; commit them first.');
  if (facts.unpushed) return local("The commits aren't on a remote yet; push them first.");

  const labelsKnown = Array.isArray(facts.labels);
  const security = labelsKnown && facts.labels.some(isSecurity);
  if (facts.unattended) {
    // Unattended has no one to catch a surprise, so anything doubtful keeps the
    // page local, and the Pages repo is never created behind anyone's back.
    if (!labelsKnown) return local("The PR's labels couldn't be checked, so it can't be ruled out as a security fix; the page stays local.");
    if (security) return local('The PR has a security label, so the page stays local.');
    if (!facts.pagesRepoExists) return local("The Pages repo doesn't exist, and an unattended run never creates it.");
    return { action: 'auto' };
  }
  // A draft alone doesn't block even unattended; attended, it only earns a warning.
  const warn = [];
  if (!labelsKnown) warn.push("the PR's labels couldn't be checked, so it may be a draft or carry a security label");
  else {
    if (facts.isDraft) warn.push('the PR is a draft');
    if (security) warn.push('the PR has a security label');
  }
  return warn.length ? { action: 'ask', warning: `Publishing makes the page public: ${warn.join(' and ')}.` } : { action: 'ask' };
}

// Whether a PR's page may be attached to the PR itself. Unlike Pages, that needs no
// public repo: an artifact is seen by exactly the people who can see the PR.
export function artifactDecision(facts) {
  const local = (reason) => ({ action: 'local', reason });
  if (facts.target.kind !== 'pr') return local('Only a PR has artifacts.');
  if (facts.foreignHost) return local(`The PR is on ${facts.foreignHost}, and pages are only attached on github.com.`);
  if (!facts.prFound) return local("gh couldn't see the PR. Check `gh auth status`, then try again.");
  if (facts.unattended) return local('An unattended run never attaches a page to a PR.');
  if (!facts.hasArtifacts) return local('Attaching needs a GitHub preview extension: `gh extension install github/gh-pr-artifact`.');
  const warn = [];
  if (!facts.ownPr) warn.push("the PR is someone else's");
  const everyoneCanRead = facts.repos.some((r) => r.visibility == null || isPublic(r));
  if (everyoneCanRead && (!Array.isArray(facts.labels) || facts.labels.some(isSecurity))) {
    warn.push('the PR has a security label, or its labels could not be read, and the repo may be public');
  }
  return warn.length ? { action: 'ask', warning: `Before attaching: ${warn.join(', and ')}.` } : { action: 'ask' };
}

// Spawns a real binary. `gh` and `git` share this shape so tests inject stubs for both.
const spawner = (bin) => async (args) => {
  const r = spawnSync(bin, args, { encoding: 'utf8' });
  return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};

const parseJson = (res) => {
  if (res.code !== 0) return null;
  try { return JSON.parse(res.stdout); } catch { return null; }
};

// The owner/name a github.com PR URL belongs to, or null.
const slugOf = (url) => /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/\d+$/.exec(url ?? '')?.[1] ?? null;

// The ref whose commit the page describes: a range by its tip, a branch by its own
// name, anything else (a commit, the working tree) at HEAD or the given sha.
const headRef = (t) => (t.kind === 'range' ? t.to : t.kind === 'commit' ? t.sha : t.kind === 'branch' ? t.branch : 'HEAD');

// The git remote whose URL is github.com's owner/name, in https or ssh form, or null.
async function remoteFor(git, slug) {
  if (!slug) return null;
  const esc = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const url = new RegExp(`github\\.com[:/]${esc}(?:\\.git)?/?$`, 'i');
  const r = await git(['remote', '-v']);
  if (r.code !== 0) return null;
  for (const line of r.stdout.split('\n')) {
    const [name, u] = line.split(/\s+/);
    if (name && u && url.test(u)) return name;
  }
  return null;
}

export async function gatherFacts(target, { gh = spawner('gh'), git = spawner('git'), pagesRepo } = {}) {
  if (target.host && target.host !== 'github.com') {
    // Ask nothing: every gh call would go to the default host, not this one.
    return { target, repos: [], checked: [], foreignHost: target.host, uncommitted: false, unpushed: false, isDraft: false, labels: [], pagesRepoExists: false };
  }
  const visibilityOf = async (slug) => {
    const v = parseJson(await gh(['repo', 'view', ...(slug ? [slug] : []), '--json', 'visibility']));
    return typeof v?.visibility === 'string' ? v.visibility : null;
  };

  let repos, isDraft = false, labels = [], sha = null, prFound = false, ghSlug = null, checked = [];
  let ownPr = false, hasArtifacts = false, login = null;
  const viewer = async () => (login ??= (await gh(['api', 'user', '--jq', '.login'])).stdout.trim());
  if (target.kind === 'pr') {
    // A PR URL names its repo; without --repo gh would look in the current directory's.
    const repoFlag = target.repo ? ['--repo', target.repo] : [];
    const pr = parseJson(await gh(['pr', 'view', String(target.number), ...repoFlag, '--json', 'url,author,headRepository,isCrossRepository,isDraft,labels,headRefOid']));
    if (!pr) {
      // Without the PR we know nothing: unknown visibility and labels both fail closed.
      repos = [{ visibility: null }];
      labels = null;
    } else {
      prFound = true;
      isDraft = Boolean(pr.isDraft);
      labels = Array.isArray(pr.labels) ? pr.labels.map((l) => l.name) : null;
      sha = pr.headRefOid || null;
      ownPr = Boolean(pr.author?.login) && pr.author.login === await viewer();
      hasArtifacts = /\bgithub\/gh-pr-artifact\b/.test((await gh(['extension', 'list'])).stdout);
      // A fork PR publishes the contents of both repos, so both must be public.
      // gh has no field for the base repo, but a PR's URL always names it.
      const slugs = [slugOf(pr.url), ...(pr.isCrossRepository ? [pr.headRepository?.nameWithOwner || null] : [])];
      checked = slugs.filter(Boolean);
      repos = [];
      for (const slug of slugs) repos.push({ visibility: slug ? await visibilityOf(slug) : null });
    }
  } else {
    const v = parseJson(await gh(['repo', 'view', '--json', 'nameWithOwner,visibility']));
    repos = [{ visibility: typeof v?.visibility === 'string' ? v.visibility : null }];
    ghSlug = v?.nameWithOwner || null;
    checked = ghSlug ? [ghSlug] : [];
    const ref = headRef(target);
    const r = await git(['rev-parse', ref]);
    sha = r.code === 0 ? r.stdout.trim() || null : null;
  }

  // "Not on a remote" means no remote-tracking ref contains the commit. An unknown
  // commit can't be shown to be pushed, so it counts as unpushed. A PR's head is on
  // GitHub by definition, and the page explains the diff as GitHub has it, so a PR
  // whose lookup succeeded is pushed and local git is never asked (it may not even
  // be the PR's repo). A failed lookup is refused earlier, by the visibility gate.
  let unpushed = target.kind === 'pr' ? !prFound : true;
  if (target.kind !== 'pr' && sha) {
    // Pushed to the remote of the repo gh judged public, not to just any remote:
    // a commit only on a private second remote must not count.
    const remote = await remoteFor(git, ghSlug);
    if (remote) {
      const r = await git(['branch', '-r', '--contains', sha, '--list', `${remote}/*`]);
      unpushed = r.code !== 0 || r.stdout.trim() === '';
    }
  }

  // Only the working-tree target describes uncommitted work; a dirty tree is
  // irrelevant to a PR, branch, range or commit, which are all committed.
  const uncommitted = target.kind === 'worktree' && (await git(['status', '--porcelain'])).stdout.trim() !== '';

  let pagesRepoExists = false;
  if (!pagesRepo) {
    if (await viewer()) pagesRepo = `${login}/explainers`;
  }
  if (pagesRepo) pagesRepoExists = (await gh(['repo', 'view', pagesRepo])).code === 0;

  return { target, repos, checked, uncommitted, unpushed, isDraft, labels, pagesRepoExists, prFound, ownPr, hasArtifacts, head: sha };
}

// ---- Pages repo: config, push, PR comment ---------------------------------

const configPath = () => process.env.EXPLAIN_DIFF_CONFIG || join(homedir(), '.config', 'orchx-maker', 'config.yml');

// The one key we read, `explain-diff.pages_repo`, from a file of this shape:
//
//   explain-diff:
//     pages_repo: owner/name
//
// A missing file or key gives {pagesRepo: null}, and the caller falls back to
// `<gh-user>/explainers`. Hand-rolled on purpose: one key isn't worth a YAML
// dependency. A value that isn't owner/name throws, since it would be joined
// into a URL and a clone path.
export function readConfig(path = configPath()) {
  let text;
  try { text = readFileSync(path, 'utf8'); } catch { return { pagesRepo: null }; }
  let inSection = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(#|$)/.test(line)) continue;
    if (/^\S/.test(line)) { inSection = /^explain-diff\s*:\s*(#.*)?$/.test(line); continue; }
    const m = inSection && /^\s+pages_repo\s*:\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    const value = m[1].replace(/\s+#.*$/, '').replace(/^(["'])(.*)\1$/, '$2');
    if (!value) return { pagesRepo: null };
    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(value) || value.split('/').some((p) => p === '.' || p === '..')) {
      throw new Error(`explain-diff.pages_repo must be owner/name, got ${JSON.stringify(value)} in ${path}`);
    }
    return { pagesRepo: value };
  }
  return { pagesRepo: null };
}

// The configured Pages repo, or `<gh-user>/explainers`; null when neither is known.
async function resolvePagesRepo(gh) {
  const { pagesRepo } = readConfig();
  if (pagesRepo) return pagesRepo;
  const login = (await gh(['api', 'user', '--jq', '.login'])).stdout.trim();
  return login ? `${login}/explainers` : null;
}

export const pagesUrl = (pagesRepo, owner, repo, key) => {
  const [pagesOwner, pagesName] = pagesRepo.split('/');
  return `https://${pagesOwner.toLowerCase()}.github.io/${pagesName}/${segment('owner', owner)}/${segment('repo', repo)}/${segment('key', key)}.html`;
};

// The copy gets noindex so search engines skip it; the original page is untouched.
// The tag goes at the start of the document, after a leading doctype (anything
// before a doctype puts the browser in quirks mode). It is never placed by
// searching for a tag: the page inlines scripts, and `<html>` or `<head>` can
// appear inside a JS comment there, where an injected newline would end the comment
// and leave the tag as a syntax error.
export function withNoindex(html) {
  if (/<meta\b[^>]*\bname=["']robots["']/i.test(html)) return html;
  const tag = '<meta name="robots" content="noindex">';
  const doctype = /^\uFEFF?\s*<!doctype\b[^>]*>/i.exec(html);
  if (!doctype) return `${tag}\n${html}`;
  const at = doctype[0].length;
  return `${html.slice(0, at)}\n${tag}${html.slice(at)}`;
}

// Runs git in the Pages clone. GIT_CEILING_DIRECTORIES keeps git's repo discovery
// from walking up out of a broken clone into whatever checkout holds the state
// dir: the sync below resets and cleans, and must never reach a parent repo.
const cloneEnv = (dir) => {
  const parent = dirname(dir);
  return { ...process.env, GIT_CEILING_DIRECTORIES: existsSync(parent) ? realpathSync(parent) : parent };
};
const rawGit = (dir, args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: cloneEnv(dir) });
// Throws with git's own message on failure.
const gitIn = (dir) => (args) => {
  const r = rawGit(dir, args);
  if (r.status !== 0) throw new Error(`git ${args[0]} failed in the Pages clone: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout;
};

// The Pages clone under the state dir, made to match the configured remote's
// main exactly. It is a cache, so nothing local is trusted: a changed remote URL
// is re-pointed, unpushed commits and stray files are discarded, and a remote
// with no main yet (a brand-new repo) gets a fresh clone.
//
// `main` is the Pages contract: setup-pages enables Pages from main, so main is
// the only branch read and pushed.
function syncPagesClone(pagesRepo) {
  const dir = join(stateDir(), 'pages-repo');
  const remote = process.env.EXPLAIN_DIFF_PAGES_REMOTE || `https://github.com/${pagesRepo}.git`;
  const fresh = () => {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dirname(dir), { recursive: true });
    const r = spawnSync('git', ['clone', remote, dir], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`couldn't clone ${remote}: ${r.stderr.trim()}. If the Pages repo doesn't exist yet, run share.mjs setup-pages.`);
  };
  // Only a directory that is itself the root of its own repo is trusted. A bare
  // `.git` check passes for an empty or half-written one (a killed clone), and
  // git would then act on the repo above it.
  const isOwnRepo = () => {
    if (!existsSync(join(dir, '.git'))) return false;
    const top = rawGit(dir, ['rev-parse', '--show-toplevel']);
    return top.status === 0 && realpathSync(top.stdout.trim()) === realpathSync(dir);
  };
  if (!isOwnRepo()) { fresh(); if (!isOwnRepo()) throw new Error(`${dir} isn't a git repo of its own after cloning; remove it and try again.`); }
  const git = gitIn(dir);
  if (git(['remote', 'get-url', 'origin']).trim() !== remote) git(['remote', 'set-url', 'origin', remote]);
  const hasMain = rawGit(dir, ['ls-remote', '--exit-code', '--heads', 'origin', 'main']).status === 0;
  if (hasMain) {
    git(['fetch', 'origin']);
    git(['checkout', '-f', '-B', 'main', 'origin/main']);
    git(['reset', '--hard', 'origin/main']);
  } else {
    fresh();
    git(['checkout', '-B', 'main']);
  }
  git(['clean', '-fdx']);
  return { dir, git };
}

// Commit what's staged in the clone, if anything, then push main.
function commitAndPush({ git }, message) {
  if (git(['status', '--porcelain']).trim() !== '') git(['commit', '-m', message]);
  git(['push', 'origin', 'HEAD:main']);
}

// Which args are values of a --flag rather than positionals.
const positional = (args, valueFlags) => args.filter((a, i) => !a.startsWith('--') && !valueFlags.includes(args[i - 1]));

async function publish(args, gh = spawner('gh')) {
  const valueFlags = ['--owner', '--repo', '--key', '--pr', '--target'];
  const unattended = args.includes('--unattended');
  const [page, ...extra] = positional(args, valueFlags);
  const [owner, repo, key, pr] = ['owner', 'repo', 'key', 'pr'].map((n) => flag(args, n));
  if (!page || extra.length || !owner || !repo || !key || (pr !== undefined && !/^\d+$/.test(pr))) {
    console.error('usage: share.mjs publish <page.html> --owner O --repo R --key K [--pr N] [--target T] [--unattended]');
    return 2;
  }
  segment('owner', owner); segment('repo', repo); segment('key', key);

  // Defense in depth: this re-checks what the overlay already did, so a caller
  // that skipped a step still can't push a bad or unsafe page. Same as `local`:
  // check-page runs as its own process.
  const c = spawnSync(process.execPath, [join(HERE, 'check-page.mjs'), page], { encoding: 'utf8' });
  if (c.status !== 0) {
    process.stderr.write(c.stdout + c.stderr);
    if (c.status === 1) console.error(`not published: ${page} fails check-page. Fix the problems above, then run share.mjs publish again.`);
    return c.status ?? 1;
  }

  const pagesRepo = await resolvePagesRepo(gh);
  if (!pagesRepo) { console.error("publish: can't tell which Pages repo to use: set explain-diff.pages_repo in the config, or sign in with `gh auth login`."); return 1; }
  const target = parseTarget(flag(args, 'target') ?? pr);
  const refuse = (reason) => { console.log(`local ${page}: ${reason}`); return 0; };
  if (target.kind === 'pr' && pr !== undefined && String(target.number) !== pr) {
    return refuse(`--pr ${pr} and the target's PR ${target.number} differ, so what was checked isn't what would be commented on.`);
  }
  // The gates are read from the target; a comment on PR N needs PR N's own gates
  // (draft, security label) consulted, which only a PR target does.
  if (pr !== undefined && target.kind !== 'pr') {
    return refuse(`--pr ${pr} was given with a ${target.kind} target, so PR ${pr}'s own gates were never checked; target the PR itself.`);
  }
  // A bare PR number would make gh look in the current directory's repo.
  if (target.kind === 'pr' && !target.repo) target.repo = `${owner}/${repo}`;
  const facts = await gatherFacts(target, { gh, pagesRepo });
  const decision = publishDecision({ ...facts, unattended });
  // Attended, the overlay has already asked, so `ask` is a yes. Unattended has
  // no one to ask, so only `auto` goes through.
  if (decision.action === 'local' || (unattended && decision.action !== 'auto')) {
    console.log(`local ${page}: ${decision.reason ?? 'an unattended run publishes only when nothing needs a decision.'}`);
    return 0;
  }

  // The gates vouch for the repos gh was asked about. The page goes to
  // <owner>/<repo>, so that must be one of them, or a public target could stand in
  // for a private repo's page.
  if (!facts.checked.some((c) => c.toLowerCase() === `${owner}/${repo}`.toLowerCase())) {
    return refuse(`the gates checked ${facts.checked.join(', ') || 'no repo'}, not ${owner}/${repo}, so the page stays local.`);
  }
  const url = pagesUrl(pagesRepo, owner, repo, key);
  const clone = syncPagesClone(pagesRepo);
  const dest = join(clone.dir, owner, repo, `${key}.html`);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, withNoindex(readFileSync(page, 'utf8')));
  clone.git(['add', '--', `${owner}/${repo}/${key}.html`]);
  commitAndPush(clone, `explain: ${owner}/${repo} ${key}`);

  // The push is done, so nothing below may fail the run: the page is live.
  if (pr !== undefined) {
    const slug = `${owner}/${repo}`;
    try {
      const seen = parseJson(await gh(['pr', 'view', pr, '--repo', slug, '--json', 'comments']));
      if (!seen) console.error('publish: warning: could not read the PR comments to look for the link; commenting anyway.');
      if (!(seen?.comments ?? []).some((cm) => String(cm.body).includes(url))) {
        const r = await gh(['pr', 'comment', pr, '--repo', slug, '--body', `Explainer page for this PR: ${url}`]);
        if (r.code !== 0) console.error(`publish: warning: pushed the page but could not comment on ${slug}#${pr}. Link: ${url}`);
      }
    } catch (e) {
      console.error(`publish: warning: pushed the page but the PR comment failed: ${e.message}. Link: ${url}`);
    }
  }
  console.log(`published ${url}`);
  return 0;
}

async function attach(args, gh = spawner('gh')) {
  const [page, ...extra] = positional(args, ['--owner', '--repo', '--key', '--pr', '--head']);
  const [owner, repo, key, pr, head] = ['owner', 'repo', 'key', 'pr', 'head'].map((n) => flag(args, n));
  if (!page || extra.length || !owner || !repo || !key || !/^\d+$/.test(pr ?? '') || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head ?? '')) {
    console.error('usage: share.mjs artifact <page.html> --owner O --repo R --key K --pr N --head <full sha> [--unattended]');
    return 2;
  }
  segment('owner', owner); segment('repo', repo); segment('key', key);
  const slug = `${owner}/${repo}`;
  const checkPage = (file) => spawnSync(process.execPath, [join(HERE, 'check-page.mjs'), file], { encoding: 'utf8' });
  const refuse = (reason) => { console.log(`local ${page}: ${reason}`); return 0; };

  const c = checkPage(page);
  if (c.status !== 0) {
    process.stderr.write(c.stdout + c.stderr);
    console.error(`not attached: ${page} fails check-page. Fix the problems above, then run share.mjs artifact again.`);
    return c.status ?? 1;
  }
  const facts = await gatherFacts({ kind: 'pr', number: pr, repo: slug }, { gh, pagesRepo: readConfig().pagesRepo ?? undefined });
  const decision = artifactDecision({ ...facts, unattended: args.includes('--unattended') });
  if (decision.action === 'local') return refuse(decision.reason);
  // GitHub shows an artifact as describing its commit, so a page about an older one
  // would pass for a description of what's there now.
  if (facts.head !== head) return refuse(`the page explains ${short(head)}, but the PR is now at ${short(facts.head)}. Explain it again first.`);

  const dir = mkdtempSync(join(tmpdir(), 'explain-diff-artifact-'));
  try {
    const drawn = join(dir, 'page.html');
    try { writeFileSync(drawn, drawMermaid(readFileSync(page, 'utf8'), svgRenderer(dir))); } catch (e) { return refuse(e.message); }
    const again = checkPage(drawn);
    if (again.status !== 0) { process.stderr.write(again.stdout + again.stderr); return refuse('the copy with its diagrams drawn fails check-page.'); }
    const r = await gh(['pr-artifact', 'publish', pr, '-R', slug, `${drawn}#${key}`, '--commit', head]);
    // Piped, it prints status, number, name, source and reason, tab-separated.
    const [status, number] = r.stdout.split('\t');
    if (r.code !== 0 || !['created', 'updated'].includes(status) || !/^\d+$/.test(number ?? '')) {
      console.error(`artifact: gh pr-artifact publish failed on ${slug}#${pr}: ${(r.stderr || r.stdout).trim()}`);
      return 1;
    }
    console.log(`attached https://github.com/${slug}/pull/${pr}/artifacts/${number}`);
    return 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function setupPages(args, gh = spawner('gh')) {
  if (args.includes('--unattended')) { console.error('setup-pages: never create the Pages repo unattended; run it from a session a person is in.'); return 1; }
  const pagesRepo = await resolvePagesRepo(gh);
  if (!pagesRepo) { console.error("setup-pages: can't tell which Pages repo to create: set explain-diff.pages_repo in the config, or sign in with `gh auth login`."); return 1; }
  // Converges: each step runs only if it isn't already done, so a re-run after a
  // partial failure finishes the job, and on a finished setup changes nothing.
  const exists = (await gh(['repo', 'view', pagesRepo])).code === 0;
  const done = [];
  if (!exists) {
    const made = await gh(['repo', 'create', pagesRepo, '--public']);
    if (made.code !== 0) { console.error(`setup-pages: gh repo create ${pagesRepo} failed.`); return 1; }
    done.push('created the repo');
  }
  const clone = syncPagesClone(pagesRepo);
  const want = {
    'robots.txt': 'User-agent: *\nDisallow: /\n',
    'index.html': '<!doctype html>\n<meta name="robots" content="noindex">\n<title>Explainers</title>\n',
  };
  for (const [name, text] of Object.entries(want)) {
    if (name === 'robots.txt' || !existsSync(join(clone.dir, name))) writeFileSync(join(clone.dir, name), text);
  }
  clone.git(['add', 'robots.txt', 'index.html']);
  if (clone.git(['status', '--porcelain']).trim() !== '') {
    commitAndPush(clone, 'explain: set up the Pages repo');
    done.push('committed robots.txt and index.html');
  }
  if ((await gh(['api', `repos/${pagesRepo}/pages`])).code !== 0) {
    const pages = await gh(['api', '-X', 'POST', `repos/${pagesRepo}/pages`, '-f', 'source[branch]=main', '-f', 'source[path]=/']);
    if (pages.code !== 0) { console.error(`setup-pages: ${done.join(' and ') || 'nothing else'} done, but enabling Pages failed; run setup-pages again, or enable it from main in the repo's settings.`); return 1; }
    done.push('enabled Pages from main');
  }
  console.log(done.length ? `${pagesRepo}: ${done.join(', ')}` : `${pagesRepo} is already set up; nothing to do.`);
  return 0;
}

// A `decide` argument as the {kind, ...} shape pageKey takes. A bare 7-40 hex
// string is a sha, so a branch named like one needs `A..B` or a longer name.
export function parseTarget(arg) {
  if (arg === undefined) return { kind: 'worktree' };
  if (/^\d+$/.test(arg)) return { kind: 'pr', number: arg };
  if (/^https?:\/\//.test(arg)) {
    const m = /^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#]|$)/.exec(arg);
    if (!m) throw new Error(`not a PR URL: ${arg}`);
    return { kind: 'pr', number: m[4], repo: `${m[2]}/${m[3]}`, host: m[1].toLowerCase() };
  }
  if (arg.includes('..')) {
    const [from, to, ...rest] = arg.split('..');
    if (!from || !to || rest.length) throw new Error(`a range is A..B: ${arg}`);
    return { kind: 'range', from, to };
  }
  if (/^[0-9a-f]{7,40}$/i.test(arg)) return { kind: 'commit', sha: arg };
  return { kind: 'branch', branch: arg };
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
  if (cmd === 'decide') {
    const unattended = args.includes('--unattended');
    const rest = args.filter((a) => a !== '--unattended');
    if (rest.length > 1 || rest.some((a) => a.startsWith('--'))) { console.error('usage: share.mjs decide [<target>] [--unattended]'); return 2; }
    let target;
    try { target = parseTarget(rest[0]); } catch (e) { console.error(`decide: ${e.message}`); return 2; }
    const facts = await gatherFacts(target, { pagesRepo: readConfig().pagesRepo ?? undefined });
    const decision = publishDecision({ ...facts, unattended });
    if (target.kind === 'pr') decision.artifact = artifactDecision({ ...facts, unattended });
    console.log(JSON.stringify(decision));
    return 0;
  }
  if (cmd === 'publish') return publish(args);
  if (cmd === 'artifact') return attach(args);
  if (cmd === 'setup-pages') return setupPages(args);
  console.error('usage: share.mjs (path --owner O --repo R --key K | local <page.html> [--no-open] | key --kind K --mode M ... | mermaid <page.html> | decide [<target>] [--unattended] | publish <page.html> --owner O --repo R --key K ... | artifact <page.html> --owner O --repo R --key K --pr N --head SHA | setup-pages)');
  return 2;
}

// import.meta.url is realpathed by Node, argv[1] is not: through the symlink the
// global install creates they differ, so compare real paths.
const isMain = process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (isMain) {
  try { process.exitCode = await main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 1; }
}
