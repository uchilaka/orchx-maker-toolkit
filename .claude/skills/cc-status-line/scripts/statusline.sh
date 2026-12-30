#!/bin/bash
# Status line for Claude Code. Shows the model, context and rate-limit usage, whether
# Remote Control is on for this session, and how the backlog worker is doing if there is
# one. It needs nothing else installed. It also snapshots rate_limits to a state file so
# /agentic-backlog-worker can read usage without an API of its own (Claude Code only
# exposes it here).
IFS= read -rd '' input || true   # all of stdin, without forking cat
state="$HOME/.claude/state/statusline/rate-limits.json"

# Remote Control: the payload doesn't say whether it's on, so read it from the
# session's own file. Claude Code keeps one per live session at
# ~/.claude/sessions/<pid>.json and adds bridgeSessionId once the session has
# registered with Remote Control. That file is not a documented interface (seen
# on 2.1.337), so everything here fails to "no segment": no session id, no file,
# an unreadable file, a file that vanishes mid-read, or a file that turns out to
# be another session's. The id is matched against a strict pattern first because
# it goes into grep's arguments. A manual disconnect clears the field within 2s
# (checked 2026-12-07).
# TODO(LAR-727): check a connection that drops on its own (network loss, heartbeat
# timeout). If Claude Code leaves the field in place, this still reads "on".
#
# One grep over every file (not one per file: this runs on every render), for the
# "sessionId":"<id>" pair, so a file that only mentions the id elsewhere is
# skipped. The pair assumes the compact JSON Claude Code writes today; if it
# starts pretty-printing, nothing matches and the segment disappears rather than
# lies. jq's equality check below stays the authority. -D skip keeps a FIFO from
# blocking the render. The file is read here, with errors suppressed, because
# jq --rawfile fails the whole bar when a file vanishes between the two calls.
rc_json=
if [[ $input =~ \"session_id\"[[:space:]]*:[[:space:]]*\"([A-Za-z0-9-]+)\" ]]; then
  rc_match=$(grep -l -D skip -F -- "\"sessionId\":\"${BASH_REMATCH[1]}\"" "$HOME"/.claude/sessions/*.json 2>/dev/null)
  [ -n "$rc_match" ] && { rc_json=$(<"${rc_match%%$'\n'*}"); } 2>/dev/null
fi

# What the line may say besides the payload: the shared snapshot (an idle session's own
# readings can be days old), the worker's run, and the caps the worker stops at. Each is
# optional, and a missing or corrupt one only costs its segment.
cfg= snap= run=
run_file=${ABW_STATE_DIR:-$HOME/.claude/state/agentic-backlog-worker}/run.json
cfg_file=${ABW_CONFIG:-$HOME/.config/agentic-backlog-worker/config.yml}
# -f, because opening a FIFO would wait forever.
[ -f "$state" ] && { snap=$(<"$state"); } 2>/dev/null
[ -f "$run_file" ] && { run=$(<"$run_file"); } 2>/dev/null
[ -f "$cfg_file" ] && { cfg=$(<"$cfg_file"); } 2>/dev/null
# "Over cap" only means something where the worker has run or been configured. Anywhere else
# nothing stops at 75%, so the warning waits until the window is really running low.
if [ -e "$run_file" ] || [ -e "$cfg_file" ]; then has_worker=true; else has_worker=false; fi
cap_of() {  # $1 key; sets REPLY to its value, or to the worker's default for anything but 1-100
  local re="(^|"$'\n'")[[:space:]]*$1[[:space:]]*:[[:space:]]*0*([0-9]{1,3})(\.[0-9]+)?[[:space:]]*(#[^"$'\n'"]*)?("$'\r'"?"$'\n'"|"$'\r'"?\$)"
  REPLY=75
  [[ $cfg =~ $re ]] || return 0
  local whole=$((10#${BASH_REMATCH[2]})) part=${BASH_REMATCH[3]}
  if [ "$whole" -ge 1 ] && [ "$whole" -lt 100 ]; then REPLY=$whole$part
  elif [ "$whole" -eq 100 ] && [[ $part =~ ^(\.0+)?$ ]]; then REPLY=100; fi
}
cap5=90 cap7=90
if $has_worker; then
  cap_of usage_cap_5h; cap5=$REPLY
  cap_of usage_cap_7d; cap7=$REPLY
fi
# Digits only, like ABW_LOCK_WAIT_S below. Claude Code sets COLUMNS; without it nothing is dropped.
case $COLUMNS in ''|*[!0-9]*) cols=0;; *) cols=$COLUMNS;; esac
case $ABW_NOW in ''|*[!0-9]*) clock=0;; *) clock=$ABW_NOW;; esac

# Rendered and printed first: the visible line must never wait on the snapshot.
#
# Neutral at rest. Yellow and red mean you may need to act, and the words say why. The meter
# is heavy and light rules, not shade blocks: iTerm2 draws U+2591 as a solid band, which made
# 1% look full. Claude Code cuts a row at COLUMNS - 4, so whole segments are dropped to fit,
# least important first, instead of losing the end of the line.
#
# The four inputs go over stdin, split on RS (never valid inside JSON): run.json can outgrow
# the limit on one argument.
printf '%s\036%s\036%s\036%s' "$input" "$rc_json" "$snap" "$run" | jq -Rrs \
  --argjson cap5 "$cap5" --argjson cap7 "$cap7" --argjson cols "$cols" --argjson clock "$clock" \
  --argjson has_worker "$has_worker" '
  def obj: if type == "object" then . else {} end;
  def parse: try fromjson catch null;
  def num: type == "number";
  # A segment is a list of [text, SGR code or null] spans.
  def width: map(.[0] | length) | add // 0;
  def paint: map(select(.[0] != "") | if .[1] then "\u001b[\(.[1])m\(.[0])\u001b[0m" else .[0] end) | join("");
  def warn: "33"; def bad: "31"; def good: "32"; def quiet: "90";

  split("\u001e") as $in
  | ($in[0] | fromjson) as $p
  | ($in[1] | parse) as $s
  | ($p.rate_limits | obj) as $new
  | ($p.context_window | obj | .used_percentage) as $ctx
  # Context is empty before the first reply and again after /compact, so the API time counts too.
  | (($ctx | num) or (($p.cost | obj | .total_api_duration_ms) as $ms | ($ms | num) and $ms > 0)) as $replied
  # Usage comes with a reply, so a reply without any means this session has no such windows (an
  # API key, Bedrock, a gateway), and the shared ones belong to another account.
  | (if $replied and $new.five_hour == null and $new.seven_day == null then {}
     else ($in[2] | parse | obj | .rate_limits | obj) end) as $old
  | ($in[3] | parse | obj) as $run
  | (if $clock > 0 then $clock else now end) as $now

  # No real window resets later than its own length from now. $max is that plus some slack for
  # the clock. Anything later is a bad reading: it would win every comparison below, and jq
  # aborts on dates far enough away.
  | def win($max): if type == "object" and (.used_percentage | num) and (.resets_at | num)
      and .resets_at <= $now + $max then . else null end;
    def win5: win(21600); def win7: win(691200);
    # Same rule as merge() below: the newer window, else the higher reading.
    def newest(a; b): if a == null then b elif b == null then a
      elif [a.resets_at, a.used_percentage] >= [b.resets_at, b.used_percentage] then a else b end;
    newest($new.five_hour | win5; $old.five_hour | win5) as $h5
  | newest($new.seven_day | win7; $old.seven_day | win7) as $d7

  | def tone($u; $at): if $u >= 95 then bad elif $u >= $at then warn else null end;
    def limit($name; $w; $cap; $meter):
      # None before a reply is a dash. None after one is final, so a dash would sit there forever.
      if $w == null then (if $replied then null else [["\($name) –", null]] end)
      elif $w.resets_at <= $now then [["\($name) open", null]]
      else ($w.used_percentage) as $u | ($u | floor) as $pct
        | tone($u; $cap) as $tone
        | (if $u >= 100 then "limit hit" elif $u >= 95 then "\($pct)% almost out"
           elif $u >= $cap and ($has_worker | not) then "\($pct)% running low"
           elif $pct == ($cap | floor) and $u >= $cap then "\($pct)% at cap" elif $u >= $cap then "\($pct)% over cap"
           else "\($pct)%" end) as $says
        # Any use at all fills one cell, and only a full window fills all ten.
        | ([[($u / 10 | ceil), 0] | max, (if $u >= 100 then 10 else 9 end)] | min) as $n
        # The tick is how much of the window has passed: rules beyond it mean you are using it
        # faster than it runs out. That is the one thing the percentage cannot say. Where the
        # used rule reaches the tick, a cross joins them, or 7% used 7% of the way in looks unused.
        | (if $name == "5h" then 18000 else 604800 end) as $long
        | ([[($long - ($w.resets_at - $now)) / $long * 10 | floor, 0] | max, 9] | min) as $tick
        | def rules($a; $b): ([([$n, $b] | min) - $a, 0] | max) as $used
            | [["━" * $used // "", $tone], ["─" * ($b - $a - $used) // "", quiet]];
        [["\($name) ", $tone]]
          + (if $meter then rules(0; $tick) + [[(if $n > $tick then "╋" else "┃" end), null]] + rules($tick + 1; 10) + [[" ", null]] else [] end)
          + [[$says, $tone],
             [" ↻" + ($w.resets_at | strflocaltime(if $name == "5h" or . - $now < 86400 then "%H:%M" else "%a" end)), null]]
      end;

    # Set by a Claude apps gateway, which may send no 5h or 7d window at all. The dollar fields
    # are optional. Per session: it is not in the shared snapshot.
    def spend:
      ($new.spend_limit | win(3456000)) as $l   # monthly at most, so 40 days
      | if $l == null or $l.resets_at <= $now then null
        else $l.used_percentage as $u
          | ($new.spend_limit.limit_usd | if num then " of $\(. * 100 | round / 100)" else "" end) as $of
          | ($l.resets_at - $now) as $left
          | [["spend " + (if $u >= 100 then "limit hit" else "\($u | floor)%\($of)"
                + (if $u >= 95 then " almost out" elif $u >= 90 then " running low" else "" end) end), tone($u; 90)],
             [" ↻" + ($l.resets_at | strflocaltime(if $left < 86400 then "%H:%M" elif $left < 518400 then "%a" else "%b %-d" end)), null]]
        end;

    # The run lives in one session, so every session says how it is going.
    def run_news:
      ($run.tickets | if type == "array" then map(obj) else [] end) as $t
      | def n($st): $t | map(select(.status == $st and .acknowledged != true)) | length;
        def prs: n("pr") | if . == 0 then [] elif . == 1 then ["1 PR"] else ["\(.) PRs"] end;
        # Ticket ids come from outside, and this goes to a terminal.
        def id: .id | if type == "string" and test("\\A[A-Za-z0-9_-]{1,20}\\z") then . else "a ticket" end;
        n("handoff") as $asks | n("capped") as $capped
      | (if $asks == 0 then [] elif $asks == 1 then ["1 needs you"] else ["\($asks) need you"] end) as $you
      | if $run.active == true then
          if ($run.heartbeatAt | num | not) or $now - $run.heartbeatAt > 600
          then {say: ["stopped, resume it"], tone: bad}
          else ($t | map(select(.status == "running"))) as $on
            | (if ($on | length) > 1 then "\($on[0] | id) +\(($on | length) - 1)"
               elif ($on | length) == 1 then ($on[0] | id)
               elif $h5 != null and $h5.used_percentage >= $cap5 and $h5.resets_at > $now
               then "waiting until \($h5.resets_at | strflocaltime("%H:%M"))"
               else "working" end) as $doing
            | {say: ($you + [$doing] + prs), tone: (if $asks > 0 then warn else null end)} end
        else
          # The PRs are the ones this run opened, merged since or not, so they are news for 12
          # hours and then stop being shown. Hand-offs stay until they are answered or closed out.
          (if ($run.stoppedAt | num) and $now - $run.stoppedAt < 43200 then prs else [] end) as $recent_prs
          | if $asks > 0 then {say: ($you + $recent_prs), tone: warn}
            elif $capped > 0 then {say: (["\($capped) to resume"] + $recent_prs), tone: warn}
            elif $recent_prs != [] then {say: (["done"] + $recent_prs), tone: null}
            else null end
        end;

    (try run_news catch null) as $news
  | {
      model: [["\($p.model.display_name)", null]],
      ctx: (if ($ctx | num | not) then null
            elif $ctx >= 80 then [["ctx \($ctx | floor)% nearly full", warn]]
            else [["ctx \($ctx | floor)%", null]] end),
      h5: limit("5h"; $h5; $cap5; false), h5m: limit("5h"; $h5; $cap5; true),
      d7: limit("7d"; $d7; $cap7; false), d7m: limit("7d"; $d7; $cap7; true),
      spend: spend,
      rc: (if ($s | type) != "object" or $p.session_id == null or $s.sessionId != $p.session_id then null
           elif ($s.bridgeSessionId | type) == "string" then [["RC on", good]]
           else [["RC off", null]] end),
      abw: (if $news == null then null else [["abw " + ($news.say | join(", ")), $news.tone]] end)
    } as $seg
  | (if $cols > 0 then ([$cols - 4, 1] | max) else 100000 end) as $room
  # The worker says its first fact alone when the rest would push the 5h reading out.
  | (if $news != null and ($seg.abw | width) + 3 + ($seg.h5 // [] | width) > $room
     then $seg + {abw: [["abw " + $news.say[0], $news.tone]]} else $seg end) as $seg
  # Most important first. A window over its cap, or a nearly full context, moves up.
  | (["abw", "h5", "spend"]
     + (if $d7 != null and $d7.resets_at > $now and $d7.used_percentage >= $cap7 then ["d7"] else [] end)
     + (if ($ctx | num) and $ctx >= 80 then ["ctx"] else [] end)
     + ["model", "ctx", "rc", "d7"]) as $rank
  | reduce $rank[] as $k ({used: -3, keep: [], meters: []};
      if $seg[$k] == null or (.keep | index($k)) != null then .
      elif .used + 3 + ($seg[$k] | width) <= $room then .used += 3 + ($seg[$k] | width) | .keep += [$k]
      else . end)
  # Nothing fits: show one segment anyway, and count it, so no meter is added below.
  | (if .keep == [] then (if $seg.h5 != null then "h5" else "model" end) as $k
     | .keep = [$k] | .used = ($seg[$k] | width) else . end) as $fit
  # The meters take only space nothing else wants, 5h first.
  | (reduce ("h5", "d7") as $k ($fit; ($seg[$k + "m"] // [] | width) as $m | ($seg[$k] // [] | width) as $plain
      | if (.keep | index($k)) != null and .used - $plain + $m <= $room
        then .used += $m - $plain | .meters += [$k] else . end)) as $fit
  | [("abw", "model", "ctx", "h5", "d7", "spend", "rc") as $k | select($fit.keep | index($k) != null)
     | $seg[if ($fit.meters | index($k)) != null then $k + "m" else $k end] | paint]
  | join(" · ")'

# Every open session runs this script, and idle ones report usage cached from
# their last API response -- days old, sometimes. Usage only grows within a
# window, so merge per window instead of last-writer-wins: a later resets_at is
# a new window and replaces; the same window keeps the higher reading; an older
# or absent window never overwrites. A window that could not be real is dropped, stored or
# new, by the same bounds as the line above. Writes the result to $tmp, or fails when no
# window is still open: the worker reads a fresh snapshot of expired ones as "not capped".
merge() {
  jq --argjson prev "$1" '
    def pick(o; n):
      if n == null then o
      elif o == null or n.resets_at > o.resets_at then n
      elif n.resets_at == o.resets_at and n.used_percentage > o.used_percentage then n
      else o end;
    def reading(r):
      [r.five_hour, r.seven_day] | map(if . then [.used_percentage, .resets_at] else null end);
    def win($max): if type == "object" and (.used_percentage | type) == "number"
      and (.resets_at | type) == "number" and .resets_at <= now + $max then . else null end;
    def windows: {five_hour: (.five_hour | win(21600)), seven_day: (.seven_day | win(691200))};
    ($prev.rate_limits // {} | windows) as $o
    | (.rate_limits | windows) as $n
    | {five_hour: pick($o.five_hour; $n.five_hour), seven_day: pick($o.seven_day; $n.seven_day)}
    | with_entries(select(.value != null)) as $merged
    | if any($merged[]; .resets_at > now) then . else error("no open window") end
    # captured_at means "last time a reading changed", not "last tick": idle sessions
    # re-send old readings forever. A stale unchanged reading ages out and fails closed,
    # by design.
    | {captured_at: (if $prev.captured_at == null or reading($merged) != reading($o)
                     then (now|floor) else $prev.captured_at end),
       rate_limits: $merged}' <<<"$input" > "$tmp"
}

snapshot() {
  # Only a payload that carries a 5h or 7d window is snapshotted: the worker reads a fresh
  # snapshot with neither as "not capped". Checked here, inside the detached job, so the
  # render path pays for one jq only.
  jq -e '.rate_limits | .five_hour // .seven_day' >/dev/null 2>&1 <<<"$input" || return 0
  [ -d "${state%/*}" ] || mkdir -p "${state%/*}"
  lock="$state.lock"
  # Read-merge-write is not atomic, so serialize with an mkdir lock (atomic,
  # portable; macOS has no flock). Wait ABW_LOCK_WAIT_S (default ~3s), then
  # give up: skipping is safe because the next tick rewrites the snapshot and
  # the guard fails closed on a stale one. A lock is broken only when its own
  # mtime is over 10s old (a holder SIGKILLed mid-write never runs its trap).
  if ! mkdir "$lock" 2>/dev/null; then
    # Digits only: bash arithmetic expands a[$(cmd)] subscripts, so anything else is ignored.
    case $ABW_LOCK_WAIT_S in ''|*[!0-9]*) wait_s=3;; *) wait_s=$ABW_LOCK_WAIT_S;; esac
    deadline=$(($(date +%s) + wait_s))
    tries=0
    until mkdir "$lock" 2>/dev/null; do
      # GNU first: on GNU stat, -f is "filesystem status" and prints a report to
      # stdout. BSD stat rejects -c on stderr only. Non-numeric means "not stale".
      mtime=$(stat -c %Y "$lock" 2>/dev/null || stat -f %m "$lock" 2>/dev/null)
      case "$mtime" in
        ''|*[!0-9]*) ;;
        *) [ $(($(date +%s) - mtime)) -gt 10 ] && rmdir "$lock" 2>/dev/null && continue ;;
      esac
      # A failed break attempt falls through to the deadline check and sleep, so
      # the wait bound holds (by wall clock, not poll count) even when the stale
      # lock cannot be removed.
      [ "$(date +%s)" -ge "$deadline" ] && return 0
      # Short polls for brief contention, then back off.
      tries=$((tries + 1))
      if [ "$tries" -le 5 ]; then sleep 0.02; else sleep 0.1; fi
    done
  fi
  # Unique without mktemp: only the lock holder writes, and $$ differs per run.
  tmp="$state.$$"
  # Own lock and own temp file only; rmdir never touches a foreign lock's contents.
  trap '[ -e "$tmp" ] && rm -f "$tmp"; rmdir "$lock" 2>/dev/null' EXIT

  prev=
  [ -f "$state" ] && { prev=$(<"$state"); } 2>/dev/null
  # A missing, corrupt or empty snapshot self-heals instead of wedging every
  # later merge: when the merge fails, it is retried once from an empty one.
  { merge "$prev" || merge '{}'; } 2>/dev/null \
    && mv "$tmp" "$state"   # write-then-rename: readers never see half a file
  return 0   # nothing worth saving is not a failure
}

if [ -n "$ABW_STATUSLINE_FOREGROUND" ]; then
  snapshot   # test seam: lets tests observe the write deterministically
else
  # Detached, so the bar never waits on the write. A process-group kill still
  # takes the child down and leaves a lock, which the 10s age check clears.
  ( snapshot ) </dev/null >/dev/null 2>&1 &
fi
