#!/usr/bin/env bash
# Open a new terminal tab (or a split pane) and start Claude Code in it,
# optionally handing it a first prompt.
#
# Usage: spawn-tab.sh [--label L] [--cwd DIR] [--split right|down]
#                     [--name N] [--prompt TEXT] [--focus] [--force] [--dry-run]
#                     [-- <claude args...>]
#
# This file owns the interface: the flags above and the exit codes below.
# Each terminal is a backend in backends/<name>.sh, sourced here, that
# defines backend_spawn and reads the variables parsed below. herdr is the
# only backend so far; adding one means adding a file and a detection line.
#
# Exit codes: 0 started (prompt submitted, if any), 1 a terminal call failed,
# 2 usage error, 3 no supported terminal, 4 prompt not sent because the new
# session isn't ready or its state can't be told (e.g. a folder-trust
# question). A backend that can't see agent state must return 4, never guess.
# 5 a tab with this label is already open, so nothing was opened (--force
# opens another anyway).
#
# Requires: bash 3.2+, plus what the chosen backend needs (herdr: herdr, jq).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
label="" cwd="$PWD" split="" name="" prompt="" focus=0 force=0 dry_run=0
claude_args=()

usage() { sed -n '5,7p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
need() { [[ $# -ge 2 && -n "$2" ]] || { echo "spawn-tab: $1 needs a value" >&2; exit 2; }; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --label)  need "$@"; label="$2"; shift 2 ;;
    --cwd)    need "$@"; cwd="$2"; shift 2 ;;
    --split)  need "$@"; split="$2"; shift 2 ;;
    --name)   need "$@"; name="$2"; shift 2 ;;
    --prompt) need "$@"; prompt="$2"; shift 2 ;;
    --focus)  focus=1; shift ;;
    --force)  force=1; shift ;;
    --dry-run) dry_run=1; shift ;;
    --) shift; claude_args=("$@"); shift $# ;;
    -h|--help) usage ;;
    *) echo "spawn-tab: unknown argument: $1" >&2; usage ;;
  esac
done

if [[ -n "$split" && "$split" != right && "$split" != down ]]; then
  echo "spawn-tab: --split takes right or down" >&2; exit 2
fi
[[ -d "$cwd" ]] || { echo "spawn-tab: no such folder: $cwd" >&2; exit 2; }
cwd="$(cd "$cwd" && pwd)"
# Strip control characters so a label can't smuggle escapes into a tab title.
label="$(printf '%s' "$label" | tr -d '\000-\037\177')"

# Pick the backend. SPAWN_TAB_BACKEND forces one (tests, or a terminal
# nested inside another); otherwise detect the innermost terminal first,
# since herdr often runs inside iTerm and inherits its variables.
backend="${SPAWN_TAB_BACKEND:-}"
if [[ -z "$backend" ]]; then
  if [[ "${HERDR_ENV:-}" == 1 ]]; then backend=herdr; fi
fi
# The name is sourced as code below, so only a bare backend name is accepted:
# a forced "../../x" must not load some other file.
if [[ -n "$backend" && ! "$backend" =~ ^[a-z0-9-]+$ ]]; then backend=""; fi
if [[ -z "$backend" || ! -f "$HERE/backends/$backend.sh" ]]; then
  supported="$(cd "$HERE/backends" && ls -- *.sh | sed 's/\.sh$//' | paste -sd, -)"
  echo "spawn-tab: no supported terminal here (supported: $supported; TERM_PROGRAM=${TERM_PROGRAM:-unset})" >&2
  exit 3
fi

show() { printf 'dry-run:'; printf ' %q' "$@"; printf '\n'; }

# shellcheck source=backends/herdr.sh
. "$HERE/backends/$backend.sh"
backend_spawn
