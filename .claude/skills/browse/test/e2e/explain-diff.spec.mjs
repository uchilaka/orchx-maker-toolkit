import { test, expect } from "@playwright/test";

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
