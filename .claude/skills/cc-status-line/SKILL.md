---
name: cc-status-line
description: Install, explain or troubleshoot this toolkit's Claude Code status line, which shows the model, context use, rate-limit windows, Remote Control and any backlog worker run, and saves the usage snapshot /agentic-backlog-worker reads. Use when the user says "/cc-status-line", "install the status line", "what does my status line mean", "why is my status line blank", or "the usage meter looks wrong". Not for designing a different status line (that's the built-in /statusline).
---

# /cc-status-line: what this session is using, in one row

`scripts/statusline.sh` is the whole feature. Claude Code runs it with the session's JSON on stdin and shows what it prints. It works alone; nothing else in this toolkit has to be installed.

```
abw LAR-412, 2 PRs · Opus 5.6 · ctx 34% · 5h ━━────┃─── 19% ↻10:00 · 7d ━━━━╋───── 41% ↻Tue · RC on
```

| Segment | Says | Shown when |
| --- | --- | --- |
| `abw …` | How the backlog worker's run is going | There is a run with news |
| `Opus 5.6` | The model | Always |
| `ctx 34%` | Context used; warns from 80% | After the first reply |
| `5h`, `7d` | Rate-limit window used, and when it resets (`↻`) | Before the first reply (as `–`), then only if the account has that window |
| `spend 42% of $50` | A Claude apps gateway's spend limit | The gateway sets one |
| `RC on` | Remote Control for this session | The session's state is known |

On a meter, the tick (`┃`, or `╋` where use has reached it) is how much of the window has passed. Rules beyond the tick mean the window is going faster than it runs out. Color appears only when something may need action, and the words beside it say what. Segments drop out, least important first, to fit the terminal.

## Usage

Claude Code sends usage only after a session's first reply, and only on a claude.ai subscription or behind a gateway with a spend limit. With an API key or Bedrock there is none, so `5h` and `7d` disappear after the first reply. Otherwise each window shows the newest reading any session has saved. A subscription session that sits idle past both resets also hides them, until its next reply.

| Used | The row says | Color |
| --- | --- | --- |
| 90% | `running low` | Yellow |
| 95% | `almost out` | Red |
| 100% | `limit hit` | Red |

Where `/agentic-backlog-worker` has a config or a run on this machine, `5h` and `7d` turn yellow at the worker's own caps instead (75% unless its config says otherwise) and say `at cap` or `over cap`, because that's where the worker stops.

## Requirements

`bash` 3.2 or newer and `jq`. Without `jq` the row is blank.

## Install

Run from the toolkit's checkout:

```bash
mise run install:claude-global -- --with-hooks cc-status-line
```

That links the skill and sets `statusLine` in `~/.claude/settings.json`. A status line of the user's own is kept, and the installer says so. To replace it, ask first, then point `statusLine.command` at `~/.claude/skills/cc-status-line/scripts/statusline.sh`.

## When it looks wrong

1. **Blank:** check that `statusLine.command` in `~/.claude/settings.json` names a file that exists, and that `jq` is on the `PATH`. A setting that still names `agentic-backlog-worker/scripts/statusline.sh` breaks if that skill is uninstalled: point it at this one. Then run it by hand:

   ```bash
   echo '{"model":{"display_name":"test"}}' | bash "${CLAUDE_SKILL_DIR}/scripts/statusline.sh"
   ```

2. **Old numbers:** the row refreshes every 60 seconds, but usage only changes when a session gets a reply.
3. **`/agentic-backlog-worker` won't start:** it needs the snapshot below, which is written only when Claude Code sends a 5h or 7d window. Check that the file exists and that `captured_at` is recent.

## The snapshot other tools read

Each render also merges the session's rate limits into `~/.claude/state/statusline/rate-limits.json` as `{captured_at, rate_limits: {five_hour, seven_day}}`. That path and shape are the contract with `/agentic-backlog-worker`, so change them in both skills or not at all.
