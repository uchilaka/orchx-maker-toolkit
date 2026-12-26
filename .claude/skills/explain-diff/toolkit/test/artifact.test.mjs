// share.mjs artifact: attaching a page to its PR as a GitHub pull request artifact.
// GitHub runs an artifact's inline scripts but loads nothing from outside, so the
// diagrams are drawn first. The CLI tests use a fake gh and a fake exporter: nothing
// reaches GitHub, and nothing renders.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { artifactDecision, drawMermaid, inlinedMermaid, inlineMermaid, mermaidBlocks } from "../scripts/share.mjs";
import * as MERMAID from "../../../browse/mermaid-loader.mjs";
import { build } from "./pages.mjs";
import { GH_PR_FIELDS } from "./gh-fields.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SHARE = join(HERE, "../scripts/share.mjs");
const tmp = () => mkdtempSync(join(tmpdir(), "explain-diff-"));
const HEAD = "a".repeat(40);

describe("drawMermaid", () => {
  const page = (body) => inlineMermaid(`<title>T</title><body>${body}</body>`, MERMAID);
  const draw = (html) => {
    const seen = [];
    const out = drawMermaid(html, (source, id) => { seen.push([source, id]); return `<svg id="${id}"></svg>`; });
    return { out, seen };
  };

  test("replaces each block with its drawing, in order, and drops the runtime", () => {
    const { out, seen } = draw(page('<pre class="mermaid">A</pre><p>x</p><pre class="mermaid">B</pre>'));
    assert.deepEqual(seen, [["A", "diagram-1"], ["B", "diagram-2"]]);
    assert.match(out, /<svg id="diagram-1"><\/svg>.*<p>x<\/p>.*<svg id="diagram-2"><\/svg>/s);
    assert.equal(inlinedMermaid(out), null);
    assert.ok(!out.includes("cdn.jsdelivr.net"));
    assert.ok(!out.includes('class="mermaid"'));
  });
  test("hands the renderer the text a browser would read from the block", () => {
    const { seen } = draw(page('<pre class="mermaid">A[&lt;slug&gt;] --&gt; B[&quot;x &amp; y&quot;] &#39;&#x41; &amp;lt;</pre>'));
    assert.equal(seen[0][0], `A[<slug>] --> B["x & y"] 'A &lt;`);
  });
  test("a block only named in a comment or a script is left alone", () => {
    const inert = '<!-- <pre class="mermaid">no</pre> --><script>const s = \'<pre class="mermaid">no</pre>\';</script>';
    const { out, seen } = draw(page(`${inert}<pre class="mermaid">A</pre>`));
    assert.deepEqual(seen.map(([s]) => s), ["A"]);
    assert.ok(out.includes(inert));
  });
  test("reads a block as a browser does: no first newline, no comments, common entities", () => {
    const { seen } = draw(page('<pre class="mermaid">\n---\ntitle: T\n---\nA<!-- c -->B: x &rarr; y</pre>'));
    assert.equal(seen[0][0], "---\ntitle: T\n---\nAB: x \u2192 y");
  });
  test("an entity it can't read is named, not passed on for mermaid to misparse", () => {
    for (const name of ["bogus", "constructor"]) {
      assert.throws(() => draw(page(`<pre class="mermaid">A &${name}; B</pre>`)), new RegExp(`&${name};`));
    }
  });
  test("a page with no diagrams comes back unchanged, and nothing is rendered", () => {
    const { out, seen } = draw("<body><p>x</p></body>");
    assert.equal(out, "<body><p>x</p></body>");
    assert.deepEqual(seen, []);
  });
  const place = (svg) => drawMermaid(page('<pre class="mermaid">A</pre>'), () => svg);
  for (const [what, bad] of Object.entries({
    script: "<svg><script>1</script></svg>",
    "an HTML form": '<svg><foreignObject><form action="https://x.example/"><input name="pw"/></form></foreignObject></svg>',
    "an image": '<svg><image href="https://x.example/a.png"/></svg>',
    "an animation, which can rewrite a link": '<svg><a href="#m"><set attributeName="href" to="javascript:x()"/></a></svg>',
    "a handler": '<svg><g onclick="x()"/></svg>',
    "a handler after a slash": "<svg/onload=x()></svg>",
    "a handler with no space before it": '<svg id="a"onclick="x()"></svg>',
    "a javascript: link": '<svg><a href="javascript:x()">t</a></svg>',
    "a javascript: link split by an entity": '<svg><a xlink:href="java&#10;script:x()">t</a></svg>',
    "a data: link": '<svg><a href="data:text/html,x">t</a></svg>',
    "a protocol-relative link": '<svg><a href="//x.example/">t</a></svg>',
    "an outside reference on something that isn't a link": '<svg><use href="https://x.example/a.svg#b"/></svg>',
    "an import": "<svg><style>@import 'x.css';</style></svg>",
    "an import spelled with an entity": "<svg><style>&#64;import 'x.css';</style></svg>",
    "an outside url() in a style": "<svg><style>.a{fill:url(https://x.example/a)}</style></svg>",
    "an outside url() in an attribute": '<svg><g style="fill: url( \'//x.example/a\')"/></svg>',
    "an escaped url() in a style": "<svg><style>.a{fill:\\75rl(https://x.example/a)}</style></svg>",
    "an unclosed tag": "<svg><g <b></svg>",
  })) {
    test(`refuses a drawing with ${what}`, () => assert.throws(() => place(bad), /diagram 1/));
  }
  test("label text that reads like code is only text", () => {
    for (const label of ["retry once = true", "onClick = submit", "src=//x url(https://x) @import", "&lt;script&gt; javascript:x"]) {
      const svg = `<svg aria-label="only = 3"><text>${label}</text></svg>`;
      assert.ok(place(svg).includes(svg), label);
    }
  });
  test("links to a web page, and references inside the drawing, are fine", () => {
    const svg = '<svg><style>#a .m{fill:url(#g);}</style><a xlink:href="https://github.com/acme/app"><path marker-end="url(#arrow)"/></a><use href="#g"/></svg>';
    assert.ok(place(svg).includes(svg));
  });
  test("a drawing's own $ signs survive", () => {
    assert.ok(drawMermaid(page('<pre class="mermaid">A</pre>'), () => "<svg>$& $1 $$</svg>").includes("<svg>$& $1 $$</svg>"));
  });
});

describe("artifactDecision", () => {
  const ok = { target: { kind: "pr", number: "7" }, repos: [{ visibility: "PRIVATE" }], prFound: true, ownPr: true, labels: [], hasArtifactExtension: true, unattended: false };
  test("a private repo's PR can carry the page: only people who can see the PR see it", () => {
    assert.deepEqual(artifactDecision(ok), { action: "ask" });
  });
  test("only a PR has artifacts", () => {
    assert.equal(artifactDecision({ ...ok, target: { kind: "branch", branch: "x" } }).action, "local");
  });
  test("each missing piece keeps the page local, and says which", () => {
    for (const [over, reason] of [
      [{ foreignHost: "ghe.corp.example" }, /ghe\.corp\.example/],
      [{ prFound: false }, /couldn't see the PR/],
      [{ hasArtifactExtension: false }, /gh extension install github\/gh-pr-artifact/],
      [{ unattended: true }, /unattended/],
    ]) {
      const d = artifactDecision({ ...ok, ...over });
      assert.equal(d.action, "local");
      assert.match(d.reason, reason);
    }
  });
  test("someone else's PR is asked about with a warning", () => {
    assert.match(artifactDecision({ ...ok, ownPr: false }).warning, /someone else's/);
  });
  test("a public repo's PR always warns that anyone can read the page", () => {
    assert.match(artifactDecision({ ...ok, repos: [{ visibility: "PUBLIC" }] }).warning, /repo is public.*anyone/);
    assert.match(artifactDecision({ ...ok, repos: [{ visibility: null }] }).warning, /may be public.*anyone/);
    assert.match(artifactDecision({ ...ok, repos: [{ visibility: "PRIVATE" }, { visibility: "PUBLIC" }] }).warning, /anyone/);
  });
  test("a security label, or labels that can't be read, warn where anyone may read the page", () => {
    for (const visibility of ["PUBLIC", null]) {
      assert.match(artifactDecision({ ...ok, labels: ["security"], repos: [{ visibility }] }).warning, /has a security label/);
      assert.match(artifactDecision({ ...ok, labels: null, repos: [{ visibility }] }).warning, /labels couldn't be checked/);
    }
    assert.equal(artifactDecision({ ...ok, labels: ["security"] }).warning, undefined);
  });
});

const FAKE_GH = `#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const a = process.argv.slice(2), e = process.env;
appendFileSync(e.FAKE_LOG, JSON.stringify(a) + "\\n");
const has = (...w) => w.every((x, i) => a[i] === x);
if (e.FAKE_CWD_ONLY && has("pr", "diff")) process.stdout.write("diff --git a/x b/x\\n");
else if (has("api", "user")) process.stdout.write("octo\\n");
else if (has("extension", "list")) process.stdout.write(e.FAKE_NO_EXT ? "gh other\\tx/gh-other\\tv1\\n" : "gh pr-artifact\\t" + (e.FAKE_EXT || "github/gh-pr-artifact") + "\\tv0.5.1\\n");
else if (has("pr", "view")) {
  if (a[a.indexOf("--json") + 1].split(",").some((f) => !${JSON.stringify(GH_PR_FIELDS)}.includes(f))) process.exit(1);
  process.stdout.write(JSON.stringify({ url: (e.FAKE_URL || "https://github.com/acme/app/pull/") + a[2], author: { login: e.FAKE_AUTHOR || "octo" }, headRepository: { nameWithOwner: "acme/app" }, isCrossRepository: false, isDraft: false, labels: JSON.parse(e.FAKE_LABELS || "[]"), headRefOid: e.FAKE_HEAD || "${HEAD}" }));
} else if (has("repo", "view")) process.stdout.write(JSON.stringify({ visibility: e.FAKE_VISIBILITY || "PRIVATE" }));
else if (has("pr-artifact", "publish")) {
  if (e.FAKE_PUBLISH_FAIL) { process.stderr.write("HTTP 403: not enabled for you\\n"); process.exit(1); }
  const file = a.find((x) => x.includes(".html#"));
  writeFileSync(e.FAKE_SENT, readFileSync(file.slice(0, file.lastIndexOf("#"))));
  process.stdout.write((e.FAKE_STATUS ?? "created\\t3") + "\\t" + file.slice(file.lastIndexOf("#") + 1) + "\\tpage.html\\t\\n");
} else process.exit(1);
`;
const FAKE_EXPORT = `import os, sys
a = sys.argv[1:]
src, out = a[0], a[a.index("--out") + 1]
if os.environ.get("FAKE_DRAW_FAIL"):
    sys.exit("mermaid-export: no Chrome or Chromium found")
assert a[a.index("--format") + 1] == "svg"
stem = os.path.splitext(os.path.basename(src))[0]
with open(os.path.join(out, stem + ".svg"), "w") as f:
    f.write(os.environ.get("FAKE_SVG") or '<svg id="%s"><text>drawn</text></svg>' % stem)
`;

describe("CLI artifact", () => {
  const setup = () => {
    const root = tmp();
    const bin = join(root, "bin"), exporter = join(root, "check-mermaid-artifact", "scripts");
    mkdirSync(bin); mkdirSync(exporter, { recursive: true });
    writeFileSync(join(bin, "gh"), FAKE_GH); chmodSync(join(bin, "gh"), 0o755);
    writeFileSync(join(exporter, "mermaid-export.py"), FAKE_EXPORT);
    const page = join(root, "page.html"), sent = join(root, "sent.html"), log = join(root, "log");
    writeFileSync(page, build("teach-me"));
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_LOG: log, FAKE_SENT: sent, EXPLAIN_DIFF_EXPORT_DIR: join(root, "check-mermaid-artifact"), EXPLAIN_DIFF_CONFIG: join(root, "none.yml") };
    const run = (extra = {}, args = ["artifact", page, "--owner", "acme", "--repo", "app", "--key", "pr-7-teach-me", "--pr", "7", "--head", HEAD]) =>
      spawnSync(process.execPath, [SHARE, ...args], { encoding: "utf8", env: { ...env, ...extra } });
    const published = () => readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((c) => c[0] === "pr-artifact");
    return { page, sent, run, published };
  };

  test("attaches a drawn copy under the page's key, tied to the explained commit, and prints its URL", () => {
    const t = setup();
    const before = readFileSync(t.page, "utf8");
    const r = t.run();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "attached https://github.com/acme/app/pull/7/artifacts/3");
    const [args] = t.published();
    assert.deepEqual(args.slice(0, 5), ["pr-artifact", "publish", "7", "-R", "acme/app"]);
    assert.ok(args.some((x) => x.endsWith(".html#pr-7-teach-me")), args.join(" "));
    assert.equal(args[args.indexOf("--commit") + 1], HEAD);
    const html = readFileSync(t.sent, "utf8");
    assert.match(html, /<svg id="diagram-1"/);
    assert.deepEqual(mermaidBlocks(html), [], "no diagram is left as source");
    assert.ok(!html.includes("cdn.jsdelivr.net"));
    assert.ok(html.includes('id="quiz-data"'), "the quiz still ships");
    assert.equal(readFileSync(t.page, "utf8"), before, "the local page keeps its live diagrams");
  });
  test("a PR that moved on since the page was written is refused", () => {
    const t = setup();
    const r = t.run({ FAKE_HEAD: "b".repeat(40) });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^local .*aaaaaaa.*bbbbbbb/);
    assert.deepEqual(t.published(), []);
  });
  test("without the extension the page stays local, and nothing is installed", () => {
    const t = setup();
    const r = t.run({ FAKE_NO_EXT: "1" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^local .*gh extension install/);
    assert.deepEqual(t.published(), []);
  });
  test("an extension that only looks like it isn't used", () => {
    const t = setup();
    assert.match(t.run({ FAKE_EXT: "not-github/gh-pr-artifact" }).stdout, /^local .*gh extension install/);
    assert.deepEqual(t.published(), []);
  });
  test("a second publish under the same key is a new version, not a failure", () => {
    const r = setup().run({ FAKE_STATUS: "updated\t3" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^attached .*\/artifacts\/3$/m);
  });
  test("an answer it doesn't recognise is a failure, even with exit 0", () => {
    const r = setup().run({ FAKE_STATUS: "queued" });
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
  });
  const idOf = (t, env) => JSON.parse(t.run(env, ["decide", "7"]).stdout).artifact.warningId;
  test("a warning stops the attach until the caller passes that warning's id", () => {
    const t = setup();
    const env = { FAKE_VISIBILITY: "PUBLIC" };
    const r = t.run(env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^local .*anyone.*--accept-warning [0-9a-f]{12}/);
    assert.deepEqual(t.published(), []);
    const page = ["artifact", t.page, "--owner", "acme", "--repo", "app", "--key", "k", "--pr", "7", "--head", HEAD];
    const id = idOf(t, env);
    const warning = JSON.parse(t.run(env, ["decide", "7"]).stdout).artifact.warning;
    assert.equal(id, createHash("sha256").update(warning).digest("hex").slice(0, 12));
    assert.match(id, /^[0-9a-f]{12}$/);
    assert.match(t.run(env, [...page, "--accept-warning", id]).stdout, /^attached /);
  });
  test("an id for a different warning is refused, shown the new one, and attaches nothing", () => {
    const t = setup();
    const page = ["artifact", t.page, "--owner", "acme", "--repo", "app", "--key", "k", "--pr", "7", "--head", HEAD];
    const before = idOf(t, { FAKE_VISIBILITY: "PUBLIC" });
    const env = { FAKE_VISIBILITY: "PUBLIC", FAKE_LABELS: JSON.stringify([{ name: "security" }]) };
    const after = idOf(t, env);
    assert.notEqual(before, after);
    const r = t.run(env, [...page, "--accept-warning", before]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.startsWith("local "), r.stdout);
    assert.ok(r.stdout.includes(`--accept-warning ${after}`), r.stdout);
    assert.deepEqual(t.published(), []);
  });
  test("--accept-warning needs the id: bare or malformed is a usage error", () => {
    const t = setup();
    const page = ["artifact", t.page, "--owner", "acme", "--repo", "app", "--key", "k", "--pr", "7", "--head", HEAD];
    for (const bad of [[], ["--unattended"], ["nonsense"]]) {
      const r = t.run({ FAKE_VISIBILITY: "PUBLIC" }, [...page, "--accept-warning", ...bad]);
      assert.equal(r.status, 2, bad.join(" "));
      assert.match(r.stderr, /--accept-warning/);
    }
  });
  test("an unattended run never attaches, whatever was accepted", () => {
    const t = setup();
    const page = ["artifact", t.page, "--owner", "acme", "--repo", "app", "--key", "k", "--pr", "7", "--head", HEAD];
    assert.match(t.run({}, [...page, "--unattended", "--accept-warning", "0".repeat(12)]).stdout, /^local .*unattended/);
    assert.deepEqual(t.published(), []);
    const d = JSON.parse(t.run({}, ["decide", "https://github.com/acme/app/pull/7", "--unattended"]).stdout);
    assert.equal(d.artifact.action, "local");
  });
  test("a PR on another host is refused even when only its number was given", () => {
    const t = setup();
    const env = { FAKE_URL: "https://ghe.corp.example/acme/app/pull/" };
    const d = JSON.parse(t.run(env, ["decide", "7"]).stdout);
    assert.match(d.reason, /ghe\.corp\.example/);
    assert.match(d.artifact.reason, /ghe\.corp\.example/);
    assert.match(t.run(env).stdout, /^local .*ghe\.corp\.example/);
    assert.deepEqual(t.published(), []);
  });
  test("a PR that turns out to be another repo's is refused", () => {
    const t = setup();
    assert.match(t.run({ FAKE_URL: "https://github.com/acme/other/pull/" }).stdout, /^local .*acme\/other.*acme\/app/);
    assert.deepEqual(t.published(), []);
  });
  test("a drawn copy that fails check-page is never sent", () => {
    const t = setup();
    const r = t.run({ FAKE_SVG: `<svg><text>${"AKIA" + "ABCDEFGHIJKLMNOP"}</text></svg>` });
    assert.match(r.stdout, /^local .*fails check-page/);
    assert.deepEqual(t.published(), []);
  });
  test("a page that can't be read isn't reported as failing the check", () => {
    const t = setup();
    const r = t.run({}, ["artifact", join(dirname(t.page), "gone.html"), "--owner", "acme", "--repo", "app", "--key", "k", "--pr", "7", "--head", HEAD]);
    assert.equal(r.status, 2);
    assert.doesNotMatch(r.stderr, /Fix the problems/);
  });
  test("diagrams that can't be drawn keep the page local, with the reason", () => {
    const t = setup();
    const r = t.run({ FAKE_DRAW_FAIL: "1" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^local .*no Chrome or Chromium found/);
    assert.deepEqual(t.published(), []);
  });
  test("a failed publish exits 1 with gh's own error", () => {
    const t = setup();
    const r = t.run({ FAKE_PUBLISH_FAIL: "1" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /HTTP 403: not enabled for you/);
    assert.equal(r.stdout, "");
  });
  test("a page that fails check-page is never sent", () => {
    const t = setup();
    writeFileSync(t.page, build("teach-me", { placeholders: true }));
    const r = t.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not attached/);
    assert.ok(!existsSync(t.sent));
  });
  test("bad usage exits 2: a short sha, or no PR", () => {
    const t = setup();
    const base = ["artifact", t.page, "--owner", "acme", "--repo", "app", "--key", "k"];
    assert.equal(t.run({}, [...base, "--pr", "7", "--head", "abc1234"]).status, 2);
    assert.equal(t.run({}, [...base, "--head", HEAD]).status, 2);
  });
  test("decide reports the artifact beside the Pages answer, for a PR only", () => {
    const t = setup();
    const d = JSON.parse(t.run({ FAKE_AUTHOR: "someone" }, ["decide", "https://github.com/acme/app/pull/7"]).stdout);
    assert.equal(d.action, "local");
    assert.equal(d.artifact.action, "ask");
    assert.match(d.artifact.warning, /someone else's/);
    assert.equal(JSON.parse(t.run({}, ["decide", "main"]).stdout).artifact, undefined);
  });
  test("collect.sh prints the full head sha the artifact is tied to", () => {
    const t = setup();
    const root = dirname(t.page), work = join(root, "work");
    mkdirSync(work);
    spawnSync("git", ["init", "-q", work]);
    const r = spawnSync("bash", [join(HERE, "../scripts/collect.sh"), "7"], { encoding: "utf8", cwd: work, env: { ...process.env, PATH: `${root}/bin:${process.env.PATH}`, FAKE_LOG: join(root, "log"), FAKE_CWD_ONLY: "1" } });
    assert.ok(r.stdout.includes(HEAD), r.stdout + r.stderr);
  });
});
