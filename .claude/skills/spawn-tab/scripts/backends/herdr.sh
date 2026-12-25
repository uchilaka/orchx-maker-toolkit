# herdr backend for spawn-tab.sh. Sourced, not run: it reads label, cwd,
# split, name, prompt, focus, force, dry_run and claude_args from the caller and
# defines backend_spawn, which exits with the codes spawn-tab.sh documents.
#
# Requires: herdr, jq

backend_spawn() {
  if ! command -v herdr >/dev/null 2>&1; then
    echo "spawn-tab: herdr isn't on PATH" >&2; exit 3
  fi
  command -v jq >/dev/null 2>&1 || { echo "spawn-tab: the herdr backend needs jq" >&2; exit 1; }

  # herdr agent names must match [a-z][a-z0-9_-]{0,31} and be unique among
  # live agents. Derive one from the label (or the folder), then suffix -2,
  # -3... past any live name.
  if [[ -z "$name" ]]; then
    name="$(printf '%s' "${label:-$(basename "$cwd")}" | tr '[:upper:]' '[:lower:]' \
      | sed -E 's/[^a-z0-9_-]+/-/g; s/^[^a-z]+//; s/-+$//' | cut -c1-28)"
    [[ -n "$name" ]] || name="claude"
  fi
  if ! [[ "$name" =~ ^[a-z][a-z0-9_-]{0,31}$ ]]; then
    echo "spawn-tab: --name must match [a-z][a-z0-9_-]{0,31} under herdr" >&2; exit 2
  fi
  local taken base n=2
  taken="$(herdr_json agent list | jq -r '.result.agents[].name // empty')" || exit 1
  base="$name"
  while grep -qxF "$name" <<<"$taken"; do name="$base-$n"; n=$((n + 1)); done

  # Asking twice for the same job (re-running a step, say) would start a
  # second session doing the same work. A tab already carrying this label,
  # in any workspace, stops it; --force opens another. Matched without regard
  # to case, and whatever that tab is running.
  if [[ -n "$label" && $force -eq 0 ]]; then
    local dupe
    dupe="$(herdr_json tab list | jq -r --arg l "$label" \
      '[.result.tabs[] | select((.label // "" | ascii_downcase) == ($l | ascii_downcase))][0] // empty
       | "\(.tab_id) \(.agent_status // "no agent")"')" || exit 1
    if [[ -n "$dupe" ]]; then
      echo "spawn-tab: a tab labelled \"$label\" is already open (${dupe%% *}, ${dupe#* }); nothing opened. Switch to it with: herdr tab focus ${dupe%% *}, or pass --force to open another" >&2
      exit 5
    fi
  fi

  local focus_flag=--no-focus create pane_path
  [[ $focus -eq 1 ]] && focus_flag=--focus
  # A new tab by default; --split makes a sibling pane in this tab instead.
  if [[ -n "$split" ]]; then
    create=(herdr pane split --current --direction "$split" --cwd "$cwd" "$focus_flag")
    pane_path='.result.pane.pane_id'
  else
    create=(herdr tab create --workspace "${HERDR_WORKSPACE_ID:?not in a herdr workspace}" --cwd "$cwd" "$focus_flag")
    [[ -n "$label" ]] && create+=(--label "$label")
    pane_path='.result.root_pane.pane_id'
  fi

  if [[ $dry_run -eq 1 ]]; then
    show "${create[@]}"
    herdr_start_cmd PANE; show "${start[@]}"
    if [[ -n "$prompt" ]]; then show herdr agent prompt "$name" "$prompt"; fi
    exit 0
  fi

  local out pane start_out
  out="$("${create[@]}")" || { echo "spawn-tab: herdr could not create the pane" >&2; exit 1; }
  pane="$(jq -r "$pane_path // empty" <<<"$out")"
  [[ -n "$pane" ]] || { echo "spawn-tab: no pane id in: $out" >&2; exit 1; }
  if [[ -n "$split" && -n "$label" ]]; then herdr pane rename "$pane" "$label" >/dev/null 2>&1 || true; fi

  # agent start needs the new shell at its prompt, and refuses with
  # agent_pane_busy while a slow shell profile is still loading, so retry
  # that for up to SPAWN_TAB_BUSY_WAIT seconds. Once started it waits for
  # Claude to be ready. A startup question (folder trust, a login) leaves it
  # blocked: never answer it from here, since trusting a folder is the
  # user's call.
  herdr_start_cmd "$pane"
  local tries=$(( ${SPAWN_TAB_BUSY_WAIT:-10} * 2 )) started=0 waiting=1
  while [[ $waiting -eq 1 ]]; do
    if start_out="$("${start[@]}" 2>&1)"; then
      started=1; waiting=0
    elif grep -q '"agent_pane_busy"' <<<"$start_out" && [[ $tries -gt 0 ]]; then
      tries=$((tries - 1)); sleep 0.5
    else
      waiting=0
    fi
  done
  if [[ $started -eq 0 ]]; then
    if grep -q '"agent_not_ready"' <<<"$start_out"; then
      echo "spawn-tab: claude in pane $pane is waiting on a startup question (e.g. folder trust); answer it in the tab${prompt:+, then send the prompt with: herdr agent prompt $name '<prompt>'}" >&2
      exit 4
    fi
    echo "spawn-tab: claude did not start in pane $pane: $start_out" >&2
    exit 1
  fi

  # The prompt goes in through herdr's paste path rather than as a
  # `claude "<prompt>"` argument: macOS rejects a command line longer than the
  # terminal's canonical input limit. --wait only confirms it was taken up.
  if [[ -n "$prompt" ]]; then
    if ! herdr agent prompt "$name" "$prompt" --wait --until working --until blocked --timeout 15000 >/dev/null; then
      echo "spawn-tab: started $name in $pane, but the prompt may not have landed; check: herdr agent read $name --lines 40" >&2
      exit 1
    fi
  fi
  echo "started claude as \"$name\" in herdr pane $pane (${split:+split $split, }cwd $cwd)"
}

# Runs a read-only herdr query and prints its JSON. A failure (socket gone,
# server stopped) is reported here, since under set -e and pipefail a bare
# `herdr ... | jq` would exit with herdr's code and say nothing.
herdr_json() {
  local out
  if ! out="$(herdr "$@" 2>&1)"; then
    echo "spawn-tab: herdr $1 $2 failed: $out" >&2
    return 1
  fi
  printf '%s\n' "$out"
}

# Fills the array `start`. Written for macOS's stock bash 3.2: no mapfile, and
# the guard avoids its "unbound variable" error on an empty array under set -u.
herdr_start_cmd() {
  start=(herdr agent start "$name" --kind claude --pane "$1")
  if [[ ${#claude_args[@]} -gt 0 ]]; then start+=(-- "${claude_args[@]}"); fi
}
