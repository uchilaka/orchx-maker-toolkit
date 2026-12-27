#!/usr/bin/env bash
# Verify the chrome-devtools MCP is registered with the hardened flag set this
# skill depends on. Prints one PASS/FAIL line per check; exits non-zero on any
# FAIL. Read-only: never edits config.
set -uo pipefail

PROFILE_DIR="${BTA_PROFILE_DIR:-$HOME/.cache/chrome-devtools-mcp/test-profile}"
CAPTURE_ROOT="${BTA_CAPTURE_ROOT:-$HOME/browser-tests}"
fail=0

check() { # check <label> <command...>
  local label="$1"; shift
  if "$@" >/dev/null 2>&1; then echo "PASS  $label"; else echo "FAIL  $label"; fail=1; fi
}

# TODO(LAR-395): these are substring checks on joined args, bypassable via -u/-w,
# kebab-case flags or --config=; a missing jq also reads as "not registered".
args="$(jq -r '.mcpServers["chrome-devtools"].args // [] | join(" ")' "$HOME/.claude.json" 2>/dev/null)"

check "chrome-devtools registered at user scope"  test -n "$args"
check "package version pinned (no @latest)"        bash -c '[[ "$0" =~ chrome-devtools-mcp@[0-9] ]]' "$args"
check "dedicated test profile (--userDataDir)"     bash -c '[[ "$0" == *"--userDataDir=$1"* ]]' "$args" "$PROFILE_DIR"
check "not attached to personal Chrome"            bash -c '[[ "$0" != *--autoConnect* && "$0" != *--browserUrl* && "$0" != *--wsEndpoint* ]]' "$args"
check "auth headers redacted"                      bash -c '[[ "$0" == *--redactNetworkHeaders* ]]' "$args"
check "CrUX URL sharing off"                       bash -c '[[ "$0" == *--no-performance-crux* ]]' "$args"
check "usage statistics off"                       bash -c '[[ "$0" == *--no-usage-statistics* ]]' "$args"
check "workspace is capture root"                  bash -c '[[ "$0" == *"--workspace=$1"* ]]' "$args" "$CAPTURE_ROOT"
check "capture root exists"                        test -d "$CAPTURE_ROOT"
check "profile dir exists"                         test -d "$PROFILE_DIR"

# The test browser must not be built from the default browser's app. macOS sends
# `open <url>` to the default browser's bundle ID, and to its oldest instance when
# several are running, so a test Chrome left open catches every link clicked in
# the terminal. Chrome for Testing has its own bundle ID, so it never does.
# Unlike the one-liners above, this reads the flag from the args array rather
# than the space-joined $args: the app path itself contains spaces.
# BTA_DEFAULT_BROWSER_ID overrides the lookup, for tests.
default_browser_id() {
  if [[ -n "${BTA_DEFAULT_BROWSER_ID:-}" ]]; then echo "$BTA_DEFAULT_BROWSER_ID"; return; fi
  plutil -convert json -o - "$HOME/Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist" 2>/dev/null \
    | jq -r '[.LSHandlers[]? | select(.LSHandlerURLScheme == "https") | .LSHandlerRoleAll][0] // empty'
}
# TODO(LAR-747): require com.google.chrome.for.testing instead of "not the current
# default", and accept the other --executablePath spellings.
separate_app() {
  local exe app id default
  exe="$(jq -r '.mcpServers["chrome-devtools"].args // [] | map(select(startswith("--executablePath="))) | .[0] // empty | sub("^--executablePath="; "")' "$HOME/.claude.json" 2>/dev/null)"
  [[ -n "$exe" && -x "$exe" ]] || return 1
  app="${exe%%.app/*}.app"
  id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist" 2>/dev/null)" || return 1
  default="$(default_browser_id)"
  # Bundle IDs compare case-insensitively: Launch Services stores them lowercased.
  [[ -n "$id" && "$(tr '[:upper:]' '[:lower:]' <<<"$id")" != "$(tr '[:upper:]' '[:lower:]' <<<"${default:-com.google.chrome}")" ]]
}
check "test browser is a separate app (--executablePath)" separate_app

check "session-end cleanup hook registered"        bash -c 'jq -e --arg c "$0" '"'"'[.hooks.SessionEnd[]?.hooks[]?.command] | any(endswith($c))'"'"' "$HOME/.claude/settings.json"' "browser-test-assist/scripts/chrome-test-profile-cleanup.py"

# A profile can only be open in one Chrome process. If a manual login session
# or a previous run's test browser is still holding it, the MCP launch fails on
# the profile lock, and macOS keeps sending terminal links to that browser.
if pgrep -f -- "--user-data-dir=$PROFILE_DIR" >/dev/null 2>&1; then
  echo "WARN  test profile is open in a running Chrome; quit it or run scripts/close-test-browser.sh"
fi

exit "$fail"
