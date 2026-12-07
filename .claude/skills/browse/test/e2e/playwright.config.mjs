import { defineConfig, devices } from "@playwright/test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inlineMermaid } from "../../../explain-diff/toolkit/scripts/share.mjs";
import * as mermaid from "../../mermaid-loader.mjs";

// serve-md writes a registry entry under $HOME/.claude/state/browse/ once it's
// listening. A throwaway HOME keeps test runs out of the real registry, where they'd
// show up as a server for the user's /browse to find.
const home = mkdtempSync(join(tmpdir(), "browse-e2e-home-"));
const PORT = 4790;

// explain-diff.spec.mjs's page: /explain-diff's template with the diagram runtime
// inlined, as a finished page has it. Built here, before the server starts, and only
// when it would change: the server reloads every open page when a file in fixtures/
// is written, and this file is loaded again by each worker, mid-run.
const explainDiffPage = resolve(import.meta.dirname, "fixtures/explain-diff-page.html");
const built = inlineMermaid(readFileSync(resolve(import.meta.dirname, "../../../explain-diff/toolkit/assets/template.html"), "utf8"), mermaid);
if (!existsSync(explainDiffPage) || readFileSync(explainDiffPage, "utf8") !== built) writeFileSync(explainDiffPage, built);

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.mjs",
  fullyParallel: false,
  // One worker: serve-md tells every open page to reload when any file under the folder
  // changes, so reload.spec.mjs saving a fixture would reload pages in other workers'
  // tests mid-run.
  workers: 1,
  forbidOnly: !!process.env.CI,
  // TODO(LAR-568): a retry hides flaky tests, and the suite needs the live CDNs.
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `node ${resolve(import.meta.dirname, "../../serve-md.mjs")} ${resolve(import.meta.dirname, "fixtures")} --port ${PORT}`,
    url: `http://localhost:${PORT}/wide.md`,
    env: { HOME: home },
    reuseExistingServer: false,
    timeout: 15_000,
  },
});
