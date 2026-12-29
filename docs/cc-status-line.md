# Claude Code Status Line Skill

## Overview
The `cc-status-line` skill is a one-row status line for Claude Code: the model, context use, the 5-hour and 7-day rate-limit windows, and whether Remote Control is on. It works alone. If `/agentic-backlog-worker` is installed too, the row also says how its run is going.

## How it works

```mermaid
flowchart LR
  CC[Claude Code session] -- session JSON --> SL[statusline.sh]
  SL -- one row --> CC
  SL -- newest reading --> SNAP[(rate-limits.json)]
  SNAP -- readings from other sessions --> SL
  SNAP -- usage --> ABW[agentic-backlog-worker]
  ABW -. run.json and caps, if present .-> SL
```

Without the worker, a window warns at 90%. With it, the row uses the worker's caps. On an account with no rate-limit windows (an API key, Bedrock) they disappear after the first reply, and a gateway's spend limit shows when there is one.

The worker needs the status line, because Claude Code reports usage nowhere else. The status line doesn't need the worker.

## Usage
Nothing to run once it's installed. `/cc-status-line` explains a segment or works out why the row is blank. [SKILL.md](../.claude/skills/cc-status-line/SKILL.md) covers every segment.

## Installation
Claude Code skill (`.claude/skills/cc-status-line/`), mountable. It needs `jq`. It is not in `marketplace.json`.

```bash
mise run install:claude-global -- --with-hooks cc-status-line
```

That sets `statusLine` in `~/.claude/settings.json` if you have none, and symlinks the skill, the same as:

```bash
ln -s "$PWD/.claude/skills/cc-status-line" ~/.claude/skills/cc-status-line
```

**Moving from the worker's copy:** the script used to live in `agentic-backlog-worker/scripts/statusline.sh`. That path is now a symlink to this skill, so an existing setting keeps working, and the install command above re-points it. If you're also removing the worker, install this skill first: once the old path is gone, the installer can't tell the setting was its own, and leaves it naming a missing file.
