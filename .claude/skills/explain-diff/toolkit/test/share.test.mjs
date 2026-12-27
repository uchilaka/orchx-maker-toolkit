// share.mjs: page naming, page paths, and the `local` open step. Every CLI test
// gets its own state dir and a fake browse dir, so nothing real is touched.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, symlinkSync, chmodSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { pageKey, pagePath, inlinedMermaid, inlineMermaid as inline, publishDecision, gatherFacts, parseTarget, readConfig, withNoindex } from "../scripts/share.mjs";
import * as MERMAID from "../../../browse/mermaid-loader.mjs";
import { build } from "./pages.mjs";
import { GH_PR_FIELDS, unknownFields } from "./gh-fields.mjs";

const inlineMermaid = (html) => inline(html, MERMAID);

const SHARE = join(dirname(fileURLToPath(import.meta.url)), "../scripts/share.mjs");
const tmp = () => mkdtempSync(join(tmpdir(), "explain-diff-"));

describe("pageKey", () => {
  test("names a PR by number", () => {
    assert.equal(pageKey({ kind: "pr", number: 52 }, "expert"), "pr-52-expert");
  });
  test("slugs a branch", () => {
    assert.equal(pageKey({ kind: "branch", branch: "feat/x y" }, "summary"), "feat-x-y-summary");
  });
  test("shortens both ends of a range to 7", () => {
    assert.equal(pageKey({ kind: "range", from: "abcdef123", to: "0123456aa" }, "expert"), "abcdef1..0123456-expert");
  });
  test("names a commit by its short sha", () => {
    assert.equal(pageKey({ kind: "commit", sha: "abcdef123456" }, "teach-me"), "abcdef1-teach-me");
  });
  test("names uncommitted work by branch with -wip-", () => {
    assert.equal(pageKey({ kind: "worktree", branch: "LAR-1/Do It" }, "expert"), "lar-1-do-it-wip-expert");
  });
  test("slugs branches and stays one path segment", () => {
    for (const branch of ["a/b/c", "../etc", ".hidden", "//x//", "Feat/\\y", "..", "é/ü"]) {
      const key = pageKey({ kind: "branch", branch }, "expert");
      assert.ok(!key.includes("/") && !key.includes("\\"), `${branch} -> ${key}`);
      assert.ok(!key.startsWith("."), `${branch} -> ${key}`);
    }
  });
});

describe("pagePath", () => {
  test("joins under stateDir/pages", () => {
    assert.equal(pagePath("/s", "o", "r", "k"), join("/s", "pages", "o", "r", "k.html"));
  });
  test("rejects an unsafe owner, repo or key", () => {
    for (const bad of ["", ".", "..", "a/b", "a\\b"]) {
      assert.throws(() => pagePath("/s", bad, "r", "k"), undefined, `owner ${bad}`);
      assert.throws(() => pagePath("/s", "o", bad, "k"), undefined, `repo ${bad}`);
      assert.throws(() => pagePath("/s", "o", "r", bad), undefined, `key ${bad}`);
    }
  });
});

describe("CLI", () => {
  const run = (args, env) => spawnSync(process.execPath, [SHARE, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
  const fakeBrowse = () => {
    const dir = tmp();
    const log = join(dir, "argv.json");
    writeFileSync(join(dir, "browse-ctl.mjs"), `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));`);
    return { dir, log };
  };

  test("path prints the page path and creates its folder", () => {
    const state = tmp();
    const r = run(["path", "--owner", "o", "--repo", "r", "--key", "k"], { EXPLAIN_DIFF_STATE_DIR: state });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), join(state, "pages", "o", "r", "k.html"));
    assert.ok(existsSync(join(state, "pages", "o", "r")));
  });
  test("path works when run through a symlinked skill dir (the global install)", () => {
    const skillDir = join(dirname(SHARE), "..", "..");
    const link = join(tmp(), "explain-diff");
    symlinkSync(skillDir, link);
    const state = tmp();
    const r = spawnSync(process.execPath, [join(link, "toolkit", "scripts", "share.mjs"), "path", "--owner", "o", "--repo", "r", "--key", "k"], { encoding: "utf8", env: { ...process.env, EXPLAIN_DIFF_STATE_DIR: state } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), join(state, "pages", "o", "r", "k.html"));
    assert.ok(existsSync(join(state, "pages", "o", "r")));
  });
  test("key prints pageKey for each kind", () => {
    const cases = [
      [["--kind", "pr", "--number", "52", "--mode", "expert"], "pr-52-expert"],
      [["--kind", "branch", "--branch", "feat/X y", "--mode", "summary"], "feat-x-y-summary"],
      [["--kind", "range", "--from", "abcdef123", "--to", "0123456aa", "--mode", "expert"], "abcdef1..0123456-expert"],
      [["--kind", "commit", "--sha", "abcdef123456", "--mode", "teach-me"], "abcdef1-teach-me"],
      [["--kind", "worktree", "--branch", "LAR-1/Do It", "--mode", "expert"], "lar-1-do-it-wip-expert"],
    ];
    for (const [args, want] of cases) {
      const r = run(["key", ...args]);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), want);
    }
  });
  test("key refuses an unknown mode", () => {
    const r = run(["key", "--kind", "pr", "--number", "1", "--mode", "deep"]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /mode/);
  });
  test("key refuses a missing field for the kind", () => {
    const r = run(["key", "--kind", "range", "--from", "abc1234", "--mode", "expert"]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /--to/);
  });
  test("path rejects a traversing owner", () => {
    const r = run(["path", "--owner", "..", "--repo", "r", "--key", "k"], { EXPLAIN_DIFF_STATE_DIR: tmp() });
    assert.notEqual(r.status, 0);
  });
  // `local` checks the page first: an agent that skips check-page, or gets a
  // silent pass from it, still can't open a page that fails.
  const pageFile = (html) => { const f = join(tmp(), "page.html"); writeFileSync(f, html); return f; };
  const GOOD = build("expert");
  const BAD = build("expert", { placeholders: true });
  test("local hands a passing page to browse ensure --open", () => {
    const { dir, log } = fakeBrowse();
    const f = pageFile(GOOD);
    const r = run(["local", f], { EXPLAIN_DIFF_BROWSE_DIR: dir });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(readFileSync(log, "utf8")), ["ensure", f, "--open"]);
  });
  test("local --no-open leaves --open off", () => {
    const { dir, log } = fakeBrowse();
    const f = pageFile(GOOD);
    run(["local", f, "--no-open"], { EXPLAIN_DIFF_BROWSE_DIR: dir });
    assert.deepEqual(JSON.parse(readFileSync(log, "utf8")), ["ensure", f]);
  });
  test("local refuses a page that fails check-page, and opens nothing", () => {
    const { dir, log } = fakeBrowse();
    const r = run(["local", pageFile(BAD)], { EXPLAIN_DIFF_BROWSE_DIR: dir });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /data-placeholder/);
    assert.match(r.stderr, /check-page/);
    assert.ok(!existsSync(log), "browse was not called");
  });
  test("local refuses a page it can't read", () => {
    const { dir, log } = fakeBrowse();
    const r = run(["local", join(tmp(), "missing.html")], { EXPLAIN_DIFF_BROWSE_DIR: dir });
    assert.equal(r.status, 2);
    assert.ok(!existsSync(log));
  });
  test("local without browse still checks, then prints the path and exits 0", () => {
    const nope = join(tmp(), "nope");
    const f = pageFile(GOOD);
    const r = run(["local", f], { EXPLAIN_DIFF_BROWSE_DIR: nope });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), `page: ${f}`);
    assert.equal(run(["local", pageFile(BAD)], { EXPLAIN_DIFF_BROWSE_DIR: nope }).status, 1);
  });
});

// The diagram runtime is /browse's mermaid-runtime.js, inlined so a published page
// renders its own diagrams. Its redraw rules are tested in browse/test/render.test.mjs;
// these cover the inlining and explain-diff's own theme rule.
describe("inlineMermaid", () => {
  const PAGE = '<html><body>\n<pre class="mermaid">flowchart LR\n  A --> B</pre>\n</body></html>\n';
  const scripts = (html) => (inlinedMermaid(html) || "").match(/<script\b[^>]*>[\s\S]*?<\/script>/g) || [];

  test("adds the runtime and a pinned loader before </body>", () => {
    const out = inlineMermaid(PAGE);
    assert.equal(scripts(out).length, 2);
    assert.match(out, /window\.mermaidRuntime = function/);
    assert.match(out, /https:\/\/cdn\.jsdelivr\.net\/npm\/mermaid@\d+\.\d+\.\d+\/dist\//);
    assert.match(out, /integrity="sha384-[A-Za-z0-9+\/]{64}" crossorigin="anonymous" onload="window\.explainDiffMermaid\(window\.mermaid\)"/);
    assert.ok(out.indexOf("explain-diff:mermaid") > out.indexOf("</pre>"));
    assert.ok(out.trimEnd().endsWith("</body></html>"));
  });

  test("is idempotent: a second pass replaces the block instead of adding another", () => {
    const once = inlineMermaid(PAGE);
    assert.equal(inlineMermaid(once), once);
  });

  test("a page with no mermaid block gets nothing, and loses a stale block", () => {
    const plain = "<html><body><p>x</p></body></html>";
    assert.equal(inlineMermaid(plain), plain);
    const stale = inlineMermaid(PAGE).replace(/<pre class="mermaid">[\s\S]*?<\/pre>\n/, "");
    assert.equal(scripts(inlineMermaid(stale)).length, 0);
  });

  test("without the browse skill's module, only a page with diagrams is refused", () => {
    assert.throws(() => inline(PAGE, null), /browse skill.*inline SVG/);
    assert.equal(inline("<html><body></body></html>", null), "<html><body></body></html>");
  });

  test("the page's own text can hold the markers without being cut", () => {
    // A page that explains this very script quotes its markers, in prose and in quiz data.
    const quoted = '<!-- explain-diff:mermaid --> and <!-- /explain-diff:mermaid -->';
    const page = `<html><body><p>${quoted}</p>\n<pre class="mermaid">flowchart LR</pre>\n<script type="application/json" id="quiz-data">{"q":"${quoted}"}</script>\n</body></html>`;
    const once = inlineMermaid(page);
    assert.equal(scripts(once).length, 2);
    assert.equal(inlineMermaid(once), once);
    assert.equal(once.replace(inlinedMermaid(once), ""), page, "everything outside the inlined part is untouched");
    assert.equal(inlinedMermaid(page), null, "markers that aren't the last thing before </body> aren't an inlined part");
  });

  test("a block only named in a comment or a script isn't a diagram", () => {
    // The template's header comment spells one out, and quiz data may quote one.
    for (const page of [
      '<html><body><!-- <pre class="mermaid">x</pre> --></body></html>',
      '<html><body><script type="application/json">{"q":"<pre class=\\"mermaid\\">x</pre>"}</script></body></html>',
    ]) {
      assert.equal(inlineMermaid(page), page);
      assert.equal(inline(page, null), page, "and needs no browse skill");
    }
  });

  test("a block is found however its class is written", () => {
    for (const pre of [`<pre class='mermaid'>`, '<pre class="diagram mermaid wide">', '<pre id="a" class="mermaid" data-x="1">']) {
      assert.equal(scripts(inlineMermaid(`<html><body>${pre}flowchart LR</pre></body></html>`)).length, 2, pre);
    }
    // A longer class name isn't the mermaid class: the runtime's pre.mermaid skips it.
    assert.equal(scripts(inlineMermaid('<html><body><pre class="mermaid-like">x</pre></body></html>')).length, 0);
  });

  test("a page with no </body> is refused rather than left without a loader", () => {
    assert.throws(() => inlineMermaid('<pre class="mermaid">flowchart LR</pre>'), /no <\/body>/);
  });

  // Runs the inlined script in a stub DOM and reads back the theme mermaid was given.
  // TODO(LAR-726): record dispatched events and assert explain-diff:mermaid-rendered.
  function boot({ attr, systemDark }) {
    const inline = scripts(inlineMermaid(PAGE))[0].replace(/^<script[^>]*>|<\/script>$/g, "");
    const themes = [];
    const listeners = [];
    let observed;
    const state = { attr, systemDark };
    const mermaid = { initialize: (cfg) => themes.push(cfg.theme), run: () => Promise.resolve() };
    const window = {
      dispatchEvent() {},
      matchMedia: (q) => ({
        get matches() { return q === "(prefers-color-scheme: dark)" && state.systemDark; },
        addEventListener: (type, cb) => listeners.push(cb),
      }),
    };
    const document = {
      documentElement: { getAttribute: (n) => (n === "data-theme" ? state.attr : null) },
      querySelectorAll: () => [],
    };
    class MutationObserver {
      constructor(cb) { this.cb = cb; }
      observe(target, opts) { observed = { opts, cb: this.cb }; }
    }
    class CustomEvent { constructor(type) { this.type = type; } }
    vm.runInNewContext(inline, { window, document, MutationObserver, CustomEvent, console });
    return { themes, state, listeners, observed: () => observed, start: () => window.explainDiffMermaid(mermaid) };
  }

  test("the theme is html[data-theme] when set, and the OS setting under System", async () => {
    for (const [attr, systemDark, want] of [
      ["dark", false, "dark"], ["light", true, "default"], [null, true, "dark"], [null, false, "default"],
    ]) {
      const t = boot({ attr, systemDark });
      await t.start();
      assert.deepEqual(t.themes, [want], `data-theme=${attr}, OS dark=${systemDark}`);
    }
  });

  test("redraws on the theme switch and on an OS change", async () => {
    const t = boot({ attr: null, systemDark: false });
    await t.start();
    assert.deepEqual([...t.observed().opts.attributeFilter], ["data-theme"]);
    t.state.attr = "dark";
    await t.observed().cb([]);
    t.state.attr = null;
    await t.observed().cb([]);
    assert.equal(t.listeners.length, 1, "listens for prefers-color-scheme changes");
    t.state.systemDark = true;
    await t.listeners[0]();
    assert.deepEqual(t.themes, ["default", "dark", "default", "dark"]);
  });
});

describe("share.mjs mermaid", () => {
  const PAGE = '<html><body>\n<pre class="mermaid">flowchart LR\n  A --> B</pre>\n</body></html>\n';
  const run = (args, env = {}) => spawnSync(process.execPath, [SHARE, ...args], { encoding: "utf8", env: { ...process.env, ...env } });

  test("rewrites the page in place", () => {
    const file = join(tmp(), "page.html");
    writeFileSync(file, PAGE);
    const r = run(["mermaid", file]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(inlinedMermaid(readFileSync(file, "utf8")));
  });

  test("without the browse skill, a page with diagrams fails with what to do; one without passes", () => {
    const dir = tmp();
    const file = join(dir, "page.html");
    writeFileSync(file, PAGE);
    const r = run(["mermaid", file], { EXPLAIN_DIFF_BROWSE_DIR: join(dir, "no-browse") });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /browse skill.*inline SVG/s);
    assert.equal(readFileSync(file, "utf8"), PAGE);
    writeFileSync(file, "<html><body></body></html>");
    assert.equal(run(["mermaid", file], { EXPLAIN_DIFF_BROWSE_DIR: join(dir, "no-browse") }).status, 0);
  });

  test("usage and unreadable files exit 2", () => {
    assert.equal(run(["mermaid"]).status, 2);
    assert.equal(run(["mermaid", join(tmp(), "missing.html")]).status, 2);
  });
});

describe("publishDecision", () => {
  const PUBLIC = [{ visibility: "public" }];
  const facts = (over = {}) => ({
    target: { kind: "pr", number: 5 }, repos: PUBLIC, uncommitted: false, unpushed: false,
    isDraft: false, labels: [], ownPr: true, unattended: false, ...over,
  });
  const decide = (over) => publishDecision(facts(over));

  test("never-publish gates, attended and unattended", () => {
    const cases = [
      ["private repo", { repos: [{ visibility: "private" }] }, /private|internal/i],
      ["internal repo", { repos: [{ visibility: "internal" }] }, /private|internal/i],
      ["failed visibility call", { repos: [{ visibility: null }] }, /gh/],
      ["fork PR, head side private", { repos: [{ visibility: "public" }, { visibility: "private" }] }, /private|internal/i],
      ["fork PR, base side failed", { repos: [{ visibility: null }, { visibility: "public" }] }, /gh/],
      ["uncommitted work", { uncommitted: true }, /commit/i],
      ["commits not on a remote", { unpushed: true }, /push/i],
    ];
    for (const [name, over, reason] of cases) {
      for (const unattended of [false, true]) {
        const d = decide({ ...over, unattended });
        assert.equal(d.action, "local", `${name} (unattended=${unattended})`);
        assert.match(d.reason, reason, name);
      }
    }
  });
  test("a private repo wins over uncommitted work (fixed gate order)", () => {
    assert.match(decide({ repos: [{ visibility: "private" }], uncommitted: true }).reason, /private|internal/i);
  });
  test("visibility is matched case-insensitively (gh prints PUBLIC)", () => {
    assert.equal(decide({ repos: [{ visibility: "PUBLIC" }] }).action, "ask");
  });
  test("even a clean PR warns that the page goes public, private notes included", () => {
    const d = decide({});
    assert.equal(d.action, "ask");
    assert.match(d.warning, /public.*tickets, plans or review notes/);
    assert.doesNotMatch(d.warning, /draft|security|someone else/i);
  });
  test("someone else's PR is asked about with a warning", () => {
    const d = decide({ ownPr: false });
    assert.equal(d.action, "ask");
    assert.match(d.warning, /someone else's/);
  });
  test("attended draft + security label asks and warns about both", () => {
    const d = decide({ isDraft: true, labels: ["Security-Fix"] });
    assert.equal(d.action, "ask");
    assert.match(d.warning, /draft/i);
    assert.match(d.warning, /security/i);
  });
  test("attended draft alone warns about draft only", () => {
    const d = decide({ isDraft: true });
    assert.match(d.warning, /draft/i);
    assert.doesNotMatch(d.warning, /security/i);
  });
  test("attended security label alone warns about security only", () => {
    const d = decide({ labels: ["security"] });
    assert.match(d.warning, /security/i);
    assert.doesNotMatch(d.warning, /draft/i);
  });
  test("attended failed label lookup warns as if both apply", () => {
    for (const labels of [null, undefined]) {
      const d = decide({ labels });
      assert.equal(d.action, "ask");
      assert.match(d.warning, /draft/i);
      assert.match(d.warning, /security/i);
    }
  });
  test("an unattended run never publishes, however clean the PR is", () => {
    const d = decide({ unattended: true });
    assert.equal(d.action, "local");
    assert.match(d.reason, /unattended run never publishes/);
  });
});

describe("gatherFacts", () => {
  // A stub gh/git: the first entry whose key is a prefix of the joined args answers.
  const stub = (table) => {
    const calls = [];
    const fn = async (args) => {
      const line = args.join(" ");
      calls.push(line);
      if (line.startsWith("pr view") && unknownFields(args).length) return { code: 1, stdout: "" };
      for (const [prefix, res] of table) if (line.startsWith(prefix)) return { code: 0, stdout: "", ...res };
      return { code: 1, stdout: "" };
    };
    fn.calls = calls;
    return fn;
  };
  const repo = (owner, name) => ({ name, nameWithOwner: `${owner}/${name}` });
  const pr = (over = {}) => JSON.stringify({
    url: "https://github.com/acme/app/pull/5", headRepository: repo("acme", "app"),
    isCrossRepository: false, isDraft: true, labels: [{ name: "Security-Fix" }], headRefOid: "abc123", ...over,
  });
  const vis = (v) => ({ stdout: JSON.stringify({ visibility: v }) });
  const ghvis = (v) => ({ stdout: JSON.stringify({ nameWithOwner: "acme/app", visibility: v }) });
  const ORIGIN = ["remote -v", { stdout: "origin\thttps://github.com/acme/app.git (fetch)\norigin\thttps://github.com/acme/app.git (push)\n" }];
  const base = (extra = []) => [
    ["api user", { stdout: "me\n" }],
    ["api repos/acme/app/commits/", { stdout: "[]" }],
    ["repo view acme/app --json visibility", vis("PUBLIC")],
    ...extra,
  ];

  test("reads a same-repo PR: base visibility only, draft, label names, head pushed", async () => {
    const gh = stub([["pr view 5", { stdout: pr() }], ...base()]);
    const git = stub([["branch -r --contains abc123", { stdout: "  origin/feat\n" }]]);
    const f = await gatherFacts({ kind: "pr", number: 5 }, { gh, git });
    assert.deepEqual(f.repos.map((r) => r.visibility), ["PUBLIC"]);
    assert.equal(f.isDraft, true);
    assert.deepEqual(f.labels, ["Security-Fix"]);
    assert.equal(f.unpushed, false);
    assert.equal(f.uncommitted, false);
  });
  test("a URL target passes --repo to gh pr view; a bare number does not", async () => {
    const git = stub([["branch -r --contains", { stdout: "origin/x" }]]);
    const gh = stub([["pr view 5", { stdout: pr() }], ...base()]);
    await gatherFacts(parseTarget("https://github.com/other/thing/pull/5"), { gh, git });
    assert.ok(gh.calls.some((c) => c.startsWith("pr view 5 --repo other/thing --json")), gh.calls.join("|"));
    const gh2 = stub([["pr view 5", { stdout: pr() }], ...base()]);
    await gatherFacts(parseTarget("5"), { gh: gh2, git });
    assert.ok(gh2.calls.some((c) => c.startsWith("pr view 5 --json")));
    assert.ok(!gh2.calls.some((c) => c.includes("--repo")));
  });
  test("a PR target with a repo still keys as pr-<n>-<mode>", () => {
    assert.equal(pageKey(parseTarget("https://github.com/o/r/pull/52"), "expert"), "pr-52-expert");
  });
  test("a dirty tree is ignored for a PR target", async () => {
    const gh = stub([["pr view 5", { stdout: pr() }], ...base()]);
    const git = stub([["status", { stdout: " M x\n" }], ["branch -r --contains", { stdout: "origin/x" }]]);
    assert.equal((await gatherFacts({ kind: "pr", number: 5 }, { gh, git })).uncommitted, false);
    assert.ok(!git.calls.some((c) => c.startsWith("status")));
  });
  test("a fork PR checks both sides", async () => {
    const gh = stub([
      ["pr view 5", { stdout: pr({ isCrossRepository: true, headRepository: repo("fork", "app") }) }],
      ["repo view fork/app --json visibility", vis("PRIVATE")],
      ...base(),
    ]);
    const git = stub([["branch -r --contains", { stdout: "origin/x" }]]);
    const f = await gatherFacts({ kind: "pr", number: 5 }, { gh, git });
    assert.deepEqual(f.repos.map((r) => r.visibility), ["PUBLIC", "PRIVATE"]);
  });
  test("a failed visibility call gives null for that repo", async () => {
    const gh = stub([["pr view 5", { stdout: pr() }], ["api user", { stdout: "me" }]]);
    const git = stub([["branch -r --contains", { stdout: "origin/x" }]]);
    const f = await gatherFacts({ kind: "pr", number: 5 }, { gh, git });
    assert.deepEqual(f.repos.map((r) => r.visibility), [null]);
  });
  test("a PR whose URL can't be read vouches for no repo, least of all the current one", async () => {
    const gh = stub([["pr view 5", { stdout: pr({ url: "nonsense" }) }], ["repo view", vis("PUBLIC")], ["api user", { stdout: "me" }]]);
    const f = await gatherFacts({ kind: "pr", number: 5 }, { gh, git: stub([]) });
    assert.deepEqual(f.repos, [{ visibility: null }]);
    assert.ok(!gh.calls.some((c) => c.startsWith("repo view --json")), gh.calls.join("|"));
    assert.equal(publishDecision({ ...f, unattended: false }).action, "local");
  });
  test("a fork PR whose fork is gone has one side it can't vouch for", async () => {
    const gh = stub([["pr view 5", { stdout: pr({ isCrossRepository: true, headRepository: null }) }], ...base()]);
    const f = await gatherFacts({ kind: "pr", number: 5 }, { gh, git: stub([]) });
    assert.deepEqual(f.repos.map((r) => r.visibility), ["PUBLIC", null]);
  });
  test("a PR is never unpushed once gh finds it, and git isn't asked", async () => {
    const gh = stub([["pr view 5", { stdout: pr() }], ...base()]);
    const git = stub([["branch -r --contains", { stdout: "" }]]);
    const f = await gatherFacts(parseTarget("https://github.com/acme/app/pull/5"), { gh, git });
    assert.equal(f.unpushed, false);
    assert.deepEqual(git.calls, []);
  });
  test("a failed PR lookup gives unknown labels and an unknown repo", async () => {
    const gh = stub([["api user", { stdout: "me" }]]);
    const git = stub([]);
    const f = await gatherFacts({ kind: "pr", number: 5 }, { gh, git });
    assert.equal(f.labels, null);
    assert.deepEqual(f.repos.map((r) => r.visibility), [null]);
    assert.equal(f.unpushed, true);
  });
  test("a commit on no remote-tracking ref is unpushed", async () => {
    const gh = stub(base([["repo view --json nameWithOwner,visibility", ghvis("PUBLIC")]]));
    const git = stub([ORIGIN, ["rev-parse abcdef1", { stdout: "abcdef1\n" }], ["branch -r --contains abcdef1", { stdout: "\n" }]]);
    const f = await gatherFacts({ kind: "commit", sha: "abcdef1" }, { gh, git });
    assert.equal(f.unpushed, true);
    assert.deepEqual(f.labels, []);
    assert.equal(f.isDraft, false);
    assert.deepEqual(f.repos.map((r) => r.visibility), ["PUBLIC"]);
  });
  test("a range is judged by its tip; a branch by its own ref", async () => {
    const gh = stub(base([["repo view --json nameWithOwner,visibility", ghvis("PUBLIC")]]));
    const git = stub([ORIGIN, ["rev-parse feat/x", { stdout: "f00dfeed\n" }], ["rev-parse b2", { stdout: "b2b2b2b\n" }], ["branch -r --contains", { stdout: "origin/x" }]]);
    await gatherFacts({ kind: "range", from: "a1", to: "b2" }, { gh, git });
    await gatherFacts({ kind: "branch", branch: "feat/x" }, { gh, git });
    assert.ok(git.calls.includes("branch -r --contains b2b2b2b --list origin/*"));
    assert.ok(git.calls.includes("branch -r --contains f00dfeed --list origin/*"));
  });
  test("the working tree is uncommitted when status is non-empty, and judged at HEAD", async () => {
    const gh = stub(base([["repo view --json nameWithOwner,visibility", ghvis("PUBLIC")]]));
    const git = stub([ORIGIN, ["status --porcelain", { stdout: " M x\n" }], ["rev-parse HEAD", { stdout: "cafe\n" }], ["branch -r --contains cafe", { stdout: "origin/m" }]]);
    const f = await gatherFacts({ kind: "worktree" }, { gh, git });
    assert.equal(f.uncommitted, true);
    assert.equal(f.unpushed, false);
  });
  test("a commit only on a second remote is unpushed; on the matching remote it is pushed", async () => {
    const gh = stub(base([["repo view --json nameWithOwner,visibility", ghvis("PUBLIC")]]));
    const remotes = ["remote -v", { stdout: "origin\thttps://github.com/acme/app.git (fetch)\ninternal\tgit@github.com:corp/secret.git (fetch)\n" }]; // publish-prep: allow secrets — scp-style git remote URL, not an email
    // A fake git that finds the commit only under `found/`, honouring the --list scope.
    const git = (found) => async (args) => {
      const line = args.join(" ");
      if (line.startsWith("branch -r --contains x1")) return { code: 0, stdout: line.endsWith(`--list ${found}/*`) ? `${found}/feat\n` : "" };
      if (line.startsWith("rev-parse")) return { code: 0, stdout: "x1\n" };
      return { code: 0, stdout: remotes[1].stdout };
    };
    assert.equal((await gatherFacts({ kind: "branch", branch: "feat" }, { gh, git: git("internal") })).unpushed, true);
    assert.equal((await gatherFacts({ kind: "branch", branch: "feat" }, { gh, git: git("origin") })).unpushed, false);
  });
  test("no git remote matches the repo gh checked: unpushed", async () => {
    const gh = stub(base([["repo view --json nameWithOwner,visibility", ghvis("PUBLIC")]]));
    const git = stub([["remote -v", { stdout: "origin\thttps://github.com/someone/else.git (fetch)\n" }], ["rev-parse HEAD", { stdout: "x1\n" }], ["status", {}]]);
    assert.equal((await gatherFacts({ kind: "worktree" }, { gh, git })).unpushed, true);
  });
  test("an ssh remote URL matches", async () => {
    const gh = stub(base([["repo view --json nameWithOwner,visibility", ghvis("PUBLIC")]]));
    const git = stub([["remote -v", { stdout: "up\tgit@github.com:acme/app.git (fetch)\n" }], ["rev-parse HEAD", { stdout: "x1\n" }], ["status", {}], ["branch -r --contains x1 --list up/*", { stdout: "up/main\n" }]]); // publish-prep: allow secrets — scp-style git remote URL, not an email
    assert.equal((await gatherFacts({ kind: "worktree" }, { gh, git })).unpushed, false);
  });
  test("a PR URL on another host is local and asks gh nothing", async () => {
    const gh = stub([]);
    const git = stub([]);
    const t = parseTarget("https://ghe.corp.example/acme/app/pull/5");
    assert.equal(t.host, "ghe.corp.example");
    const f = await gatherFacts(t, { gh, git });
    assert.deepEqual([gh.calls, git.calls], [[], []]);
    const d = publishDecision({ ...f, unattended: true });
    assert.equal(d.action, "local");
    assert.match(d.reason, /ghe\.corp\.example/);
  });
  // A branch, range or commit can belong to a PR too, and its warnings have to follow it.
  const committed = async (pulls, target = { kind: "branch", branch: "feat" }) => {
    const gh = stub([
      ["repo view --json nameWithOwner,visibility", ghvis("PUBLIC")], ["api user", { stdout: "me\n" }],
      ["api repos/acme/app/commits/f00d/pulls", pulls],
    ]);
    const git = stub([ORIGIN, ["rev-parse", { stdout: "f00d\n" }], ["branch -r --contains", { stdout: "origin/feat" }]]);
    return gatherFacts(target, { gh, git });
  };
  const pull = (over = {}) => ({ state: "open", draft: false, user: { login: "me" }, labels: [], ...over });
  const pulls = (...list) => ({ stdout: JSON.stringify(list) });
  test("a branch, range or commit takes the labels of the PR its commit is in", async () => {
    for (const target of [{ kind: "branch", branch: "feat" }, { kind: "range", from: "a", to: "feat" }, { kind: "commit", sha: "f00d" }]) {
      const f = await committed(pulls(pull({ labels: [{ name: "security" }] })), target);
      assert.deepEqual(f.labels, ["security"], target.kind);
      assert.match(publishDecision(f).warning, /security label/, target.kind);
    }
  });
  test("a commit in several PRs takes every warning any of them has", async () => {
    const f = await committed(pulls(pull(), pull({ draft: true }), pull({ user: { login: "someone" }, labels: [{ name: "Security-Fix" }] })));
    assert.deepEqual([f.isDraft, f.ownPr, f.labels], [true, false, ["Security-Fix"]]);
  });
  test("a commit in no PR has no labels and nobody else's PR", async () => {
    const f = await committed(pulls());
    assert.deepEqual([f.isDraft, f.ownPr, f.labels], [false, true, []]);
  });
  test("a failed or unreadable PR lookup leaves the labels unknown, not empty", async () => {
    for (const answer of [{ code: 1 }, { stdout: "nonsense" }, { stdout: '{"message":"x"}' }]) {
      const f = await committed(answer);
      assert.equal(f.labels, null);
      assert.match(publishDecision(f).warning, /labels couldn't be checked/);
    }
  });
});

describe("parseTarget", () => {
  test("maps each argument shape to a pageKey target", () => {
    const cases = [
      [undefined, { kind: "worktree" }],
      ["52", { kind: "pr", number: "52" }],
      ["https://github.com/acme/app/pull/52", { kind: "pr", number: "52", repo: "acme/app", host: "github.com" }],
      ["https://github.com/acme/app/pull/52/files", { kind: "pr", number: "52", repo: "acme/app", host: "github.com" }],
      ["main..feat/x", { kind: "range", from: "main", to: "feat/x" }],
      ["abcdef1", { kind: "commit", sha: "abcdef1" }],
      ["0123456789abcdef0123456789abcdef01234567", { kind: "commit", sha: "0123456789abcdef0123456789abcdef01234567" }],
      ["feat/x", { kind: "branch", branch: "feat/x" }],
      ["release-2026", { kind: "branch", branch: "release-2026" }],
    ];
    for (const [arg, want] of cases) assert.deepEqual(parseTarget(arg), want, String(arg));
  });
  test("rejects a URL that is not a PR, and a half-open range", () => {
    for (const bad of ["https://github.com/acme/app", "a..", "..b"]) assert.throws(() => parseTarget(bad), undefined, bad);
  });
});

describe("CLI decide", () => {
  const run = (args) => spawnSync(process.execPath, [SHARE, ...args], { encoding: "utf8" });
  test("bad usage exits 2", () => {
    assert.equal(run(["decide", "https://github.com/acme/app"]).status, 2);
    assert.equal(run(["decide", "a..", "--unattended"]).status, 2);
    assert.equal(run(["decide", "one", "two"]).status, 2);
  });
});

describe("readConfig", () => {
  const file = (text) => { const f = join(tmp(), "config.yml"); writeFileSync(f, text); return f; };
  test("reads explain-diff.pages_repo", () => {
    assert.deepEqual(readConfig(file("explain-diff:\n  pages_repo: acme/pages # comment\n")), { pagesRepo: "acme/pages" });
    assert.deepEqual(readConfig(file('other:\n  pages_repo: no/no\nexplain-diff:\n  pages_repo: "acme/pages"\n')), { pagesRepo: "acme/pages" });
  });
  test("a missing file or key means the default", () => {
    assert.deepEqual(readConfig(join(tmp(), "none.yml")), { pagesRepo: null });
    assert.deepEqual(readConfig(file("explain-diff:\n  other: x\n")), { pagesRepo: null });
    assert.deepEqual(readConfig(file("other:\n  pages_repo: no/no\n")), { pagesRepo: null });
  });
  test("rejects a value that is not owner/name", () => {
    for (const bad of ["acme", "../x", "a/b/c", "a/.."]) assert.throws(() => readConfig(file(`explain-diff:\n  pages_repo: ${bad}\n`)), /owner\/name/, bad);
  });
});

// publish and setup-pages, against a local bare repo standing in for the Pages
// repo and a fake `gh` first on PATH. The fake logs each call's argv as one JSON
// line and answers from env. Nothing here reaches GitHub.
describe("CLI publish and setup-pages", () => {
  const HEAD = "abc1234".padEnd(40, "0");
  const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
  const git = (args, cwd) => spawnSync("git", args, { encoding: "utf8", cwd, env: { ...process.env, ...GIT_ENV } });
  const FAKE_GH = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const a = process.argv.slice(2);
appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(a) + "\\n");
const e = process.env, out = (v) => { process.stdout.write(typeof v === "string" ? v : JSON.stringify(v)); };
const has = (...w) => w.every((x, i) => a[i] === x);
if (has("api", "user")) out(e.FAKE_GH_LOGIN ?? "");
else if (has("pr", "view") && a[a.indexOf("--json") + 1].split(",").some((f) => !${JSON.stringify(GH_PR_FIELDS)}.includes(f))) process.exitCode = 1;
else if (has("pr", "view") && a.includes("comments") && e.FAKE_GH_COMMENTS_FAIL) process.exitCode = 1;
else if (has("pr", "view") && a.includes("comments")) out({ comments: JSON.parse(e.FAKE_GH_COMMENTS ?? "[]") });
else if (has("pr", "view")) out({ url: "https://github.com/acme/app/pull/" + a[2], author: { login: "Octo" }, headRepository: { name: "app", nameWithOwner: e.FAKE_GH_FORK ? "fork/app" : "acme/app" }, isCrossRepository: Boolean(e.FAKE_GH_FORK), isDraft: false, labels: JSON.parse(e.FAKE_GH_LABELS ?? "[]"), headRefOid: "${HEAD}" });
else if (has("repo", "view") && a.includes("--json")) out({ visibility: e.FAKE_GH_VISIBILITY ?? "PUBLIC" });
else if (has("repo", "view")) process.exitCode = e.FAKE_GH_NO_PAGES ? 1 : 0;
else if (has("api") && a[1] !== "-X" && /^repos\\/.*\\/pages$/.test(a[1])) process.exitCode = e.FAKE_GH_PAGES_ENABLED ? 0 : 1;
else if (has("pr", "comment")) process.exitCode = e.FAKE_GH_COMMENT_FAIL ? 1 : 0;
else if (has("api", "-X", "DELETE")) process.exitCode = e.FAKE_GH_DELETE_FAIL ? 1 : 0;
`;
  const setup = () => {
    const root = tmp();
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "gh"), FAKE_GH);
    chmodSync(join(bin, "gh"), 0o755);
    const remote = join(root, "pages.git");
    git(["init", "--bare", "-b", "main", remote]);
    const state = join(root, "state");
    const log = join(root, "gh.log");
    const config = join(root, "config.yml");
    const page = join(root, "page.html");
    writeFileSync(page, build("summary"));
    const env = {
      ...GIT_ENV, PATH: `${bin}:${process.env.PATH}`, FAKE_GH_LOG: log, FAKE_GH_LOGIN: "Octo", EXPLAIN_DIFF_STATE_DIR: state,
      EXPLAIN_DIFF_CONFIG: config, EXPLAIN_DIFF_PAGES_REMOTE: remote,
    };
    const run = (args, extra = {}) => spawnSync(process.execPath, [SHARE, ...args], { encoding: "utf8", env: { ...process.env, ...env, ...extra } });
    const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
    const files = () => git(["ls-tree", "-r", "--name-only", "main"], remote).stdout.trim().split("\n").filter(Boolean);
    const show = (p) => git(["show", `main:${p}`], remote).stdout;
    return { root, remote, state, config, page, run, calls, files, show };
  };
  // The id of the warning `decide` shows now, as the agent would pass it back; a placeholder when
  // there is no warning (the run is refused before the id is looked at).
  const idNow = (t, env = {}) => JSON.parse(t.run(["decide", "7"], env).stdout).warningId ?? "0".repeat(12);
  const ACCEPT = (t, env) => ["--accept-warning", idNow(t, env)];
  const PUB_BARE = (t, extra = []) => ["publish", t.page, "--owner", "acme", "--repo", "app", "--key", "pr-7-summary", "--pr", "7", "--head", HEAD, ...extra];
  const PUB = (t, extra = [], env) => PUB_BARE(t, [...ACCEPT(t, env), ...extra]);
  const URL = "https://octo.github.io/explainers/acme/app/pr-7-summary.html";
  const commentCalls = (t) => t.calls().filter((c) => c[0] === "pr" && c[1] === "comment");

  test("publish pushes the page to <owner>/<repo>/<key>.html with the commit message, and prints the URL", () => {
    const t = setup();
    const r = t.run(PUB(t));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), `published ${URL}`);
    assert.deepEqual(t.files(), ["acme/app/pr-7-summary.html"]);
    assert.equal(git(["log", "-1", "--format=%s", "main"], t.remote).stdout.trim(), "explain: acme/app pr-7-summary");
  });
  test("publish refuses a page about an older commit, and pushes nothing", () => {
    const t = setup();
    const old = "f".repeat(40);
    const r = t.run(PUB(t).map((a) => (a === HEAD ? old : a)));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^local .*explains fffffff, but the PR is now at abc1234/);
    assert.deepEqual(t.files(), []);
    assert.deepEqual(commentCalls(t), []);
  });
  test("publish won't take a PR's page without the full commit it explains", () => {
    const t = setup();
    const args = PUB(t);
    const at = args.indexOf("--head");
    for (const bad of [args.toSpliced(at, 2), args.with(at + 1, "abc1234"), [...args.slice(0, 8), "--target", "7"]]) {
      const r = t.run(bad);
      assert.equal(r.status, 2, bad.join(" "));
      assert.match(r.stderr, /--head/);
    }
    assert.deepEqual(t.files(), []);
  });
  test("publish injects the noindex meta into the copy and leaves the original alone", () => {
    const t = setup();
    const before = readFileSync(t.page, "utf8");
    assert.ok(!/name="robots"/.test(before));
    assert.equal(t.run(PUB(t)).status, 0);
    // The template has no <head> tag, so the tag leads the file.
    assert.ok(t.show("acme/app/pr-7-summary.html").startsWith('<meta name="robots" content="noindex">\n'));
    assert.equal(readFileSync(t.page, "utf8"), before);
  });
  test("publish keeps <!DOCTYPE html> first and puts the meta after it, in each page shape", () => {
    const META = '<meta name="robots" content="noindex">';
    const shapes = [
      ["doctype and <html>, no head", (b) => `<!DOCTYPE html>\n<html lang="en">${b}</html>`, '<!DOCTYPE html>\n' + META + '\n<html lang="en">'],
      ["doctype only", (b) => `<!DOCTYPE html>\n${b}`, "<!DOCTYPE html>\n" + META],
      ["neither", (b) => b, META + "\n"],
    ];
    for (const [name, wrap, start] of shapes) {
      const t = setup();
      writeFileSync(t.page, wrap(readFileSync(t.page, "utf8")));
      assert.equal(t.run(PUB(t)).status, 0, name);
      assert.ok(t.show("acme/app/pr-7-summary.html").startsWith(start), name);
    }
  });
  test("withNoindex never lands in an inline script, in any mode, and every script still parses", () => {
    const scripts = (html) => [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
      .filter(([, attrs]) => !/\bsrc=/.test(attrs) && !/type=["'](?:application\/json|module)/i.test(attrs)).map((m) => m[2]);
    for (const mode of ["summary", "teach-me", "expert"]) {
      const html = build(mode);
      const out = withNoindex(html);
      assert.ok(out.startsWith('<meta name="robots" content="noindex">\n'), mode);
      assert.equal(out.slice(out.indexOf("\n") + 1), html, `${mode}: only the tag was added`);
      assert.ok(scripts(out).length > 0, mode);
      for (const body of scripts(out)) assert.doesNotThrow(() => new vm.Script(body), mode);
      // a doctype stays first, a BOM and leading whitespace are allowed before it
      const withDoctype = withNoindex(`\uFEFF \n<!DOCTYPE html>${html}`);
      assert.match(withDoctype, /^\uFEFF \n<!DOCTYPE html>\n<meta name="robots" content="noindex">/, mode);
      for (const body of scripts(withDoctype)) assert.doesNotThrow(() => new vm.Script(body), mode);
    }
  });
  test("a teach-me page publishes with the tag first and scripts intact", () => {
    const t = setup();
    writeFileSync(t.page, build("teach-me"));
    assert.equal(t.run(PUB(t)).status, 0);
    assert.ok(t.show("acme/app/pr-7-summary.html").startsWith('<meta name="robots" content="noindex">\n'));
  });
  test("changing the Pages remote publishes to the new remote, not the old", () => {
    const t = setup();
    assert.equal(t.run(PUB(t)).status, 0);
    const remote2 = join(t.root, "pages2.git");
    git(["init", "--bare", "-b", "main", remote2]);
    const r = t.run(PUB(t), { EXPLAIN_DIFF_PAGES_REMOTE: remote2 });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(git(["rev-list", "--count", "main"], remote2).stdout.trim(), "1");
    assert.deepEqual(git(["ls-tree", "-r", "--name-only", "main"], remote2).stdout.trim().split("\n"), ["acme/app/pr-7-summary.html"]);
    assert.equal(git(["rev-list", "--count", "main"], t.remote).stdout.trim(), "1");
  });
  test("an unpushed commit left in the clone is not pushed by the next publish", () => {
    const t = setup();
    assert.equal(t.run(PUB(t)).status, 0);
    const clone = join(t.state, "pages-repo");
    writeFileSync(join(clone, "stray.txt"), "x");
    git(["add", "stray.txt"], clone);
    git(["commit", "-m", "stray local commit"], clone);
    writeFileSync(join(clone, "untracked.txt"), "y");
    assert.equal(t.run(["publish", t.page, "--owner", "acme", "--repo", "app", "--key", "pr-7-expert", "--pr", "7", "--head", HEAD, ...ACCEPT(t)]).status, 0);
    assert.deepEqual(t.files().sort(), ["acme/app/pr-7-expert.html", "acme/app/pr-7-summary.html"].sort());
    assert.ok(!git(["log", "--format=%s", "main"], t.remote).stdout.includes("stray"));
    assert.ok(!existsSync(join(clone, "untracked.txt")));
  });
  test("publish refuses when the gated repo is not the owner/repo it publishes to", () => {
    const t = setup();
    const r = t.run(["publish", t.page, "--owner", "corp", "--repo", "secret", "--key", "k", "--target", "https://github.com/acme/app/pull/1", "--head", HEAD, ...ACCEPT(t)]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^local .*acme\/app, not corp\/secret/);
    assert.equal(git(["rev-list", "--all", "--count"], t.remote).stdout.trim(), "0");
  });
  test("a fork PR publishes only under its base repo, never the head repo's name", () => {
    const t = setup();
    const forkArgs = (owner) => ["publish", t.page, "--owner", owner, "--repo", "app", "--key", "pr-7-summary", "--target", "https://github.com/acme/app/pull/7", "--pr", "7", "--head", HEAD, ...ACCEPT(t)];
    const r = t.run(forkArgs("fork"), { FAKE_GH_FORK: "1" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^local .*PR is in acme\/app.*not fork\/app/);
    assert.deepEqual(t.files(), []);
    assert.deepEqual(commentCalls(t), []);
    // the base repo itself still publishes, in any case
    assert.match(t.run(forkArgs("ACME"), { FAKE_GH_FORK: "1" }).stdout, /^published /);
  });
  test("the owner/repo comparison ignores case", () => {
    const t = setup();
    assert.match(t.run(["publish", t.page, "--owner", "ACME", "--repo", "App", "--key", "k", "--target", "https://github.com/acme/app/pull/1", "--head", HEAD, ...ACCEPT(t)]).stdout, /^published /);
  });
  test("publish refuses --pr N with a non-PR target, and comments nothing", () => {
    const t = setup();
    const r = t.run(PUB(t, ["--target", "some-branch"]));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^local .*branch target/);
    assert.equal(git(["rev-list", "--all", "--count"], t.remote).stdout.trim(), "0");
    assert.equal(commentCalls(t).length, 0);
  });
  for (const [name, make] of [["an empty .git dir", (c) => mkdirSync(join(c, ".git"), { recursive: true })],
    ["a .git with only config and objects/", (c) => { mkdirSync(join(c, ".git", "objects"), { recursive: true }); writeFileSync(join(c, ".git", "config"), "[core]\n"); }]]) {
    test(`a broken clone (${name}) inside a parent repo never touches the parent`, () => {
      const t = setup();
      // The state dir sits inside a checkout that has an origin and an untracked file.
      const parent = join(t.root, "parent");
      mkdirSync(parent);
      git(["init", "-b", "main"], parent);
      git(["remote", "add", "origin", "https://example.invalid/parent.git"], parent);
      writeFileSync(join(parent, "tracked.txt"), "t");
      git(["add", "."], parent);
      git(["commit", "-m", "init"], parent);
      writeFileSync(join(parent, "untracked.txt"), "keep me");
      const head = git(["rev-parse", "HEAD"], parent).stdout;
      const state = join(parent, "state");
      make(join(state, "pages-repo"));
      const r = t.run(PUB(t), { EXPLAIN_DIFF_STATE_DIR: state });
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /^published /);
      assert.equal(git(["remote", "get-url", "origin"], parent).stdout.trim(), "https://example.invalid/parent.git");
      assert.equal(readFileSync(join(parent, "untracked.txt"), "utf8"), "keep me");
      assert.equal(git(["rev-parse", "HEAD"], parent).stdout, head);
      assert.deepEqual(t.files(), ["acme/app/pr-7-summary.html"]);
    });
  }
  // git reads these from the environment and then acts on the repo they name, whatever -C says.
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE"]) {
    test(`an inherited ${name} never makes publish act on another repo`, () => {
      const t = setup();
      const sentinel = join(t.root, "sentinel");
      mkdirSync(sentinel);
      git(["init", "-b", "main"], sentinel);
      git(["remote", "add", "origin", "https://example.invalid/sentinel.git"], sentinel);
      writeFileSync(join(sentinel, "tracked.txt"), "t");
      git(["add", "."], sentinel);
      git(["commit", "-m", "init"], sentinel);
      writeFileSync(join(sentinel, "untracked.txt"), "keep me");
      const head = git(["rev-parse", "HEAD"], sentinel).stdout;
      const value = { GIT_DIR: join(sentinel, ".git"), GIT_WORK_TREE: sentinel, GIT_INDEX_FILE: join(sentinel, ".git", "index"),
        GIT_COMMON_DIR: join(sentinel, ".git"), GIT_OBJECT_DIRECTORY: join(sentinel, ".git", "objects"),
        GIT_ALTERNATE_OBJECT_DIRECTORIES: join(sentinel, ".git", "objects"), GIT_NAMESPACE: "other" }[name];
      const r = t.run(PUB(t), { [name]: value });
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /^published /);
      assert.equal(git(["remote", "get-url", "origin"], sentinel).stdout.trim(), "https://example.invalid/sentinel.git");
      assert.equal(git(["rev-parse", "HEAD"], sentinel).stdout, head);
      assert.equal(readFileSync(join(sentinel, "untracked.txt"), "utf8"), "keep me");
      assert.equal(git(["status", "--porcelain"], sentinel).stdout.trim(), "?? untracked.txt");
      assert.deepEqual(t.files(), ["acme/app/pr-7-summary.html"]);
      assert.equal(git(["rev-list", "--count", "main"], t.remote).stdout.trim(), "1");
    });
  }
  test("publish refuses when --pr and a PR --target name different PRs", () => {
    const t = setup();
    const r = t.run(PUB(t, ["--target", "9"]));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^local .*differ/);
    assert.equal(git(["rev-list", "--all", "--count"], t.remote).stdout.trim(), "0");
    assert.equal(commentCalls(t).length, 0);
  });
  test("publish does not add a second robots meta", () => {
    const t = setup();
    writeFileSync(t.page, `<meta name="robots" content="noindex,nofollow">\n${readFileSync(t.page, "utf8")}`);
    assert.equal(t.run(PUB(t)).status, 0);
    assert.equal((t.show("acme/app/pr-7-summary.html").match(/name="robots"/g) ?? []).length, 1);
  });
  test("publish comments the URL on the PR, after the push", () => {
    const t = setup();
    assert.equal(t.run(PUB(t)).status, 0);
    assert.deepEqual(commentCalls(t), [["pr", "comment", "7", "--repo", "acme/app", "--body", `Explainer page for this PR: ${URL}`]]);
  });
  test("re-publish skips a comment that already carries the URL", () => {
    const t = setup();
    const r = t.run(PUB(t), { FAKE_GH_COMMENTS: JSON.stringify([{ body: `Explainer page for this PR: ${URL}` }]) });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(commentCalls(t).length, 0);
    assert.match(r.stdout, /^published /);
  });
  test("republishing the same page twice is not an error", () => {
    const t = setup();
    assert.equal(t.run(PUB(t)).status, 0);
    assert.equal(t.run(PUB(t)).status, 0);
    assert.equal(git(["rev-list", "--count", "main"], t.remote).stdout.trim(), "1");
  });
  test("a config file sets the Pages repo, and its owner is lowercased in the URL", () => {
    const t = setup();
    writeFileSync(t.config, "explain-diff:\n  pages_repo: Acme-Docs/site\n");
    const r = t.run(PUB(t));
    assert.equal(r.stdout.trim(), "published https://acme-docs.github.io/site/acme/app/pr-7-summary.html");
  });
  test("no config means <gh-user>/explainers", () => {
    const t = setup();
    assert.ok(!existsSync(t.config));
    assert.equal(t.run(PUB(t)).stdout.trim(), "published https://octo.github.io/explainers/acme/app/pr-7-summary.html");
  });
  test("a failing comment still exits 0 with the URL, and warns on stderr", () => {
    const t = setup();
    const r = t.run(PUB(t), { FAKE_GH_COMMENT_FAIL: "1" });
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), `published ${URL}`);
    assert.match(r.stderr, /could not comment/);
  });
  test("a page that fails check-page is refused and nothing is pushed", () => {
    const t = setup();
    writeFileSync(t.page, build("summary", { placeholders: true }));
    const r = t.run(PUB(t));
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not published/);
    assert.equal(git(["rev-list", "--all", "--count"], t.remote).stdout.trim(), "0");
    assert.equal(commentCalls(t).length, 0);
  });
  test("a local decision prints `local <path>: <reason>`, pushes nothing and exits 0", () => {
    const t = setup();
    const r = t.run(PUB(t), { FAKE_GH_VISIBILITY: "PRIVATE" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`^local ${t.page.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: .*private`));
    assert.equal(git(["rev-list", "--all", "--count"], t.remote).stdout.trim(), "0");
    assert.equal(commentCalls(t).length, 0);
  });
  test("--target overrides the PR the gates are checked against", () => {
    const t = setup();
    const r = t.run(["publish", t.page, "--owner", "acme", "--repo", "app", "--key", "k", "--target", "9", "--head", HEAD, ...ACCEPT(t)]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(t.calls().some((c) => c[0] === "pr" && c[1] === "view" && c[2] === "9"));
  });
  test("a warning stops the publish until the caller passes that warning's id", () => {
    const t = setup();
    const env = { FAKE_GH_LABELS: JSON.stringify([{ name: "security" }]) };
    const r = t.run(PUB_BARE(t), env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^local .*security label.*--accept-warning [0-9a-f]{12}/);
    assert.deepEqual(t.files(), []);
    assert.deepEqual(commentCalls(t), []);
    assert.match(t.run(PUB(t, [], env), env).stdout, /^published /);
  });
  test("decide gives each warning an id: the first 12 hex of the sha256 of its text", () => {
    const t = setup();
    const d = JSON.parse(t.run(["decide", "7"]).stdout);
    assert.ok(d.warning);
    assert.equal(d.warningId, createHash("sha256").update(d.warning).digest("hex").slice(0, 12));
    const labelled = JSON.parse(t.run(["decide", "7"], { FAKE_GH_LABELS: JSON.stringify([{ name: "security" }]) }).stdout);
    assert.notEqual(labelled.warningId, d.warningId);
  });
  test("a warning that changed after decide is refused, shown again with its new id, and nothing is pushed", () => {
    const t = setup();
    const before = idNow(t);
    const env = { FAKE_GH_LABELS: JSON.stringify([{ name: "security" }]) };
    const after = idNow(t, env);
    assert.notEqual(before, after);
    const r = t.run(PUB_BARE(t, ["--accept-warning", before]), env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^local .*security label/);
    assert.ok(r.stdout.includes(`--accept-warning ${after}`), r.stdout);
    assert.deepEqual(t.files(), []);
    assert.deepEqual(commentCalls(t), []);
  });
  test("--accept-warning needs the id: bare or malformed is a usage error", () => {
    const t = setup();
    for (const bad of [[], ["--unattended"], ["nonsense"], ["ABCDEF123456"], ["0123456789abcde"]]) {
      const r = t.run(PUB_BARE(t, ["--accept-warning", ...bad]));
      assert.equal(r.status, 2, bad.join(" "));
      assert.match(r.stderr, /--accept-warning/);
    }
    assert.deepEqual(t.files(), []);
  });
  test("an unattended run never publishes, whatever was accepted", () => {
    const t = setup();
    const r = t.run(PUB(t, ["--unattended"]));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^local .*unattended/);
    assert.deepEqual(t.files(), []);
    assert.deepEqual(commentCalls(t), []);
    assert.equal(JSON.parse(t.run(["decide", "https://github.com/acme/app/pull/7", "--unattended"]).stdout).action, "local");
  });
  test("publish rejects bad usage and an unsafe key", () => {
    const t = setup();
    assert.equal(t.run(["publish", t.page, "--owner", "acme"]).status, 2);
    assert.equal(t.run(["publish", t.page, "--owner", "acme", "--repo", "app", "--key", "../x"]).status, 1);
  });

  const UNPUB = (extra = ["--pr", "7"]) => ["unpublish", "--owner", "acme", "--repo", "app", "--key", "pr-7-summary", ...extra];
  const commentUrl = (id) => `https://github.com/acme/app/pull/7#issuecomment-${id}`;
  // One comment as `gh pr view --json comments` gives it; by default the one publish wrote.
  const comment = (id, over = {}) => ({ id: `IC_${id}`, url: commentUrl(id), viewerDidAuthor: true, body: `Explainer page for this PR: ${URL}`, ...over });
  const withComments = (...list) => ({ FAKE_GH_COMMENTS: JSON.stringify(list) });
  const deletions = (t) => t.calls().filter((c) => c.includes("DELETE"));
  const DELETE_55 = ["api", "-X", "DELETE", "repos/acme/app/issues/comments/55"];
  const commitCount = (t) => git(["rev-list", "--count", "main"], t.remote).stdout.trim();
  // A Pages repo that already holds the page and one other.
  const published = () => {
    const t = setup();
    for (const key of ["pr-7-summary", "pr-7-expert"]) assert.equal(t.run(PUB(t).map((a) => (a === "pr-7-summary" ? key : a))).status, 0);
    return t;
  };

  test("unpublish removes only that page, in a new commit on top of the old ones", () => {
    const t = published();
    const before = git(["rev-parse", "main"], t.remote).stdout.trim();
    const r = t.run(UNPUB([]));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.split("\n")[0], `unpublished ${URL}`);
    assert.deepEqual(t.files(), ["acme/app/pr-7-expert.html"]);
    assert.equal(git(["rev-parse", "main^"], t.remote).stdout.trim(), before);
    assert.deepEqual(deletions(t), []);
  });
  test("unpublish says the content is still in git history and a secret has to be rotated", () => {
    const r = published().run(UNPUB());
    assert.match(r.stdout, /still in Octo\/explainers's git history/);
    assert.match(r.stdout, /cached/);
    assert.match(r.stdout, /rotate/);
  });
  test("unpublish deletes the explainer comment the user wrote, and no other", () => {
    const t = published();
    const r = t.run(UNPUB(), withComments(
      comment(51, { body: "LGTM" }),
      comment(52, { body: `Explainer page for this PR: ${URL.replace("summary", "expert")}` }),
      comment(53, { body: `Explainer page for this PR: ${URL}.html` }),
      comment(55),
    ));
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(deletions(t), [DELETE_55]);
    assert.match(r.stdout, /deleted the comment/);
    for (const id of [51, 52]) assert.ok(!r.stderr.includes(commentUrl(id)), r.stderr);
    assert.ok(r.stderr.includes(commentUrl(53)), r.stderr);
  });
  test("unpublish keeps someone else's comment, or one that says more, and names it", () => {
    for (const over of [{ viewerDidAuthor: false }, { viewerDidAuthor: undefined }, { body: `The page at ${URL} leaked a key; taking it down.` }]) {
      const t = published();
      const r = t.run(UNPUB(), withComments(comment(55, over)));
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(t.files(), ["acme/app/pr-7-expert.html"]);
      assert.deepEqual(deletions(t), []);
      assert.ok(r.stderr.includes(commentUrl(55)), r.stderr);
    }
  });
  test("unpublish works when the source repo is private or its visibility is unknown", () => {
    for (const visibility of ["PRIVATE", ""]) {
      const t = published();
      const r = t.run(UNPUB(), { FAKE_GH_VISIBILITY: visibility, ...withComments(comment(55)) });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(t.files(), ["acme/app/pr-7-expert.html"]);
      assert.deepEqual(deletions(t), [DELETE_55]);
    }
  });
  test("unpublish again is not an error, pushes nothing, and still deletes a leftover comment", () => {
    const t = published();
    assert.equal(t.run(UNPUB([])).status, 0);
    const commits = commitCount(t);
    const r = t.run(UNPUB(), withComments(comment(55)));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^no page at https:/);
    assert.ok(r.stdout.includes(URL));
    assert.match(r.stdout, /rotate that secret/);
    assert.equal(commitCount(t), commits);
    assert.deepEqual(deletions(t), [DELETE_55]);
  });
  test("unpublish on a Pages repo with no commits yet is not an error", () => {
    const t = setup();
    const r = t.run(UNPUB());
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^no page at /);
    assert.deepEqual(t.files(), []);
  });
  test("a comment unpublish can't delete still exits 0, and stderr has its link", () => {
    const t = published();
    const r = t.run(UNPUB(), { FAKE_GH_DELETE_FAIL: "1", ...withComments(comment(55)) });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /^unpublished /);
    assert.doesNotMatch(r.stdout, /deleted the comment/);
    assert.match(r.stderr, /could not delete/);
    assert.ok(r.stderr.includes(commentUrl(55)), r.stderr);
  });
  test("comments unpublish can't read still exit 0, and stderr links the PR", () => {
    const t = published();
    const r = t.run(UNPUB(), { FAKE_GH_COMMENTS_FAIL: "1" });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /^unpublished /);
    assert.match(r.stderr, /could not read/);
    assert.ok(r.stderr.includes("https://github.com/acme/app/pull/7"), r.stderr);
  });
  test("a failed push fails unpublish, and the comment stays", () => {
    const t = published();
    writeFileSync(join(t.remote, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n");
    chmodSync(join(t.remote, "hooks", "pre-receive"), 0o755);
    const r = t.run(UNPUB(), withComments(comment(55)));
    assert.equal(r.status, 1);
    assert.doesNotMatch(r.stdout, /unpublished/);
    assert.match(r.stderr, /git push failed/);
    assert.deepEqual(deletions(t), []);
    // The clone now holds a removal that was never pushed; the next run must not take it for done.
    rmSync(join(t.remote, "hooks", "pre-receive"));
    const again = t.run(UNPUB(), withComments(comment(55)));
    assert.match(again.stdout, /^unpublished /, again.stderr);
    assert.deepEqual(t.files(), ["acme/app/pr-7-expert.html"]);
    assert.deepEqual(deletions(t), [DELETE_55]);
  });
  test("unpublish takes the key literally, never as a pattern", () => {
    const t = published();
    const r = t.run(["unpublish", "--owner", "acme", "--repo", "app", "--key", "*"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(t.files().length, 2);
  });
  test("unpublish stops when the page is up under another casing, and gives the command for it", () => {
    const t = published();
    const r = t.run(["unpublish", "--owner", "Acme", "--repo", "App", "--key", "PR-7-summary", "--pr", "7"], withComments(comment(55)));
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
    assert.ok(r.stderr.includes("share.mjs unpublish --owner acme --repo app --key pr-7-summary --pr 7"), r.stderr);
    assert.equal(t.files().length, 2);
    assert.deepEqual(deletions(t), []);
  });
  test("unpublish that can't clone the Pages repo says the page may still be up, not to run setup-pages", () => {
    const t = setup();
    const gone = { EXPLAIN_DIFF_PAGES_REMOTE: join(t.root, "gone.git"), ...withComments(comment(55)) };
    const r = t.run(UNPUB(), gone);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /couldn't clone/);
    assert.ok(r.stderr.includes(`may still be up at ${URL}`), r.stderr);
    assert.match(r.stderr, /pages_repo/);
    assert.doesNotMatch(r.stderr, /setup-pages/);
    assert.deepEqual(deletions(t), []);
    assert.match(t.run(PUB(t), gone).stderr, /run share\.mjs setup-pages/);
  });
  test("unpublish refuses unattended, and touches nothing", () => {
    const t = published();
    const r = t.run(UNPUB(["--pr", "7", "--unattended"]), withComments(comment(55)));
    assert.equal(r.status, 1);
    assert.match(r.stderr, /unattended/);
    assert.equal(t.files().length, 2);
    assert.deepEqual(deletions(t), []);
  });
  test("unpublish rejects bad usage and an unsafe key", () => {
    const t = published();
    for (const bad of [["unpublish", "--owner", "acme"], UNPUB(["--pr", "x"]), UNPUB(["page.html"])]) {
      const r = t.run(bad);
      assert.equal(r.status, 2, bad.join(" "));
      assert.match(r.stderr, /usage: share\.mjs unpublish/);
    }
    const r = t.run(["unpublish", "--owner", "acme", "--repo", "app", "--key", "../x"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /unsafe key/);
    assert.equal(t.files().length, 2);
  });

  // The arguments of a run, under another casing of the owner.
  const cased = (args) => args.map((a) => (a === "acme" ? "Acme" : a));
  test("unpublish names a page whose spelling differs only in case, and touches nothing", () => {
    const t = setup();
    assert.equal(t.run(cased(PUB(t))).status, 0);
    for (const args of [UNPUB(), cased(UNPUB()).map((a) => (a === "pr-7-summary" ? "PR-7-summary" : a))]) {
      const r = t.run(args, withComments(comment(55)));
      assert.equal(r.status, 1, r.stdout);
      assert.doesNotMatch(r.stdout, /no page at|unpublished/);
      assert.match(r.stderr, /differs only in upper and lower case: Acme\/app\/pr-7-summary\.html/);
      assert.deepEqual(t.files(), ["Acme/app/pr-7-summary.html"]);
      assert.deepEqual(deletions(t), []);
    }
  });
  test("unpublish deletes the comment even when its link has another casing than the page", () => {
    const t = setup();
    assert.equal(t.run(cased(PUB(t))).status, 0);
    const r = t.run(cased(UNPUB()), withComments(comment(55)));
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(t.files(), []);
    assert.deepEqual(deletions(t), [["api", "-X", "DELETE", "repos/Acme/app/issues/comments/55"]]);
  });

  test("inherited git pathspec settings don't change which page unpublish removes", () => {
    const t = published();
    const r = t.run(UNPUB([]), { GIT_LITERAL_PATHSPECS: "1" });
    assert.match(r.stdout, /^unpublished /, r.stderr);
    assert.deepEqual(t.files(), ["acme/app/pr-7-expert.html"]);
    const other = setup();
    assert.equal(other.run(cased(PUB(other))).status, 0);
    assert.equal(other.run(UNPUB([]), { GIT_ICASE_PATHSPECS: "1" }).status, 1);
    assert.deepEqual(other.files(), ["Acme/app/pr-7-summary.html"]);
  });

  // Only fails on a disk that ignores case, such as macOS's, where the two are one file.
  test("unpublish removes the right page when two differ only in case", () => {
    const t = published();
    const other = join(t.root, "other.html");
    writeFileSync(other, "another page");
    const sha = git(["hash-object", "-w", other], t.remote).stdout.trim();
    git(["read-tree", "main"], t.remote);
    git(["update-index", "--add", "--cacheinfo", `100644,${sha},Acme/app/pr-7-summary.html`], t.remote);
    const tree = git(["write-tree"], t.remote).stdout.trim();
    git(["update-ref", "refs/heads/main", git(["commit-tree", tree, "-p", "main", "-m", "both"], t.remote).stdout.trim()], t.remote);
    assert.equal(t.files().length, 3);
    const r = t.run(cased(UNPUB([])));
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(t.files(), ["acme/app/pr-7-expert.html", "acme/app/pr-7-summary.html"]);
  });

  test("unpublish refuses a flag it doesn't know, or --pr with no number, and touches nothing", () => {
    const t = published();
    for (const extra of [["--pr=7"], ["--unattended=true"], ["--force"], ["--pr"]]) {
      const r = t.run(UNPUB(extra), withComments(comment(55)));
      assert.equal(r.status, 2, extra.join(" "));
      assert.match(r.stderr, /usage: share\.mjs unpublish/);
    }
    assert.equal(t.files().length, 2);
    assert.deepEqual(deletions(t), []);
  });

  test("unpublish refuses a flag as a value, and a key copied with its .html", () => {
    const t = published();
    for (const bad of [
      ["unpublish", "--owner", "acme", "--repo", "app", "--key", "--pr", "7"],
      ["unpublish", "--owner", "--repo", "app", "--key", "pr-7-summary"],
      UNPUB().map((a) => (a === "pr-7-summary" ? "pr-7-summary.html" : a)),
    ]) {
      const r = t.run(bad, withComments(comment(55)));
      assert.equal(r.status, 2, `${bad.join(" ")}: ${r.stdout}`);
      assert.match(r.stderr, /usage: share\.mjs unpublish/);
    }
    assert.equal(t.files().length, 2);
    assert.deepEqual(deletions(t), []);
  });

  // `publish` comments again when it can't read the comments, so there can be two.
  test("unpublish deletes every copy of its comment, line ending or not", () => {
    const t = published();
    const r = t.run(UNPUB(), withComments(comment(55), comment(56, { body: `Explainer page for this PR: ${URL}\r\n` })));
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(deletions(t).map((c) => c.at(-1).split("/").at(-1)), ["55", "56"]);
  });

  test("unpublish fails, and claims nothing, when the Pages repo can't be cloned", () => {
    const t = setup();
    const r = t.run(UNPUB(), { EXPLAIN_DIFF_PAGES_REMOTE: join(t.root, "missing.git"), ...withComments(comment(55)) });
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /couldn't clone/);
    assert.deepEqual(deletions(t), []);
  });

  test("setup-pages refuses unattended and creates nothing", () => {
    const t = setup();
    const r = t.run(["setup-pages", "--unattended"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /never create the Pages repo unattended/);
    assert.equal(t.calls().filter((c) => c[0] === "repo" && c[1] === "create").length, 0);
  });
  test("setup-pages creates the repo, commits robots.txt and index.html, and enables Pages from main", () => {
    const t = setup();
    const r = t.run(["setup-pages"], { FAKE_GH_NO_PAGES: "1" });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(t.calls().filter((c) => c[0] === "repo" && c[1] === "create"), [["repo", "create", "Octo/explainers", "--public"]]);
    assert.deepEqual(t.files().sort(), ["index.html", "robots.txt"]);
    assert.equal(t.show("robots.txt"), "User-agent: *\nDisallow: /\n");
    assert.ok(t.calls().some((c) => c[0] === "api" && c.includes("POST") && c.includes("repos/Octo/explainers/pages")));
  });
  const posts = (t) => t.calls().filter((c) => c[0] === "api" && c.includes("POST")).length;
  test("setup-pages on an existing repo without Pages finishes the job (files and the POST)", () => {
    const t = setup();
    const r = t.run(["setup-pages"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(t.calls().filter((c) => c[0] === "repo" && c[1] === "create").length, 0);
    assert.deepEqual(t.files().sort(), ["index.html", "robots.txt"]);
    assert.equal(posts(t), 1);
  });
  test("setup-pages re-run after a failed Pages call converges, and a finished setup changes nothing", () => {
    const t = setup();
    // the Pages POST fails the first time: pushed, but not enabled
    const spy = join(t.root, "bin", "gh");
    writeFileSync(spy, readFileSync(spy, "utf8").replace('else if (has("pr", "comment"))', 'else if (has("api", "-X") && e.FAKE_GH_POST_FAIL) process.exitCode = 1;\nelse if (has("pr", "comment"))'));
    const first = t.run(["setup-pages"], { FAKE_GH_NO_PAGES: "1", FAKE_GH_POST_FAIL: "1" });
    assert.equal(first.status, 1);
    const second = t.run(["setup-pages"]);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(t.calls().filter((c) => c[0] === "repo" && c[1] === "create").length, 1);
    assert.equal(posts(t), 2);
    const commits = git(["rev-list", "--count", "main"], t.remote).stdout.trim();
    const third = t.run(["setup-pages"], { FAKE_GH_PAGES_ENABLED: "1" });
    assert.equal(third.status, 0, third.stderr);
    assert.match(third.stdout, /already set up/);
    assert.equal(posts(t), 2);
    assert.equal(git(["rev-list", "--count", "main"], t.remote).stdout.trim(), commits);
  });
});
