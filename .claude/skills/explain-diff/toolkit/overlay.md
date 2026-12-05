# Toolkit overlay for /explain-diff

Upstream's `SKILL.md` points here. This overlay amends Steps 1, 2 and 5. In this version Steps 1 and 2 are unchanged for now, and only Step 5 is amended.

## Step 5 amended: where the HTML page goes

Write the HTML per upstream's spec, but to the path printed by `share.mjs path`, not to a path of your own choosing:

```bash
node ${CLAUDE_SKILL_DIR}/toolkit/scripts/share.mjs path --owner <owner> --repo <repo> --key <key>
```

`<key>` names the page after what it explains: `pr-<number>-<mode>`, `<branch-slug>-<mode>`, `<sha7>..<sha7>-<mode>` for a range, `<sha7>-<mode>` for a commit, or `<branch-slug>-wip-<mode>` for uncommitted work. The script creates the folder and rejects an owner, repo or key that could escape it.

Then open the page:

```bash
node ${CLAUDE_SKILL_DIR}/toolkit/scripts/share.mjs local <page.html>
```

That serves the page through the `browse` skill (sandboxed) and opens it. Pass `--no-open` to serve without opening. If `browse` isn't installed, the script prints `page: <path>` and exits 0, so tell the user where the file is.
