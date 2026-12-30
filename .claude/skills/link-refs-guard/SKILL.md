---
name: link-refs-guard
description: Hooks that block PR numbers (#32) and ticket ids (LAR-9) that aren't markdown links, in gh PR and issue posts, Notion publishes, Linear and Claude Docs writes, and the final chat reply. Use when the user says "/link-refs-guard", "set up the link guard", "configure link-refs-guard", "add a ticket prefix to the link guard", or asks why a post or reply was blocked for unlinked references.
---

# /link-refs-guard: every PR and ticket reference is a link

The rule "link every PR, issue and ticket reference" holds only as long as someone remembers it. This skill makes it structural: three hooks catch a bare `#32` or `LAR-9` before it reaches a reader, and tell the agent which URL to use.

| | Hook | Fires on | When it finds a bare ref |
| --- | --- | --- | --- |
| **A** | PreToolUse, `Bash` | `gh pr\|issue create\|edit\|comment\|review`, `gh api` when it sends fields or a body (not a read), `notion-publish-md.py` | Exit 2: the call doesn't run, and the agent rewrites the body |
| **B** | PreToolUse, MCP | Linear `save_*` writes, Claude Docs `batch`/`create`/`update` | Same, for the markdown fields (`description`, `body`, `content`, ...) |
| **C** | Stop | every final reply | Sends the reply back for a rewrite, up to `stop_max_blocks` times in a row, then lets it through with a warning |

PreToolUse rather than PostToolUse: after the tool runs, the comment is already posted.

## What counts as a bare reference

- **`#<digits>`**, not glued to a word, `/` or `&`: `#32` counts, `C#7`, `owner/repo#12`, `&#123;` and `#fff` don't. The suggested URL comes from the cwd's `origin` remote, as `/pull/N`; the message names the `/issues/N` form too, since a number alone can't say which.
- **`<PREFIX>-<digits>`** for each team in `linear:` and each prefix in `trackers:` only. Nothing is checked until a prefix is configured, because a generic pattern flags `UTF-8` and `SHA-256`. An id glued to `/`, `-` or a word character (a branch `LAR-601/slug`, a file `LAR-601_PR-61.md`) is left alone.
- **Never checked:** text inside a markdown link (inline or reference-style, and a `[label]: url` definition), an HTML anchor, a URL, inline code or a code fence, and fields where a link can't render: PR titles, and every MCP field other than the markdown ones in row B (so `title`, `name`, `issueId`).
- **Known false positive:** an ordinal in prose, as in "go with option #2", reads as a PR number, because no pattern tells it from "see fix #2". Write `option 2`, `no. 2` or `` `#2` `` instead.
- **Not checkable:** "link reachable web docs" has no pattern to match, so that half of the rule stays in `CLAUDE.md`.

## Config

`~/.config/link-refs-guard/config.yml`. A missing file means the defaults:

```yaml
# Linear: each team key is checked and linked to https://linear.app/<workspace>/issue/<id>.
# A team key is a capital letter then capitals or digits (LAR, A11Y); others are ignored.
# `teams:` also takes one bare key (teams: LAR) or `- LAR` lines. Two or more need the
# brackets: `teams: LAR, OPS` is read as one key and ignored, so neither is checked.
# A workspace that isn't a plain slug still checks its teams, with no link to suggest.
linear:
  workspace: <workspace>
  teams: [LAR]
# Any other prefix, with its own URL template. {id} becomes the full id (LWS-9).
# An empty URL is still checked; the message just can't suggest a link.
# An entry here wins over a Linear team of the same name.
trackers:
  LWS:
# Times the Stop hook sends one reply back before letting it through. 0 = warn only.
stop_max_blocks: 2
```

The Stop hook's retry count lives in `~/.claude/state/link-refs-guard/<session>.json` and resets on the next clean reply, or once a reply has been let through.

## Install

From this repo: `mise run install:claude-global -- --with-hooks link-refs-guard`. That links the skill into `~/.claude/skills/` and adds the three hooks to `~/.claude/settings.json`; `mise run uninstall:claude-global link-refs-guard` removes both.

The hooks need `node` and fail open: any error exits 1, which Claude Code shows without blocking the call. The Bash hook only starts node when the command mentions `gh ` or `notion-publish-md`.

## When a block is wrong

A false block is a bug in `lib/scan.mjs`. Add the text to `MUST_NOT_MATCH` in `test/scan.test.mjs`, watch it fail, then fix the pattern. Run the tests from the repo root with `node --test '.claude/skills/link-refs-guard/test/*.test.mjs'`.
