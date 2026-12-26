import { test, expect } from "@playwright/test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { drawMermaid, svgRenderer } from "../../../explain-diff/toolkit/scripts/share.mjs";

// An /explain-diff page draws its diagrams with the same runtime as /browse, inlined
// into the page. This serves the template the way a finished page is served: as-is, in
// the CSP sandbox, where localStorage throws and the theme starts on System.
// playwright.config.mjs builds the page before the server starts.
const BLOCKS = 4;

test("an explain-diff page draws its own diagrams, and follows the OS and the theme switch", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const nextRender = () => page.evaluate(() => new Promise((r) => addEventListener("explain-diff:mermaid-rendered", r, { once: true })));
  const fill = () => page.locator("pre.mermaid svg .node rect").first().evaluate((el) => getComputedStyle(el).fill);

  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/explain-diff-page.html");
  const diagrams = page.locator("pre.mermaid svg");
  await expect(diagrams).toHaveCount(BLOCKS);
  const lightFill = await fill();

  // System: the OS turning dark redraws, with <html> untouched.
  let rendered = nextRender();
  await page.emulateMedia({ colorScheme: "dark" });
  await rendered;
  await expect(diagrams).toHaveCount(BLOCKS);
  const darkFill = await fill();
  expect(darkFill).not.toBe(lightFill);

  // The switch wins over the OS.
  rendered = nextRender();
  await page.getByRole("button", { name: "Light" }).click();
  await rendered;
  expect(await fill()).toBe(lightFill);
  expect(errors).toEqual([]);
});

// Mermaid puts class="label" on its own text, so a page rule for the Before/After
// captions must not reach inside a diagram: uppercase text overflows the box mermaid
// measured for it, and gets cut off.
test("the Before/After caption style stays out of the diagrams", async ({ page }) => {
  await page.goto("/explain-diff-page.html");
  const label = page.locator(".pair pre.mermaid svg .node .label").first();
  await expect(label).toBeVisible();
  const style = (l) => l.evaluate((el) => { const c = getComputedStyle(el); return [c.textTransform, c.letterSpacing]; });
  expect(await style(label)).toEqual(["none", "normal"]);
  const color = (l) => l.evaluate((el) => getComputedStyle(el).color);
  expect(await color(label)).not.toBe(await color(page.locator(".pair .before > .label")));
  expect((await style(page.locator(".pair .before > .label")))[0]).toBe("uppercase");
});

// The copy attached to a PR: GitHub runs its scripts but loads nothing from outside, so
// its diagrams are drawn beforehand. This is the only test that puts the real exporter's
// output through share.mjs's filter and into a browser. The exporter finds its own Chrome
// (MERMAID_CHROME overrides it) and fetches mermaid-cli through npx.
test("a page drawn for a PR shows every diagram with nothing loaded from outside", async ({ page }) => {
  test.setTimeout(120_000);
  const extra = `<pre class="mermaid">
sequenceDiagram
  A-&gt;&gt;B: retry once = true &rarr; done</pre><pre class="mermaid">
flowchart LR
  F["&lt;form action='https://x.example/'&gt;&lt;input name='pw'/&gt;&lt;/form&gt;"] --&gt; G</pre>`;
  const built = readFileSync(resolve(import.meta.dirname, "fixtures/explain-diff-page.html"), "utf8");
  const end = built.lastIndexOf("</main>");
  expect(end).toBeGreaterThan(0);
  const drawn = drawMermaid(built.slice(0, end) + extra + built.slice(end), svgRenderer(mkdtempSync(join(tmpdir(), "drawn-"))));

  const url = "https://artifact.test/";
  const outside = [];
  await page.route("**/*", (r) => {
    if (r.request().url() === url) return r.fulfill({ contentType: "text/html; charset=utf-8", body: drawn });
    outside.push(r.request().url());
    return r.abort();
  });
  await page.goto(url);
  const svgs = page.locator(".drawn > svg");
  await expect(svgs).toHaveCount(BLOCKS + 2);
  await expect(page.locator("pre.mermaid")).toHaveCount(0);
  const seen = await svgs.evaluateAll((all) => all.map((svg) => {
    const box = svg.getBoundingClientRect();
    return { id: svg.id, drawn: box.width > 20 && box.height > 20, text: svg.textContent.trim().length > 0 };
  }));
  expect(seen.filter((s) => !s.drawn || !s.text)).toEqual([]);
  expect(new Set(seen.map((s) => s.id)).size).toBe(seen.length);
  await expect(page.locator(".drawn form, .drawn input")).toHaveCount(0);
  await expect(page.locator(".drawn", { hasText: "retry once = true \u2192 done" })).toHaveCount(1);
  expect(outside.filter((u) => /mermaid|x\.example/.test(u))).toEqual([]);
});
