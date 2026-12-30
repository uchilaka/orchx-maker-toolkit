---
name: playbook
description: Capture how something was done as a playbook someone can follow later. Looks for an existing playbook on the topic first, and otherwise drafts one in the project or a personal folder, offers a rendered preview, asks for what it can't confirm, and optionally publishes it to a configured destination (GitHub gist, Notion, a blog folder, or by hand to an editor such as Substack's). Use when the user says "/playbook", "write a playbook", "write up how we did this", "remember how to do this", "is there a playbook for this", "turn this into a runbook", or "publish the playbook". Not for saving a one-line fact or preference (that's memory), and not for project plans or PR descriptions.
---

# /playbook — write down how it's done

```mermaid
flowchart LR
  find{"Already<br/>covered?"} -->|yes| use["Use or update it"]
  find -->|no| draft["Draft"]
  use --> look["Offer a preview"]
  draft --> look
  look --> ask["Ask, one question<br/>at a time"]
  ask -->|"still open"| look
  ask -->|settled| pub["Publish, if wanted"]
```

The commands below are `node "${CLAUDE_SKILL_DIR}/scripts/playbook.mjs" <command>`, written here as `playbook`. Run them from the folder the work is about, since that decides which project they mean.

The same file also has `setup` (add a destination) and `record` (bind a saved artifact). Prefer `setup` over hand-editing the config — see "Adding a destination".

## Requirements

- `node` 20 or later.
- `gh`, signed in, for gists (optional).
- An agent with the artifact tool, for an `artifact` destination: a plain `node` run only prepares its page (optional).
- `python3` and the `check-mermaid-artifact` skill, for diagrams in Notion (optional).
- `zsh`, only when a token is set in its login shell (optional).

## 1. Look for one first

Name the topic in a few words, from the user's request or, failing that, from what the session just did. If two topics are equally likely, ask which.

1. **This session.** Check whether a playbook on the topic was already read, written or linked here.
2. **On disk.** Run `playbook find <words>`. It searches the project, the personal folder, installed skills and any folder in the config. Read the best match before judging it: a high score only means shared words.
3. **Published.** If a Notion or similar search tool is connected, search there too. Skip this when nothing is connected.

- **It covers the topic:** say so and link it. If the user wanted the steps, give them from it. If the session showed that a step is wrong or missing, offer to update that playbook rather than write a second one.
- **Nothing covers it:** go on to the draft without asking permission.

## 2. Pick where it goes

`playbook where "<title>"` prints the file for a draft. Use the project unless the steps would be just as useful in another one, in which case add `--scope user`. Say which you chose and why in one clause. If the file exists, it's an existing playbook: read it and go back to step 1.

## 3. Draft it

Write the whole first draft before asking anything, from what the session actually showed:

- **Never fill a gap with a guess.** Write `[CONFIRM: <question>]` where the answer goes. Publishing stops while any is left.
- **Use commands that ran and worked**, as they ran, with values swapped for words in capitals. Mark one that hasn't run as `[CONFIRM: not run yet]`.
- **Leave out private details:** names of people and clients, email addresses, home folders, hostnames, IP addresses, ticket numbers and secrets. Name roles, not people.
- **Follow the user's own writing rules** where their instruction files have any.

Use the sections that earn their place, in this order:

| Section | Holds |
| --- | --- |
| `# Title: what it gets you` | One paragraph: when to use this, and where to start |
| How it works | A mermaid diagram of the real flow, then only what the diagram can't say |
| Roles | Who does what, when more than one person or tool acts |
| Before you run anything | The folder, access and secrets every command assumes |
| First-time setup | In `<details><summary>First-time setup</summary>`, short, pointing to the project's own setup doc |
| One section per task | Numbered steps, then the command, then how to tell it worked |
| When something breaks | The error as shown, its cause, and the fix. Only ones that happened or were tested |

Every shell sample opens with a comment saying where it runs, because people copy the sample and skip the text around it:

```bash
# where: project root | who: operator | secrets: none | does: read-only
```

Write one long line per paragraph, not hard-wrapped.

## 4. Offer a preview

Give the file's path and what's still open, then offer to show it rendered. If the `browse` skill is available, use it on the file; its live reload shows each later edit. Otherwise offer to open the file.

## 5. Settle it with the user

Ask **one question at a time**, starting with the `[CONFIRM]` whose answer would change the most. Label the choices when there are any, and say which you'd pick. After each answer, update the draft, then ask the next. Push back when an answer contradicts something the session showed.

Test what you can yourself instead of asking, as long as it's read-only. Stop when nothing is left to confirm and the user has no more changes. If they want to stop sooner, leave the open questions in the file and say how many remain.

## 6. Publish, if they want to

Publishing is optional, and it's outward-facing: **never pass `--commit` without a yes to this destination, for this version.**

1. Run `playbook check <file>` and fix what it lists. It catches patterns, not judgment, so reread the draft for names, clients and anything else that shouldn't leave.
2. Run `playbook destinations`. Offer the ones marked ready, as a labelled list with who could see it, plus "keep it local". If only a local copy is possible, say what would need configuring and stop.
3. Run `playbook publish <file> --to <name>` for the preview. Tell the user where it goes, who can see it, and whether it creates or replaces something — for Notion, name the page it lands under first (see **Where a Notion page lands**). Then ask.
4. After the yes, run it again with `--commit` and give them the link. Ask them to look at it once, diagrams especially.

An **artifact** destination ends `--commit` at a prepared page: the script renders the self-contained HTML and prints the exact save call, because only an agent with the artifact tool can reach the store. Make that save, then run the printed `playbook record` line with the returned id and URL — the record is what makes the next publish version the same page. Never claim the artifact is published between save and record.

**Exit 3** means the published copy was edited since the last publish. Read those edits, offer to bring them into the draft, and use `--overwrite` only if the user says to drop them.

**If a token is only set in the login shell**, run the command through `zsh -lic`, passing the file as an argument rather than quoting it into the script — `zsh -lic 'playbook publish "$1" --to blog' _ "$file"` (`_` becomes `$0`, `"$1"` the path). A path containing a `'` can't be interpolated inside `'…'` without breaking the quoting, so never build the string around it. Never print a token or ask for one in chat. If the user has their own publishing command or a rule about who may publish, that wins over this script. <!-- TODO(LAR-854): this login-shell fallback is quoting prose an agent must follow; moving it into the CLI (re-exec when the token env is unset) or deferring to the openv skill deletes this paragraph and its guard-test together. -->

After publishing, if the project keeps a short pointer to its published playbooks, add or update it.

### Where a Notion page lands

A new page is created under the config's `parent`, and the preview never shows which page that is. When the workspace mirrors its Notion teamspaces (development and production holding the same tree), every section title ("Playbooks", any project page) exists once per teamspace: a title alone never identifies a page, and one integration token per teamspace means it only ever sees one half. Publish to the teamspace the destination is configured for; **promotion to the production half is the owner moving the page by hand** — a config deliberately holding one token is the isolation working, not a gap. Seen 2026-12-29: an agent mistook the configured Lab parent for a name-collision "decoy" and repointed it at the production mirror; the resulting 404 is the isolation, not a bug to share-fix. So:

- **Match an existing hierarchy — inside the destination's own teamspace.** Derive the intended spot from the draft's path: a playbook under `<project>/playbooks/` belongs under that project's page; one under `global/playbooks/` belongs directly under the Playbooks page. Search for that page and prefer it over a bare configured `parent`. The destination decides which half of the workspace to search, never the title alone.
- **Confirm the parent even when a match is found.** Read the parent page itself and state the config ID plus the title that read returned in the preview for approval — the same title can exist twice inside one teamspace, so the ID plus its own title is the identity, never the title alone. Do not walk ancestors above the parent: isolation means the parent's own parent is usually unreadable (verified 2026-12-30), so a 404 there is the boundary, not a bug to share-fix.
- **A parent the token can't read is a teamspace signal, not a sharing bug.** In a mirrored workspace the other half's page answers `object_not_found` to this integration — that isolation is deliberate. It means the wrong destination was chosen or the page was promoted away: stop and ask. Never "fix" it by sharing the other teamspace's subtree with this token.
- **A new hierarchy always stops for approval.** When nothing matches and publishing would create an intermediate page or place the playbook somewhere new, ask explicitly about that structure and wait. Never let `--commit` create hierarchy as a side effect.
- **Keep the tree shallow.** Depth is genuinely free to Notion — no per-level cost, and a page keeps its ID and URL when moved — so the reason to minimize nesting isn't cost, it's findability: every level is taxonomy a reader must know, and containers rarely get pruned later. Default to the nearest existing parent; add at most one intermediate level; don't mirror the local folder tree.
- **Republishes are exempt, until the page is promoted.** A page still in the destination's teamspace has a settled home: a republish updates it in place and you only restate its URL. Once the owner moves it to the production mirror (the promotion), this integration can no longer read it and the next publish fails at the read-back — the correct outcome, since the production copy is the owner's. Remove that page's `published.json` record and stop. <!-- TODO(LAR-860): every rule above is agent-side prose; the CLI can't take a --parent flag, print the resolved landing page in the preview, or name the teamspace mismatch when the parent is outside the token's reach. Move them into playbook.mjs so a non-agent run gets them too. -->

## Destinations

`~/.config/playbook/config.yml`. Every key is optional. With no file, drafts go in the project's `docs/playbooks` or `~/playbooks`, and a secret gist is offered when `gh` is signed in.

```yaml
project_drafts: '{repo}/docs/playbooks'   # {project} is the main repo's folder name
user_drafts: ~/playbooks
search: [~/notes/runbooks]                # more folders to look in
shell_sample_label: true                  # false drops the "# where:" rule
private:                                  # more patterns that stop a publish; use single quotes
  ticket ID: '\bPROJ-\d+'
destinations:
  gist:
    type: gist
    public: false
  notion:
    type: notion
    parent: 00000000-0000-0000-0000-000000000000   # the page new playbooks go under
    token_env: NOTION_TOKEN                        # the variable's name, never the token
  blog:
    type: folder                                   # writes a file; never commits or deploys
    path: ~/code/blog/content/posts
    front_matter:
      draft: true
  substack:
    type: manual                                   # no API here: preview, copy, paste
    url: https://example.substack.com/publish/post
  press:
    type: artifact                                 # the agent's artifact tool saves it
    kind: doc                                      # doc | slides | sheet | page
```

| Type | Needs | Diagrams |
| --- | --- | --- |
| `gist` | `gh`, signed in with the `gist` scope | Left as mermaid |
| `notion` | A connection that can read, insert and update content, added to the parent page | Exported to images by `check-mermaid-artifact`, source kept in a toggle |
| `folder` | A folder | Left as mermaid |
| `manual` | A person | Added as images by hand |
| `artifact` | The agent's artifact tool (a plain `node` run only prepares the page) | Rendered in the page from a CDN the artifact store inlines |

### Adding a destination

Don't hand-edit the config; add the destination through the script so it validates first:

```bash
# where: project root | who: operator | secrets: none | does: appends a block to ~/.config/playbook/config.yml
playbook setup press --type artifact --kind doc --note "readable pages for the team"
```

It takes the flags each type needs (`--parent`/`--token-env` for notion, `--path` for folder, `--url` for manual, `--kind`/`--dir` for artifact), refuses a name that exists, a token value passed as `--token-env`, a non-UUID Notion parent, empty or multi-line values, and a merge that wouldn't re-parse; every value lands in the file quoted, so a year stays a path. A gist destination is always written secret — making one public is a deliberate edit to the config, not a flag. It writes only after `config.yml.bak` exists, and publishes nothing by itself.

What was published where is kept in `~/.claude/state/playbook/published.json`. If a published page is deleted, remove its entry so that the next publish creates a new one.

*Unverified:* a real gist and a real Notion page haven't been published through this script yet, only fakes. Whether Substack's editor keeps the formatting of pasted text hasn't been checked either.

## Tests

```bash
node --test "${CLAUDE_SKILL_DIR}/test/playbook.test.mjs"
```
