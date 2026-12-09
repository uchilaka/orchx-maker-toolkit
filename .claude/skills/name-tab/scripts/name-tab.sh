#!/usr/bin/env bash
# Rename the terminal tab this session runs in.
#
# Usage: name-tab.sh [--dry-run] <label...>
#
# Detection order matters: herdr runs inside other terminals (often iTerm),
# so ITERM_* variables can leak into a herdr pane. HERDR_TAB_ID is only set
# inside herdr, so it wins. iTerm is renamed through AppleScript by session
# UUID rather than an OSC escape, because agent shells usually have no tty to
# write the escape to.
#
# Coding-agent harnesses (Ori, Claude Code, ...) spawn tool shells as children
# of their own runtime daemon, so the herdr context variables herdr injects
# into the pane (HERDR_TAB_ID & co.) do not reach the script's shell, and
# process ancestry cannot link the two either — the runtime reparents. The
# herdr fallback below bridges that gap: it lists the herdr panes, keeps the
# ones whose foreground process runs from this shell's working directory, and
# renames the tab only when exactly one pane matches. With a single herdr
# session and a distinct cwd this is unambiguous; if two panes share the cwd
# the script stays quiet and the iTerm branch runs as before, rather than risk
# renaming the wrong tab.
#
# Exit codes: 0 renamed, 1 rename failed, 2 usage error, 3 unsupported context.
set -euo pipefail

dry_run=0
if [[ "${1:-}" == "--dry-run" ]]; then
  dry_run=1
  shift
fi

if [[ $# -eq 0 ]]; then
  echo "usage: name-tab.sh [--dry-run] <label...>" >&2
  exit 2
fi

label="$*"
# Strip control characters so a label can't smuggle escapes or newlines into
# the terminal UI or the AppleScript string below.
label="$(printf '%s' "$label" | tr -d '\000-\037\177')"
if [[ -z "$label" ]]; then
  echo "name-tab: label is empty after removing control characters" >&2
  exit 2
fi

run() {
  if [[ $dry_run -eq 1 ]]; then
    printf 'dry-run:'
    printf ' %q' "$@"
    printf '\n'
  else
    "$@"
  fi
}

if [[ -n "${HERDR_TAB_ID:-}" ]] && command -v herdr >/dev/null 2>&1; then
  if [[ $dry_run -eq 1 ]]; then
    run herdr tab rename "$HERDR_TAB_ID" "$label"
  else
    herdr tab rename "$HERDR_TAB_ID" "$label" >/dev/null
  fi
  echo "herdr tab $HERDR_TAB_ID renamed to \"$label\""
  exit 0
fi

# Fallback for herdr panes where the harness stripped HERDR_TAB_ID from the
# script's shell (agent tool shells are reparented to a daemon). Match panes
# whose foreground process is this session's runtime binary AND runs from this
# shell's cwd; rename only when exactly one tab matches. With a single herdr
# session per repo this is unambiguous; if two panes match the script stays
# quiet and the iTerm branch runs as before, rather than risk the wrong tab.
if command -v herdr >/dev/null 2>&1 && command -v jq >/dev/null 2>&1; then
  cwd="$(pwd -P 2>/dev/null || pwd)"
  # The runtime binary this session runs under. ORI_INVOKED_AS is a display
  # name ("ori code"), not the process name ("ori-code"), so derive the
  # binary from the executable path of this session's runtime instead: the
  # foreground process of the matching pane must be the same binary family.
  # Match on the runtime's install dir segment (e.g. ".ori/code") which is
  # stable across the display-name/process-name mismatch.
  runtime_seg=""
  if [[ -n "${ORI_INVOKED_AS:-}" ]]; then
    # "ori code" -> look for a process whose cmdline contains ".ori/code"
    runtime_seg="$(printf '%s' "${ORI_INVOKED_AS}" | tr '[:upper:]' '[:lower:]' | tr -s ' ' '/' | sed 's:/*$::')"
  fi
  # publish-prep: allow dependencies — `continue` is a bash keyword, not a command
  if [[ -n "$cwd" && -n "$runtime_seg" ]]; then
    panes_json="$(herdr pane list 2>/dev/null || true)"
    matched_tabs=""
    while IFS= read -r pane_id; do
      [[ -n "$pane_id" ]] || continue # publish-prep: allow dependencies — bash keyword, not a command
      info="$(herdr pane process-info --pane "$pane_id" 2>/dev/null || true)"
      fg_cmdline="$(printf '%s' "$info" | jq -r '.result.process_info.foreground_processes[0].cmdline // empty' 2>/dev/null || true)"
      fg_cwd="$(printf '%s' "$info" | jq -r '.result.process_info.foreground_processes[0].cwd // empty' 2>/dev/null || true)"
      if [[ "$fg_cwd" == "$cwd" ]] && printf '%s' "$fg_cmdline" | grep -qF -- "$runtime_seg"; then
        # process-info has no tab_id; map pane_id -> tab_id from the pane list.
        tab_of_pane="$(printf '%s' "$panes_json" | jq -r --arg pid "$pane_id" '.result.panes[]? | select(.pane_id == $pid) | .tab_id' 2>/dev/null || true)"
        [[ -n "$tab_of_pane" ]] && matched_tabs+="$(printf '%s\n' "$tab_of_pane")"
      fi
    done < <(printf '%s' "$panes_json" | jq -r --arg cwd "$cwd" '.result.panes[]? | select(.foreground_cwd == $cwd) | .pane_id' 2>/dev/null)
    matched_tabs="$(printf '%s' "$matched_tabs" | sort -u)"
    tab_count="$(printf '%s' "$matched_tabs" | grep -c . || true)"
    if [[ "$tab_count" == "1" ]]; then
      matched_tab="$matched_tabs"
      if [[ $dry_run -eq 1 ]]; then
        run herdr tab rename "$matched_tab" "$label"
      else
        herdr tab rename "$matched_tab" "$label" >/dev/null
      fi
      echo "herdr tab $matched_tab renamed to \"$label\""
      exit 0
    fi
  fi
fi

if [[ -n "${ITERM_SESSION_ID:-}" ]]; then
  # ITERM_SESSION_ID looks like "w0t1p0:<UUID>"; AppleScript matches the UUID.
  session_uuid="${ITERM_SESSION_ID#*:}"
  # The label goes in through argv, never interpolated into the script, so
  # quotes in it can't break out of the AppleScript string.
# publish-prep: allow dependencies — `tell`, `repeat` and `end` are AppleScript
  # keywords inside the string below, not shell commands
  script='on run argv
  set targetId to item 1 of argv
  set newName to item 2 of argv
  tell application "iTerm2" # publish-prep: allow dependencies — AppleScript keyword, not a shell command
    repeat with w in windows # publish-prep: allow dependencies — AppleScript keyword, not a shell command
      repeat with t in tabs of w # publish-prep: allow dependencies — AppleScript keyword, not a shell command
        repeat with s in sessions of t # publish-prep: allow dependencies — AppleScript keyword, not a shell command
          if unique id of s is targetId then
            set name of s to newName
            return "ok"
          end if # publish-prep: allow dependencies — AppleScript keyword, not a shell command
        end repeat # publish-prep: allow dependencies — AppleScript keyword, not a shell command
      end repeat # publish-prep: allow dependencies — AppleScript keyword, not a shell command
    end repeat # publish-prep: allow dependencies — AppleScript keyword, not a shell command
  end tell # publish-prep: allow dependencies — AppleScript keywords, not shell commands
  return "not-found"
end run'
  if [[ $dry_run -eq 1 ]]; then
    run osascript - "$session_uuid" "$label"
    echo "iTerm session $session_uuid renamed to \"$label\""
    exit 0
  fi
  result="$(osascript - "$session_uuid" "$label" <<<"$script")"
  if [[ "$result" != "ok" ]]; then
    echo "name-tab: iTerm session $session_uuid not found" >&2
    exit 1
  fi
  echo "iTerm session $session_uuid renamed to \"$label\""
  exit 0
fi

echo "name-tab: not running in herdr or iTerm (TERM_PROGRAM=${TERM_PROGRAM:-unset})" >&2
exit 3