# UX Explain Diff Skill

## Overview
The `ux-explain-diff` skill shows reviewers what a pull request changes on screen. It builds one page of before/after images and publishes it to the PR's Artifacts tab.

```mermaid
flowchart LR
  before["Before: where the PR branched"] --> build["ux-diff.mjs"]
  after["After: the PR's head commit"] --> build
  build --> page["One HTML page"]
  build --> images["Images to check"]
  images -->|you say yes| tab["PR's Artifacts tab"]
  page --> tab
```

## Features
- **A handle on the image:** drag it left or right, or use the arrow keys, to reveal either version. Overlay fades between the two, and Both stacks them.
- **Pages or pictures:** captures running pages and HTML files, or takes images you already have, such as terminal or mobile screenshots.
- **New and removed screens** appear as a single labelled image.
- **Says when nothing changed:** a pair that comes out identical is named, so it doesn't get published as a change.
- **One file:** images, styles and script are all inside. If scripts are blocked, both images still show.
- **Asks before publishing,** after every image has been checked for private details.

## Usage
Say `/ux-explain-diff`, `/ux-explain-diff 123`, or "add before/after screenshots to this PR". It doesn't install or start your app by a fixed recipe: Claude follows your project's own instructions, or you start both versions yourself. [SKILL.md](../.claude/skills/ux-explain-diff/SKILL.md) lists every manifest key.

Pull request artifacts are a public preview on GitHub. To see the tab, turn on **Pull Request Artifacts** under your profile picture > **Feature preview**.

## Installation
Claude Code skill (`.claude/skills/ux-explain-diff/`), mountable. It needs Node 20 or later, npm and Google Chrome. Publishing also needs `gh` and its [`gh-pr-artifact`](https://github.com/github/gh-pr-artifact) extension.

```bash
mise run install:claude-global ux-explain-diff
```

That symlinks it, the same as:

```bash
ln -s "$PWD/.claude/skills/ux-explain-diff" ~/.claude/skills/ux-explain-diff
```
