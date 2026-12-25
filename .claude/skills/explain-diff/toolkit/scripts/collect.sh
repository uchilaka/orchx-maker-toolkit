#!/usr/bin/env bash
# Gather a change to explain for /explain-diff: metadata, commits, diffstat and
# the diff itself, in one stream the skill reads before writing the page.
#
# Usage: collect.sh [target]
#   <number> | <PR url>   a GitHub PR (needs gh)
#   <a>..<b> | <a>...<b>  a commit range
#   <branch>              that branch against its merge base with the default branch
#   (none)                the current branch against the default branch, plus any
#                         uncommitted changes
#
# Exit codes:
#   0  printed metadata + diff
#   1  bad arguments, or not inside a git repo
#   2  nothing to explain (empty diff)
#   3  a PR was asked for but gh is missing, unauthenticated, or can't see it
#
# Requires: git, and gh for a PR target.
#
# The diff goes to stdout as-is. The skill must never copy a secret value from
# it into the page; check-page.mjs scans the finished page for the common ones.

set -uo pipefail

[ "$#" -le 1 ] || { echo "usage: $(basename "$0") [pr-number|pr-url|range|branch]" >&2; exit 1; }
target="${1:-}"
git rev-parse --git-dir >/dev/null 2>&1 || { echo "explain-diff: not inside a git repository" >&2; exit 1; }

# The default branch: origin/HEAD if set, else main, else master.
default_base() {
  local b
  b="$(git symbolic-ref -q --short refs/remotes/origin/HEAD 2>/dev/null)" && { echo "$b"; return; }
  for b in origin/main main origin/master master; do
    git rev-parse -q --verify "$b^{commit}" >/dev/null && { echo "$b"; return; }
  done
  return 1
}

section() { printf '\n===== %s =====\n' "$1"; }

emit_range() { # $1 base, $2 head
  section COMMITS
  git log --no-merges --format='%h %ad %s%n%b' --date=short "$1..$2"
  section DIFFSTAT
  git diff --stat=120 "$1...$2"
  section DIFF
  git diff "$1...$2"
}

case "$target" in
  ''|[0-9]*|https://*/pull/*)
    pr=
    case "$target" in
      [0-9]*) case "$target" in *[!0-9]*) ;; *) pr="$target" ;; esac ;;
      https://*/pull/*) pr="$target" ;;
    esac
    ;;
esac

if [ -n "${pr:-}" ]; then
  command -v gh >/dev/null 2>&1 || { echo "explain-diff: gh is not installed" >&2; exit 3; }
  meta="$(gh pr view "$pr" --json number,title,url,author,baseRefName,headRefName,headRefOid,state,isDraft,body,additions,deletions,changedFiles 2>/dev/null)" \
    || { echo "explain-diff: gh can't see PR $pr (unauthenticated, or wrong repo)" >&2; exit 3; }
  diff="$(gh pr diff "$pr" 2>/dev/null)" || { echo "explain-diff: gh pr diff $pr failed" >&2; exit 3; }
  [ -n "$diff" ] || { echo "explain-diff: PR $pr has an empty diff" >&2; exit 2; }
  section "PR METADATA (json)"
  printf '%s\n' "$meta"
  section COMMITS
  gh pr view "$pr" --json commits --jq '.commits[] | "\(.oid[0:7]) \(.messageHeadline)\n\(.messageBody)"' 2>/dev/null
  section DIFFSTAT
  printf '%s\n' "$diff" | git apply --stat 2>/dev/null || printf '%s\n' "$diff" | grep '^diff --git'
  section DIFF
  printf '%s\n' "$diff"
  lines="$(printf '%s\n' "$diff" | wc -l | tr -d ' ')"
elif [ -n "$target" ] && case "$target" in *..*) true ;; *) false ;; esac; then
  base="${target%%..*}"; head="${target##*..}"; head="${head#.}"
  git rev-parse -q --verify "$base^{commit}" >/dev/null && git rev-parse -q --verify "${head:-HEAD}^{commit}" >/dev/null \
    || { echo "explain-diff: $target isn't a valid range" >&2; exit 1; }
  [ -n "$(git diff --name-only "$base...${head:-HEAD}")" ] || { echo "explain-diff: $target has an empty diff" >&2; exit 2; }
  section "RANGE"
  echo "base: $base"; echo "head: ${head:-HEAD}"
  emit_range "$base" "${head:-HEAD}"
  lines="$(git diff "$base...${head:-HEAD}" | wc -l | tr -d ' ')"
else
  head="${target:-HEAD}"
  git rev-parse -q --verify "$head^{commit}" >/dev/null || { echo "explain-diff: no branch or commit named $head" >&2; exit 1; }
  base="$(default_base)" || { echo "explain-diff: can't find a default branch to compare with" >&2; exit 1; }
  section "BRANCH"
  echo "branch: $(git rev-parse --abbrev-ref "$head")"; echo "base: $base"
  emit_range "$base" "$head"
  lines="$(git diff "$base...$head" | wc -l | tr -d ' ')"
  if [ -z "$target" ] && [ -n "$(git status --porcelain)" ]; then
    section "UNCOMMITTED (diff against HEAD)"
    git diff HEAD
    untracked="$(git ls-files --others --exclude-standard)"
    [ -z "$untracked" ] || { section "UNTRACKED FILES (not shown above)"; printf '%s\n' "$untracked"; }
    lines=$((lines + $(git diff HEAD | wc -l | tr -d ' ')))
  fi
  [ "$lines" -gt 0 ] || [ -n "$(git status --porcelain)" ] || { echo "explain-diff: nothing differs from $base" >&2; exit 2; }
fi

if [ "${lines:-0}" -gt 3000 ]; then
  echo "explain-diff: the diff is $lines lines; explain it by concern and read it commit by commit" >&2
fi
exit 0
