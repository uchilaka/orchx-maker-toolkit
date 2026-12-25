---
name: name-tab
description: Rename the terminal tab this session runs in — the herdr tab when inside herdr, otherwise the iTerm2 session. Use when the user says "/name-tab", "name this tab", "rename this tab", "name this herdr tab", "title this session", or asks to label the current terminal tab. With no name given, propose one from the session's work.
# Mechanical and typed by hand, so it runs at low effort. The setting lasts for
# the rest of the turn that invokes it (added 2026-12-07).
effort: low
---

# /name-tab: label the current terminal tab

Run the script with the label as its arguments:

```bash
"${CLAUDE_SKILL_DIR}/scripts/name-tab.sh" "<label>"
```

- **Label given** (`/name-tab Group Lead Skill`): use it verbatim.
- **No label:** pick a 2–4 word title-case label from the session's main task (the ticket
  ID first if there is one, e.g. `LAR-563 Hand-off Requeue`), rename, and say which label
  you used so the user can change it.

The script picks the target itself: herdr when `HERDR_TAB_ID` is set (even if herdr runs
inside iTerm), otherwise the herdr tab whose pane runs this session's runtime from this
working directory (for coding-agent harnesses that reparent tool shells and strip the
herdr context variables), otherwise iTerm2 by `ITERM_SESSION_ID` via AppleScript. Pass
`--dry-run` first to see the command without renaming. The herdr fallback renames only on
a unique pane match; with several candidate panes it stays quiet and falls through to the
iTerm branch rather than risk the wrong tab.

| Exit | Meaning | What to tell the user |
| ---- | ------- | --------------------- |
| 0 | Renamed | One line: the new label |
| 1 | Rename failed (iTerm session not found, herdr error) | The stderr line |
| 2 | Usage error (empty label) | Ask for a label |
| 3 | Neither herdr nor iTerm | Say so; nothing to rename |

The first iTerm rename may trigger a macOS Automation prompt ("Terminal wants to control
iTerm2"); the user has to allow it once.

## Requirements

- bash 3.2 or later
- herdr target: `herdr` and `jq`; `HERDR_TAB_ID` when running inside a herdr pane it
  manages, otherwise `ORI_INVOKED_AS` (the harness's display name, e.g. `ori code`) plus
  a pane whose foreground runtime runs from the current directory
- iTerm target: `ITERM_SESSION_ID` (the session UUID AppleScript matches) and `osascript`
