---
name: ux-explain-diff
description: Use when a pull request changes something people see and reviewers need to see it — "/ux-explain-diff", "show the UI changes on this PR", "add before/after screenshots", "visual diff for this PR", "screenshot this change", "show the UX landing in this PR". Works for web pages, components, or any before/after images. Not for explaining code (that's /explain-diff), and not a visual regression test for CI.
---

# /ux-explain-diff: show what a PR changes on screen

Builds one HTML page of before/after images and publishes it to the PR's **Artifacts** tab. On each image, dragging a handle on the dividing line reveals either version. Overlay and Both views sit below it.

```text
/ux-explain-diff [PR number or URL] [screens to show]
```

With no PR given, use the current branch's PR. With no PR at all, build the page and stop before publishing.

## 1. Choose the screens

Read the PR's diff and list what a person would see differently, the changes to existing screens first. Then add new and removed screens. If nothing visible changed, say so and stop.

Pick the state that shows the change. A fixed rounding error needs the input that triggered it.

## 2. Get both versions

- **After** is the PR's head commit. **Before** is where it left the base branch: `git merge-base origin/<base> <head>`.
- Check out each one you don't have with `git worktree add --detach <temp folder> <commit>`, never by switching the user's checkout.
- Run the project's app from each, on different ports, the way the project's docs say. Use the same sample data in both, never real customer data.
- **Someone else's PR:** running it runs their code on this machine. Ask the user first.

Can't run it, or it isn't a web page (a terminal, a mobile app)? Use images: ones the user has, or ones you make from each version's real output. Say in `source` how they were made.

## 3. Write the manifest

A JSON file outside the repo. Paths are relative to it.

```json
{
  "title": "What this PR changes on screen",
  "intro": "The empty cart now suggests what to do next.",
  "source": "Captured in Chrome at commit 1a2b3c4, with sample data.",
  "comparisons": [
    {
      "section": "Changed",
      "title": "Empty cart",
      "note": "It used to be a dead end. It now links back to the catalog.",
      "alt": "cart page with no items",
      "before": { "url": "http://localhost:4001/cart" },
      "after": { "url": "http://localhost:4002/cart" },
      "selector": "main",
      "waitFor": "[data-loaded]"
    }
  ]
}
```

| Key | Meaning |
| --- | --- |
| `before`, `after` | One of `url`, `file` (HTML) or `image` (PNG, JPEG, WebP; add `"scale": 2` for a Retina screenshot). Leave out `before` for a new screen, or `after` for a removed one |
| `title`, `alt` | Required. `alt` says what the image shows |
| `note` | What changed and why it matters to the person using it |
| `section` | Heading shared by neighbouring comparisons, such as Changed or New |
| `labels` | Replaces Before and After, e.g. `["Light", "Dark"]` for a new screen's themes |
| `width`, `height` | Window size, 1280 by 800 unless set. Add a second comparison at 390 when the phone layout changed |
| `theme` | `light` or `dark`, for pages that follow the system setting |
| `selector`, `waitFor` | Capture only this element; wait for this one first |

Crop to what changed with `selector`. A small change in a full-page image is easy to miss.

## 4. Build and check

```bash
node "${CLAUDE_SKILL_DIR}/scripts/ux-diff.mjs" <manifest.json> --out <temp folder>/ux-comparison.html
```

It prints one line per comparison. Exit 2 means nothing was written, and says why.

- **`IDENTICAL`:** the change isn't in the picture. Fix the URL, the state or the crop, or drop that comparison. Never publish it as a change.
- **`warning`:** a console error or a file that didn't load. Look at that image before trusting it.
- **More changed than expected:** look for clocks, random data or a half-loaded page.

Then **open every file in the images folder it names.** Check that each shows what its title says and holds no names, emails, tokens, customer data or internal addresses. Open the page for the user too.

## 5. Publish, after a yes

Ask once, naming the PR and the number of images, and whether to link the page from the PR description. On a public repo, treat the page as public.

```bash
gh pr-artifact publish <PR URL> '<temp folder>/ux-comparison.html#UX comparison' --commit <full after SHA>
gh pr-artifact list <PR URL> --json name,url
```

- Before running it, check that the PR's head is still the commit you captured. If not, capture again.
- The same name updates the page in place, so run it again after new commits. An artifact belongs to its commit and can drop out of the default view after a push.
- `gh pr-artifact` missing? Ask to install it: `gh extension install github/gh-pr-artifact --pin v0.5.1`.
- PR artifacts are a public preview. To see the tab, each viewer turns on **Pull Request Artifacts** under their profile picture > **Feature preview**. If publishing isn't available, hand over the HTML file: it works on its own.

## 6. Finish

Stop the servers you started and remove the worktrees you added. Reply with the artifact link, what it shows, and anything you couldn't capture.

## Requirements

- Node 20 or later and npm. The first run installs a pinned `playwright-core` into `~/.claude/state/ux-explain-diff/` (`UX_DIFF_STATE_DIR` moves it).
- Google Chrome, or `UX_DIFF_CHROME` set to a Chromium binary
- `gh`, signed in with write access to the repo, for publishing

## Tests

```bash
node --test "${CLAUDE_SKILL_DIR}"/test/*.test.mjs
UX_DIFF_BROWSER_TESTS=1 node --test "${CLAUDE_SKILL_DIR}"/test/*.test.mjs   # also drives the page in Chrome
```
