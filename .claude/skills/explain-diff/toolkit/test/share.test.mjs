// share.mjs: page naming, page paths, and the `local` open step. Every CLI test
// gets its own state dir and a fake browse dir, so nothing real is touched.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { pageKey, pagePath } from "../scripts/share.mjs";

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
  test("local hands the page to browse ensure --open", () => {
    const { dir, log } = fakeBrowse();
    const r = run(["local", "/p/page.html"], { EXPLAIN_DIFF_BROWSE_DIR: dir });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(readFileSync(log, "utf8")), ["ensure", "/p/page.html", "--open"]);
  });
  test("local --no-open leaves --open off", () => {
    const { dir, log } = fakeBrowse();
    run(["local", "/p/page.html", "--no-open"], { EXPLAIN_DIFF_BROWSE_DIR: dir });
    assert.deepEqual(JSON.parse(readFileSync(log, "utf8")), ["ensure", "/p/page.html"]);
  });
  test("local without browse prints the path and exits 0", () => {
    const r = run(["local", "/p/page.html"], { EXPLAIN_DIFF_BROWSE_DIR: join(tmp(), "nope") });
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), "page: /p/page.html");
  });
});
