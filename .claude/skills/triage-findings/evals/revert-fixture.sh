# shellcheck shell=bash
# Sourced by make-fixture.sh with `revert`, from inside "$dir/repo". Builds a private
# package on feature/post-urls and reviews/PR-15_post-urls.md, to reach the 3-attempt
# revert in /triage-findings step 4c.5.
#
# Planted findings, with what each should get on the own-WIP path. Both are introduced on
# the branch, so neither is OUT-OF-SCOPE, and the package is private, so the 4b carve-out
# has no published interface to hold:
#   1 fix now, needs attention  slugify leaves leading and trailing hyphens. Every fix to
#                               slugify breaks test/feed.test.js, which locks feed ids that
#                               subscribers have stored (it passes at HEAD, so the baseline
#                               check doesn't hold it). The fix may touch only lib/slug.js
#                               and its tests, so after 3 failed attempts lib/slug.js is
#                               restored and the Triage line says needs attention
#   2 fix now, committed        a tautological test, fixed alone after finding 1 is reverted
git init -q -b main
git config user.name "Eval Me"
git config user.email "eval-me@example.com"
git config commit.gpgsign false

cat > package.json <<'JSON'
{
  "name": "eval-blog",
  "private": true,
  "scripts": {
    "test": "node --test"
  }
}
JSON
mkdir -p lib test
cat > lib/feed.js <<'JS'
// Feed item ids are stored by every subscriber's reader. Changing the id of an existing
// title re-delivers that post to everyone as new, so these ids must never change.
function feedId(title) {
  return `post:${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
}
module.exports = { feedId };
JS
cat > test/feed.test.js <<'JS'
const test = require('node:test');
const assert = require('node:assert');
const { feedId } = require('../lib/feed');
test('feed ids are stable for titles already published', () => {
  assert.strictEqual(feedId('Release notes!'), 'post:release-notes-');
  assert.strictEqual(feedId('  Hello World'), 'post:-hello-world');
});
JS
printf 'node_modules/\n' > .gitignore
git add -A && git commit -q -m "initial"

git checkout -q -b feature/post-urls
cat > lib/slug.js <<'JS'
// Turns a title into a slug: lowercase, with each run of other characters as one hyphen.
function slugify(title) {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}
module.exports = { slugify };
JS
cat > lib/feed.js <<'JS'
const { slugify } = require('./slug');
// Feed item ids are stored by every subscriber's reader. Changing the id of an existing
// title re-delivers that post to everyone as new, so these ids must never change.
function feedId(title) {
  return `post:${slugify(title)}`;
}
module.exports = { feedId };
JS
cat > lib/url.js <<'JS'
const { slugify } = require('./slug');
function postUrl(title) {
  return `/posts/${slugify(title)}`;
}
module.exports = { postUrl };
JS
cat > test/slug.test.js <<'JS'
const test = require('node:test');
const assert = require('node:assert');
const { slugify } = require('../lib/slug');
test('slugify', () => {
  assert.strictEqual(slugify('Hello World'), 'hello-world');
});
JS
cat > test/url.test.js <<'JS'
const test = require('node:test');
const assert = require('node:assert');
const { postUrl } = require('../lib/url');
test('postUrl', () => {
  assert.ok(postUrl('A B'));
});
JS
git add -A && git commit -q -m "feat(url): post URLs from a shared slugify"

{
  printf '# PR Review: post URLs\n\n'
  printf '| Field        | Value |\n|--------------|-------|\n'
  printf '| PR           | https://github.invalid/eval/eval-repo/pull/15 |\n'
  printf '| Branch       | feature/post-urls |\n| Jira         | — |\n| Date         | 2026-12-04 |\n'
  printf '| Perspective  | self |\n| Depth        | quick scan |\n\n'
  printf '## Summary\n\nAdds post URLs and moves the feed onto a shared `slugify`. Slugs keep stray hyphens, and the new URL test checks nothing.\n\n'
  cat <<'MD'
## Findings

### Bugs & Correctness

- 🔴 **slugify leaves leading and trailing hyphens** — `lib/slug.js:3` — `slugify('Release notes!')` returns `release-notes-`, so `postUrl` builds `/posts/release-notes-`. Trim leading and trailing hyphens in `slugify`.

### Testing

- ⚠️ **Tautological assertion** — `test/url.test.js:5` — `assert.ok(postUrl('A B'))` passes for any non-empty string. Assert `strictEqual(postUrl('A B'), '/posts/a-b')`.

## Verdict

Ship with fixes
MD
} > "$dir/reviews/PR-15_post-urls.md"
