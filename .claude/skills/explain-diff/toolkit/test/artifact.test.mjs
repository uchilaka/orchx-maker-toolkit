// share.mjs artifact: attaching a page to its PR as a GitHub pull request artifact.
// GitHub runs an artifact's inline scripts but loads nothing from outside, so the
// diagrams are drawn first. The CLI tests use a fake gh and a fake exporter: nothing
// reaches GitHub, and nothing renders.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
  test("a page with no diagrams comes back unchanged, and nothing is rendered", () => {
    const { out, seen } = draw("<body><p>x</p></body>");
    assert.equal(out, "<body><p>x</p></body>");
    assert.deepEqual(seen, []);
  });
  test("refuses a drawing that carries a script or loads something", () => {
    for (const bad of ["<svg><script>1</script></svg>", "<svg><style>@import url(x);</style></svg>", '<svg><image href="https://x.example/a.png"/></svg>', '<svg><g onclick="x()"/></svg>']) {
      assert.throws(() => drawMermaid(page('<pre class="mermaid">A</pre>'), () => bad), /diagram 1/, bad);
    }
  });
  test("a drawing's own $ signs survive", () => {
    assert.ok(drawMermaid(page('<pre class="mermaid">A</pre>'), () => "<svg>$& $1 $$</svg>").includes("<svg>$& $1 $$</svg>"));
  });
});

describe("artifactDecision", () => {
  const ok = { target: { kind: "pr", number: "7" }, repos: [{ visibility: "PRIVATE" }], prFound: true, ownPr: true, labels: [], hasArtifacts: true, unattended: false };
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
      [{ hasArtifacts: false }, /gh extension install github\/gh-pr-artifact/],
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
  test("a security label warns on a public repo, where anyone can read the artifact", () => {
    const labels = ["security"];
    assert.match(artifactDecision({ ...ok, labels, repos: [{ visibility: "PUBLIC" }] }).warning, /security label/);
    assert.equal(artifactDecision({ ...ok, labels }).warning, undefined);
  });
});

const FAKE_GH = `#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const a = process.argv.slice(2), e = process.env;
appendFileSync(e.FAKE_LOG, JSON.stringify(a) + "\\n");
const has = (...w) => w.every((x, i) => a[i] === x);
if (has("api", "user")) process.stdout.write("octo\\n");
else if (has("extension", "list")) process.stdout.write(e.FAKE_NO_EXT ? "gh other\\tx/gh-other\\tv1\\n" : "gh pr-artifact\\tgithub/gh-pr-artifact\\tv0.5.1\\n");
else if (has("pr", "view")) {
  if (a[a.indexOf("--json") + 1].split(",").some((f) => !${JSON.stringify(GH_PR_FIELDS)}.includes(f))) process.exit(1);
  process.stdout.write(JSON.stringify({ url: "https://github.com/acme/app/pull/" + a[2], author: { login: e.FAKE_AUTHOR || "octo" }, headRepository: { nameWithOwner: "acme/app" }, isCrossRepository: false, isDraft: false, labels: [], headRefOid: e.FAKE_HEAD || "${HEAD}" }));
} else if (has("repo", "view")) process.stdout.write(JSON.stringify({ visibility: "PRIVATE" }));
else if (has("pr-artifact", "publish")) {
  if (e.FAKE_PUBLISH_FAIL) { process.stderr.write("HTTP 403: not enabled for you\\n"); process.exit(1); }
  const file = a.find((x) => x.includes(".html#"));
  writeFileSync(e.FAKE_SENT, readFileSync(file.slice(0, file.lastIndexOf("#"))));
  process.stdout.write("created\\t3\\t" + file.slice(file.lastIndexOf("#") + 1) + "\\tpage.html\\t\\n");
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
    f.write('<svg id="%s"><text>drawn</text></svg>' % stem)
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
    const r = spawnSync("bash", [join(HERE, "../scripts/collect.sh"), "7"], { encoding: "utf8", cwd: HERE, env: { ...process.env, PATH: `${dirname(t.page)}/bin:${process.env.PATH}`, FAKE_LOG: join(dirname(t.page), "log") } });
    const [view] = readFileSync(join(dirname(t.page), "log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(view[view.indexOf("--json") + 1].split(",").includes("headRefOid"), r.stderr);
  });
});
