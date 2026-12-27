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
//                                               published: {action: ask|local, reason?, warning?,
//                                               warningId?}. warningId is the first 12 hex of the
//                                               sha256 of the warning's text.
//                                               <target> is a PR number or URL, a branch, A..B, a
//                                               sha, or absent for the working tree. Exits 0
//                                               whatever the decision. For a PR it adds `artifact`,
//                                               the same shape, for the `artifact` command.
//   share.mjs publish <page.html> --owner O --repo R --key K [--pr N] [--target T] [--head SHA] [--accept-warning ID] [--unattended]
//                                               re-check the page and the publish gates, push the
//                                               page to the Pages repo and comment its URL on the
//                                               PR. Prints `published <url>` or `local <path>:
//                                               <reason>`. Never prompts: the overlay asks first,
//                                               and the warning stops it until --accept-warning ID,
//                                               the warningId of the warning the user said yes to.
//                                               An id for any other warning is refused, and the
//                                               new warning shown with its id.
//   share.mjs unpublish --owner O --repo R --key K [--pr N]
//                                               take a page down: remove it from the Pages repo,
//                                               push, then delete the comment `publish` left on
//                                               PR N if the signed-in user wrote it and it says
//                                               nothing else. Prints `unpublished <url>` or `no
//                                               page at <url>`, or exits 1 with the command for
//                                               a page that differs only in case. Asks
//                                               none of the publish gates, and refuses unattended.
//                                               The page stays in the Pages repo's git history.
//   share.mjs artifact <page.html> --owner O --repo R --key K --pr N --head SHA [--accept-warning ID] [--unattended]
//                                               draw the page's diagrams into a copy and attach it
//                                               to the PR with gh pr-artifact, tied to the commit
//                                               the page explains (its full sha). Prints
//                                               `attached <url>` or `local <path>: <reason>`.
//                                               Never prompts, never installs the extension.
//                                               A warning (a public repo, someone else's PR, a
//                                               security label) stops it until --accept-warning ID.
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
import { createHash } from 'node:crypto';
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
// NOT_CONTENT has no capture groups: drawMermaid joins it with MERMAID_BLOCK, whose \1
// counts from the start of the joined pattern.
const NOT_CONTENT = /<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script>/g;
const MERMAID_BLOCK = /<pre\b[^>]*\bclass=(["'])(?:(?!\1).)*(?<![\w-])mermaid(?![\w-])(?:(?!\1).)*\1[^>]*>([\s\S]*?)<\/pre>/g;
export const mermaidBlocks = (page) => [...page.replace(NOT_CONTENT, '').matchAll(MERMAID_BLOCK)].map((m) => m[2]);

const withoutRuntime = (page) => {
  const span = inlinedSpan(page);
  return span ? page.slice(0, span[0]) + page.slice(span[1]) : page;
};

export function inlineMermaid(page, loader) {
  const html = withoutRuntime(page);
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

// The text a browser reads from escaped markup. A name missing here throws, because
// passing it on as it is would draw the wrong text or stop mermaid parsing the diagram.
const ENTITIES = {
  lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: '\u00a0', rarr: '→', larr: '←', harr: '↔', mdash: '—', ndash: '–',
  hellip: '…', middot: '·', bull: '•', times: '×', ge: '≥', le: '≤', ne: '≠', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', check: '✓',
};
const unescape = (text) => text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]\w*));/gi, (all, dec, hex, name) => {
  if (dec) return String.fromCodePoint(Number(dec));
  if (hex) return String.fromCodePoint(parseInt(hex, 16));
  if (!Object.hasOwn(ENTITIES, name)) throw new Error(`it uses ${all}; write the character itself`);
  return ENTITIES[name];
});
// A block's source as its textContent would give it: a <pre>'s first newline isn't
// content (mermaid's `---` front matter has to come first), and neither are comments.
const sourceOf = (html) => unescape(html.replace(NOT_CONTENT, '').replace(/^\r?\n/, ''));

// A drawing goes into the page as markup, and its labels can come from someone else's
// PR. So only tags that draw are let in, and only what's inside a tag or a <style> is
// judged: a label may say "retry once = true". <foreignObject> would let HTML back in,
// and <set> and <animate> can rewrite a link after it was checked.
const SVG_TAGS = new Set(`svg g defs symbol use style title desc a path rect circle ellipse line polyline polygon text tspan textPath
  marker clipPath mask pattern linearGradient radialGradient stop filter feBlend feColorMatrix feComposite feDropShadow feFlood
  feGaussianBlur feMerge feMergeNode feOffset`.split(/\s+/));
const SVG_TAG = /<\/?([A-Za-z][\w:-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*\/?>/g;

// What makes a drawing unfit for the page, or null.
function unsafeSvg(svg) {
  let problem = null;
  // A backslash could spell `url` or `@import` in a way the patterns wouldn't see.
  const loads = (css) => /@import|\\|url\(\s*(?!["']?#)/i.test(css);
  const styles = [...svg.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((m) => unescape(m[1]));
  if (styles.some(loads)) problem = 'a style that loads something';
  const rest = svg.replace(SVG_TAG, (_all, tag, attrs) => {
    if (!SVG_TAGS.has(tag)) problem ??= `a <${tag}>`;
    for (const [, name, quoted] of attrs.matchAll(/([\w:.-]+)\s*=\s*("[^"]*"|'[^']*')/g)) {
      const value = unescape(quoted.slice(1, -1));
      const link = /^(?:xlink:)?href$/i.test(name) || /^src$/i.test(name);
      if (/^on/i.test(name)) problem ??= `an ${name} handler`;
      else if (link && !value.startsWith('#') && !(tag === 'a' && /^https?:\/\//.test(value))) problem ??= 'an outside reference';
      else if (/url\(/i.test(value) && loads(value)) problem ??= 'a style that loads something';
    }
    return '';
  });
  return problem ?? (rest.includes('<') ? 'markup that can\'t be read' : null);
}

// The page with every mermaid block already drawn, for somewhere that runs a page's own
// scripts but loads none, as GitHub's pull request artifacts do (seen 2026-12-25: the
// quiz worked and the diagrams stayed source text). `render(source, id)` returns an SVG.
//
// The panel stays light in dark mode. A drawing has one set of colors, and restyling it
// from here would mean a rule for every part of every diagram type.
export function drawMermaid(page, render) {
  const html = withoutRuntime(page);
  let n = 0;
  // Comments and scripts are matched first, so a block named inside one is skipped.
  const out = html.replace(new RegExp(`${NOT_CONTENT.source}|${MERMAID_BLOCK.source}`, 'g'), (all, _quote, source) => {
    if (source === undefined) return all;
    n += 1;
    let text;
    try { text = sourceOf(source); } catch (e) { throw new Error(`can't draw diagram ${n}: ${e.message}`); }
    const svg = render(text, `diagram-${n}`);
    const problem = unsafeSvg(svg);
    if (problem) throw new Error(`diagram ${n} was drawn with ${problem} in it, so it can't go into the page`);
    return `<div class="drawn">${svg}</div>`;
  });
  if (n === 0) return html;
  const end = out.lastIndexOf('</body>');
  const style = '<style>.drawn { background: #fff; color: #333; border-radius: 4px; padding: 0.75rem; } .drawn svg { display: block; margin: 0 auto; height: auto; }</style>\n';
  return end < 0 ? out + style : out.slice(0, end) + style + out.slice(end);
}

// Draws through check-mermaid-artifact, which holds the mermaid-cli pin and finds Chrome.
export const svgRenderer = (dir) => (source, id) => {
  const script = join(exportDir(), 'scripts', 'mermaid-export.py');
  if (!existsSync(script)) throw new Error('drawing the diagrams needs the check-mermaid-artifact skill installed beside this one');
  const src = join(dir, `${id}.mmd`);
  writeFileSync(src, source);
  const r = spawnSync('python3', [script, src, '--format', 'svg', '--out', dir], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`couldn't draw the diagrams: ${(r.stderr || r.error?.message || '').trim()}`);
  return readFileSync(join(dir, `${id}.svg`), 'utf8');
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

// facts: {repos: [{visibility}], checked: [slug] (the repos gh was asked about), uncommitted, unpushed, isDraft, labels, ownPr (the signed-in user
// opened the PR), unattended}, and for artifactDecision {target, prFound, hasArtifactExtension}. `head` is the sha the target is at now. `repos` is the base repo, plus the head repo for a fork PR.
// `labels` null/undefined means the lookup failed. A target that isn't a PR takes isDraft,
// labels and ownPr from the PRs its commit is in, and has none of them to warn about when it's in none.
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

  if (facts.unattended) return local('An unattended run never publishes a page: it would be public at once, with nobody to accept the warning.');

  // Being public is itself worth a warning: the page can quote what only its author could read.
  const warn = ['anyone could read the page, including anything it took from tickets, plans or review notes'];
  if (!facts.ownPr) warn.push("the PR is someone else's");
  if (!Array.isArray(facts.labels)) warn.push("the PR's labels couldn't be checked, so it may be a draft or carry a security label");
  else {
    if (facts.isDraft) warn.push('the PR is a draft');
    if (facts.labels.some(isSecurity)) warn.push('the PR has a security label');
  }
  return { action: 'ask', warning: `Publishing makes the page public: ${warn.join('; ')}.` };
}

// Whether a PR's page may be attached to the PR itself. Unlike Pages, that needs no
// public repo: an artifact is seen by exactly the people who can see the PR.
export function artifactDecision(facts) {
  const local = (reason) => ({ action: 'local', reason });
  if (facts.target.kind !== 'pr') return local('Only a PR has artifacts.');
  if (facts.foreignHost) return local(`The PR is on ${facts.foreignHost}, and pages are only attached on github.com.`);
  if (!facts.prFound) return local("gh couldn't see the PR. Check `gh auth status`, then try again.");
  if (facts.unattended) return local('An unattended run never attaches a page to a PR.');
  if (!facts.hasArtifactExtension) return local('Attaching needs a GitHub preview extension: `gh extension install github/gh-pr-artifact`.');
  const warn = [];
  if (!facts.ownPr) warn.push("the PR is someone else's");
  const isKnownPublic = facts.repos.some(isPublic);
  if (isKnownPublic || facts.repos.some((r) => r.visibility == null)) {
    warn.push(`the repo ${isKnownPublic ? 'is' : 'may be'} public, so anyone could read the page, including anything it took from tickets, plans or review notes`);
    if (!Array.isArray(facts.labels)) warn.push("the PR's labels couldn't be checked, so it may carry a security label");
    else if (facts.labels.some(isSecurity)) warn.push('the PR has a security label');
  }
  return warn.length ? { action: 'ask', warning: `Before attaching: ${warn.join('; ')}.` } : { action: 'ask' };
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

const hostOf = (url) => { try { return new URL(url).host; } catch { return null; } };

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

export async function gatherFacts(target, { gh = spawner('gh'), git = spawner('git') } = {}) {
  const foreign = (host) => ({ target, repos: [], checked: [], foreignHost: host, uncommitted: false, unpushed: false, isDraft: false, labels: [], ownPr: true });
  // Ask nothing: every gh call would go to the default host, not this one.
  if (target.host && target.host !== 'github.com') return foreign(target.host);
  const visibilityOf = async (slug) => {
    const v = parseJson(await gh(['repo', 'view', ...(slug ? [slug] : []), '--json', 'visibility']));
    return typeof v?.visibility === 'string' ? v.visibility : null;
  };

  let repos, isDraft = false, labels = [], sha = null, prFound = false, ghSlug = null, checked = [];
  let ownPr = false, hasArtifactExtension = false;
  // The signed-in user's login, asked for at most once; '' when gh can't say.
  let viewerLogin = null;
  const viewer = async () => (viewerLogin ??= (await gh(['api', 'user', '--jq', '.login'])).stdout.trim());
  if (target.kind === 'pr') {
    // A PR URL names its repo; without --repo gh would look in the current directory's.
    const repoFlag = target.repo ? ['--repo', target.repo] : [];
    const pr = parseJson(await gh(['pr', 'view', String(target.number), ...repoFlag, '--json', 'url,author,headRepository,isCrossRepository,isDraft,labels,headRefOid']));
    if (!pr) {
      // Without the PR we know nothing: unknown visibility and labels both fail closed.
      repos = [{ visibility: null }];
      labels = null;
    } else {
      // A bare number is looked up on the current clone's host, which only the URL gives.
      const host = hostOf(pr.url);
      if (host && host !== 'github.com') return foreign(host);
      prFound = true;
      isDraft = Boolean(pr.isDraft);
      labels = Array.isArray(pr.labels) ? pr.labels.map((l) => l.name) : null;
      sha = pr.headRefOid || null;
      ownPr = Boolean(pr.author?.login) && pr.author.login === await viewer();
      hasArtifactExtension = /(^|\t)github\/gh-pr-artifact(\t|$)/m.test((await gh(['extension', 'list'])).stdout);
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
    // The commit may be in a PR that says "security" or "draft", so ask GitHub for its PRs
    // and keep every warning any of them has. Only the tip is asked about: a label on a PR
    // that holds just an earlier commit of the range isn't seen.
    const prs = ghSlug && sha ? parseJson(await gh(['api', `repos/${ghSlug}/commits/${sha}/pulls?per_page=100`])) : null;
    ownPr = true;
    if (!Array.isArray(prs)) labels = null;
    else {
      isDraft = prs.some((p) => p.state === 'open' && p.draft);
      labels = prs.flatMap((p) => p.labels.map((l) => l.name));
      for (const p of prs) if (p.user?.login !== await viewer()) ownPr = false;
    }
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

  return { target, repos, checked, uncommitted, unpushed, isDraft, labels, prFound, ownPr, hasArtifactExtension, head: sha };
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

// What `publish` comments on the PR, and how `unpublish` knows that comment again.
const commentBody = (url) => `Explainer page for this PR: ${url}`;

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
// The variables that name a repo are dropped too: git honors them over `-C` and
// over discovery, so an inherited GIT_DIR would point every command here at
// another repo, and `isOwnRepo` would pass. So are the ones that change how a path is
// matched, or `unpublish` could miss its page or remove another.
const REPO_ENV = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE',
  'GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS'];
const cloneEnv = (dir) => {
  const parent = dirname(dir);
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: existsSync(parent) ? realpathSync(parent) : parent };
  for (const name of REPO_ENV) delete env[name];
  return env;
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
// `cloneHint` ends the error when the clone fails: what to do next depends on the command.
function syncPagesClone(pagesRepo, cloneHint = "If the Pages repo doesn't exist yet, run share.mjs setup-pages.") {
  const dir = join(stateDir(), 'pages-repo');
  const remote = process.env.EXPLAIN_DIFF_PAGES_REMOTE || `https://github.com/${pagesRepo}.git`;
  const fresh = () => {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dirname(dir), { recursive: true });
    const r = spawnSync('git', ['clone', remote, dir], { encoding: 'utf8', env: cloneEnv(dir) });
    if (r.status !== 0) throw new Error(`couldn't clone ${remote}: ${r.stderr.trim()}. ${cloneHint}`);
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

// Its own process: check-page.mjs imports this file, so importing it back from here would
// wait on itself.
const checkPage = (page) => spawnSync(process.execPath, [join(HERE, 'check-page.mjs'), page], { encoding: 'utf8' });

// 0 when the page passes check-page. Otherwise says why, and gives the exit code to stop
// with. Every way out of here runs it, so a caller that skipped the check still can't
// show or send a bad page.
function requireCheckedPage(page, command, notDone) {
  const c = checkPage(page);
  if (c.status === 0) return 0;
  process.stderr.write(c.stdout + c.stderr);
  if (c.status === 1) console.error(`${notDone}: ${page} fails check-page. Fix the problems above, then run share.mjs ${command} again.`);
  return c.status ?? 1;
}

const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// A page about an older commit would pass for a description of what's there now.
const stalePage = (head, now) => `the page explains ${short(head)}, but the PR is now at ${short(now)}. Explain it again first.`;

// Worked out again by both commands, since a label or the repo's visibility may have
// changed since `decide`, or nobody ran it.
//
// The user's yes is to one warning, so --accept-warning carries that warning's id: the
// first 12 hex characters of the sha256 of its exact text. A warning that has changed
// since the user saw it has a different id, and is refused and shown again.
export const warningId = (warning) => createHash('sha256').update(warning).digest('hex').slice(0, 12);
const WARNING_ID = /^[0-9a-f]{12}$/;

// The id given to --accept-warning: undefined when the flag is absent, null when it is
// there without a well-formed id (a usage error).
const acceptedId = (args) => {
  if (!args.includes('--accept-warning')) return undefined;
  const id = flag(args, 'accept-warning');
  return WARNING_ID.test(id ?? '') ? id : null;
};
const ACCEPT_USAGE = '--accept-warning takes the warningId that `decide` printed beside the warning, as 12 hex characters.';

// Null when the caller has accepted this very warning (or there is none to accept).
const notAccepted = (warning, accepted) => {
  if (!warning || accepted === warningId(warning)) return null;
  return `${warning} Show the user this warning, and pass --accept-warning ${warningId(warning)} only if they say yes to it.`;
};

async function publish(args, gh = spawner('gh')) {
  const valueFlags = ['--owner', '--repo', '--key', '--pr', '--target', '--head', '--accept-warning'];
  const [page, ...extra] = positional(args, valueFlags);
  const [owner, repo, key, pr, head] = ['owner', 'repo', 'key', 'pr', 'head'].map((n) => flag(args, n));
  if (!page || extra.length || !owner || !repo || !key || (pr !== undefined && !/^\d+$/.test(pr))) {
    console.error('usage: share.mjs publish <page.html> --owner O --repo R --key K [--pr N] [--target T] [--head <full sha>, required for a PR] [--accept-warning <warningId>] [--unattended]');
    return 2;
  }
  const accepted = acceptedId(args);
  if (accepted === null) { console.error(`publish: ${ACCEPT_USAGE}`); return 2; }
  segment('owner', owner); segment('repo', repo); segment('key', key);

  const failed = requireCheckedPage(page, 'publish', 'not published');
  if (failed) return failed;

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
  if (target.kind === 'pr' && !FULL_SHA.test(head ?? '')) {
    console.error('publish: a PR page needs --head <full sha>, the commit the page explains.');
    return 2;
  }
  // A bare PR number would make gh look in the current directory's repo.
  if (target.kind === 'pr' && !target.repo) target.repo = `${owner}/${repo}`;
  const facts = await gatherFacts(target, { gh });
  const decision = publishDecision({ ...facts, unattended: args.includes('--unattended') });
  if (decision.action === 'local') return refuse(decision.reason);

  // The gates vouch for the repos gh was asked about. The page goes to
  // <owner>/<repo>, so that must be one of them, or a public target could stand in
  // for a private repo's page.
  if (!facts.checked.some((c) => c.toLowerCase() === `${owner}/${repo}`.toLowerCase())) {
    return refuse(`the gates checked ${facts.checked.join(', ') || 'no repo'}, not ${owner}/${repo}, so the page stays local.`);
  }
  // A fork PR's gates cover both repos, but the comment goes to <owner>/<repo>, and
  // PR N exists only in the base repo, the one the PR's URL names. Under the head
  // repo's name the page would be filed there and the comment land on another PR.
  if (target.kind === 'pr' && target.repo.toLowerCase() !== `${owner}/${repo}`.toLowerCase()) {
    return refuse(`the PR is in ${target.repo}, so the page is published under that, not ${owner}/${repo}.`);
  }
  const unseen = notAccepted(decision.warning, accepted);
  if (unseen) return refuse(unseen);
  if (target.kind === 'pr' && facts.head !== head) return refuse(stalePage(head, facts.head));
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
        const r = await gh(['pr', 'comment', pr, '--repo', slug, '--body', commentBody(url)]);
        if (r.code !== 0) console.error(`publish: warning: pushed the page but could not comment on ${slug}#${pr}. Link: ${url}`);
      }
    } catch (e) {
      console.error(`publish: warning: pushed the page but the PR comment failed: ${e.message}. Link: ${url}`);
    }
  }
  console.log(`published ${url}`);
  return 0;
}

// Takes a published page down. It never calls gatherFacts: a repo that has since gone
// private, or that gh can't see, is a reason to remove its page, not to refuse. Nor does
// it rewrite the Pages repo's history, so it can't undo a leak, and it says so.
async function unpublish(args, gh = spawner('gh')) {
  const [owner, repo, key, pr] = ['owner', 'repo', 'key', 'pr'].map((n) => flag(args, n));
  const valueFlags = ['--owner', '--repo', '--key', '--pr'];
  // An ignored flag here would drop a refusal (`--unattended=true`) or leave the comment up (`--pr=7`).
  const unknown = args.some((a) => a.startsWith('--') && ![...valueFlags, '--unattended'].includes(a));
  // Either of these would look for a page that can't exist, and report "no page".
  const slip = [owner, repo, key].some((v) => v?.startsWith('--')) || /\.html$/i.test(key ?? '');
  if (unknown || slip || positional(args, valueFlags).length || !owner || !repo || !key || (args.includes('--pr') && !/^\d+$/.test(pr ?? ''))) {
    console.error('usage: share.mjs unpublish --owner O --repo R --key K [--pr N] (the key has no .html)');
    return 2;
  }
  if (args.includes('--unattended')) { console.error('unpublish: never take a page down unattended; run it from a session a person is in.'); return 1; }
  segment('owner', owner); segment('repo', repo); segment('key', key);
  const pagesRepo = await resolvePagesRepo(gh);
  if (!pagesRepo) { console.error("unpublish: can't tell which Pages repo to use: set explain-diff.pages_repo in the config, or sign in with `gh auth login`."); return 1; }

  const url = pagesUrl(pagesRepo, owner, repo, key);
  const clone = syncPagesClone(pagesRepo, `The page may still be up at ${url}. Check explain-diff.pages_repo in the config and \`gh auth status\`, then try again.`);
  // `:(literal)`, or a key like `*` would match every page in the folder.
  const file = `:(literal)${owner}/${repo}/${key}.html`;
  // Asked of git, not the disk: macOS would find the file under another casing.
  if (clone.git(['ls-files', '--', file]).trim() !== '') {
    // `--cached`, because two pages that differ only in case share one file on macOS, and
    // git then refuses. The next sync cleans up the file this leaves.
    clone.git(['rm', '--quiet', '--cached', '--', file]);
    commitAndPush(clone, `unpublish: ${owner}/${repo} ${key}`);
    console.log(`unpublished ${url}`);
  } else {
    // On macOS, publishing under a second casing of a folder files the page under the first,
    // so "no page" could be false. It may also be another page, so it's named, not removed.
    const near = clone.git(['ls-files', '--', `:(icase,literal)${owner}/${repo}/${key}.html`]).trim();
    if (near) {
      console.error(`unpublish: nothing was removed: no page at ${url}, but the Pages repo has one that differs only in upper and lower case: ${near}. If that's the page, run:`);
      for (const path of near.split('\n')) {
        const [o, n, name] = path.split('/');
        console.error(`  share.mjs unpublish --owner ${o} --repo ${n} --key ${name.replace(/\.html$/i, '')}${pr === undefined ? '' : ` --pr ${pr}`}`);
      }
      return 1;
    }
    console.log(`no page at ${url}, so there was nothing to remove`);
  }
  console.log(`Anything published there is still in ${pagesRepo}'s git history, and may be cached. If the page held a secret, rotate that secret.`);

  // The page is down, so nothing below may fail the run.
  if (pr !== undefined) await deleteComment(gh, `${owner}/${repo}`, pr, url);
  return 0;
}

// Deletes the comment `publish` left on the PR. Only one the signed-in user wrote that
// says exactly what `publish` says: a comment that also discusses the page is theirs to keep.
// Case is ignored, since the link `publish` wrote can have another casing than the page's path.
async function deleteComment(gh, slug, pr, url) {
  const seen = parseJson(await gh(['pr', 'view', pr, '--repo', slug, '--json', 'comments']));
  if (!Array.isArray(seen?.comments)) {
    console.error(`unpublish: warning: could not read the PR's comments, so one may still link the page: https://github.com/${slug}/pull/${pr}`);
    return;
  }
  const lower = (s) => String(s).toLowerCase();
  for (const c of seen.comments.filter((cm) => lower(cm.body).includes(lower(url)))) {
    if (c.viewerDidAuthor !== true || lower(c.body).trim() !== lower(commentBody(url))) {
      console.error(`unpublish: left a comment that has the link, because it's someone else's or says more than the link: ${c.url}`);
      continue;
    }
    // `gh pr view` gives a comment's GraphQL id; the REST one is only in its URL.
    const id = /#issuecomment-(\d+)$/.exec(c.url)?.[1];
    const gone = id && (await gh(['api', '-X', 'DELETE', `repos/${slug}/issues/comments/${id}`])).code === 0;
    if (gone) console.log(`deleted the comment on ${slug}#${pr}`);
    else console.error(`unpublish: warning: could not delete the comment that links the page: ${c.url}`);
  }
}

async function attach(args, gh = spawner('gh')) {
  const [page, ...extra] = positional(args, ['--owner', '--repo', '--key', '--pr', '--head', '--accept-warning']);
  const [owner, repo, key, pr, head] = ['owner', 'repo', 'key', 'pr', 'head'].map((n) => flag(args, n));
  if (!page || extra.length || !owner || !repo || !key || !/^\d+$/.test(pr ?? '') || !FULL_SHA.test(head ?? '')) {
    console.error('usage: share.mjs artifact <page.html> --owner O --repo R --key K --pr N --head <full sha> [--accept-warning <warningId>] [--unattended]');
    return 2;
  }
  const accepted = acceptedId(args);
  if (accepted === null) { console.error(`artifact: ${ACCEPT_USAGE}`); return 2; }
  segment('owner', owner); segment('repo', repo); segment('key', key);
  const slug = `${owner}/${repo}`;
  const refuse = (reason) => { console.log(`local ${page}: ${reason}`); return 0; };

  const failed = requireCheckedPage(page, 'artifact', 'not attached');
  if (failed) return failed;
  const facts = await gatherFacts({ kind: 'pr', number: pr, repo: slug }, { gh });
  const decision = artifactDecision({ ...facts, unattended: args.includes('--unattended') });
  if (decision.action === 'local') return refuse(decision.reason);
  // The gates vouch for the repo in the PR's own URL, so that must be the one named here.
  if (!facts.checked.some((c) => c.toLowerCase() === slug.toLowerCase())) return refuse(`the gates checked ${facts.checked.join(', ') || 'no repo'}, not ${slug}.`);
  const unseen = notAccepted(decision.warning, accepted);
  if (unseen) return refuse(unseen);
  if (facts.head !== head) return refuse(stalePage(head, facts.head));

  const dir = mkdtempSync(join(tmpdir(), 'explain-diff-artifact-'));
  try {
    const drawn = join(dir, 'page.html');
    const html = readFileSync(page, 'utf8');
    let copy;
    try {
      copy = drawMermaid(html, svgRenderer(dir));
    } catch (e) {
      return refuse(e.message);
    }
    writeFileSync(drawn, copy);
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
    const failed = requireCheckedPage(page, 'local', 'not opened');
    if (failed) return failed;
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
    const facts = await gatherFacts(target);
    // The id goes beside the warning, for the caller to hand back to publish or artifact.
    const withId = (d) => (d.warning ? { ...d, warningId: warningId(d.warning) } : d);
    const decision = withId(publishDecision({ ...facts, unattended }));
    if (target.kind === 'pr') decision.artifact = withId(artifactDecision({ ...facts, unattended }));
    console.log(JSON.stringify(decision));
    return 0;
  }
  if (cmd === 'publish') return publish(args);
  if (cmd === 'unpublish') return unpublish(args);
  if (cmd === 'artifact') return attach(args);
  if (cmd === 'setup-pages') return setupPages(args);
  console.error('usage: share.mjs (path --owner O --repo R --key K | local <page.html> [--no-open] | key --kind K --mode M ... | mermaid <page.html> | decide [<target>] [--unattended] | publish <page.html> --owner O --repo R --key K ... | unpublish --owner O --repo R --key K [--pr N] | artifact <page.html> --owner O --repo R --key K --pr N --head SHA | setup-pages)');
  return 2;
}

// import.meta.url is realpathed by Node, argv[1] is not: through the symlink the
// global install creates they differ, so compare real paths.
const isMain = process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (isMain) {
  try { process.exitCode = await main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 1; }
}
