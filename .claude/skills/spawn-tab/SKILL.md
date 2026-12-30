---
name: spawn-tab
description: Open a new terminal tab (or a split pane) running Claude Code, optionally handing it a first prompt or slash command. Use when the user says "/spawn-tab", "spawn a tab", "open a new claude tab", "start claude in a new tab", "launch a new herdr session with claude", "run this in a fresh session", or wants work handed to a parallel Claude session they can watch. Supports herdr today; elsewhere it says so and opens nothing. To rename the current tab, use /name-tab instead.
---

# /spawn-tab: start Claude Code in a new tab

```bash
"${CLAUDE_SKILL_DIR}/scripts/spawn-tab.sh" [--label L] [--cwd DIR] [--split right|down] \
  [--name N] [--prompt TEXT] [--focus] [--force] [--dry-run] [-- <claude args...>]
```

- **Label:** what the user named it, else a 2–4 word title-case label from the job you're handing over (the ticket ID first if there is one). The session's name is derived from it.
- **Folder:** the current folder, unless the user names one or the job belongs to a worktree (`--cwd ../<repo>-worktrees/<slug>`).
- **Prompt:** pass the user's words or slash command verbatim (`--prompt "/explain-diff expert --html 48"`). If you write the hand-off yourself, make it self-contained: the new session has none of this conversation.
- **Split:** only when the user asks for a pane beside this one. A new tab is the default.
- **Claude flags** go after `--` (`-- --model sonnet`, `-- --permission-mode plan`).
- Focus stays where it is unless the user asks to switch (`--focus`).
- **Same label already open:** it opens nothing and exits 5, since that's usually the same job asked for twice. Pass `--force` only when the user wants a second session anyway.

| Exit | Meaning | What to tell the user |
| ---- | ------- | --------------------- |
| 0 | Started; the prompt, if any, was submitted | One line: label, session name, folder |
| 1 | A terminal call failed, or the prompt may not have landed | The stderr line |
| 2 | Usage error | Fix the arguments and retry |
| 3 | No supported terminal here | Say so, naming the terminals it supports; nothing was opened |
| 4 | Prompt not sent: the new session isn't ready, or its state can't be told (folder trust, a login) | Ask them to answer it in the new tab. Never answer it yourself: trusting a folder is their call |
| 5 | A tab with this label is already open; nothing opened | Name that tab and offer to switch to it; don't retry with `--force` unless they ask for a second session |

After starting it, don't poll the new session. If the user wants its result under herdr, read it with `herdr agent read <name> --source recent-unwrapped --lines 80`.

## Terminals

`scripts/spawn-tab.sh` owns the flags and exit codes above. Each terminal is a backend in `scripts/backends/<name>.sh`, chosen by detection (`SPAWN_TAB_BACKEND` forces one).

| Backend | Detected by | Notes |
| ------- | ----------- | ----- |
| herdr | `HERDR_ENV=1` | Starts Claude with `herdr agent start`, which waits until it's ready, so a startup question is caught (exit 4) instead of swallowing the prompt. While the new tab's shell profile is still loading, herdr answers `agent_pane_busy`; that's retried for up to `SPAWN_TAB_BUSY_WAIT` seconds (default 10) |

A new backend defines `backend_spawn`, reads the variables the dispatcher parsed, and keeps the exit codes. One that can't tell whether Claude is ready must return 4 rather than type the prompt blind.

## Requirements

- bash 3.2 or later
- herdr backend: `herdr` and `jq`, and `HERDR_WORKSPACE_ID`, which herdr sets in every pane it manages (the workspace the new tab opens in)
- To run the tests: `node`

## Tests

```bash
node --test '.claude/skills/spawn-tab/test/*.test.mjs'
```

They run the script under `/bin/bash` against a stub `herdr`, so no tab opens. `mise run test:claude` runs them too.
