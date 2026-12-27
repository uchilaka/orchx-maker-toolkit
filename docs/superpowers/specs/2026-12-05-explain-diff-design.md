# explain-diff: vendored skill with local view and reviewer-shareable pages

Date: 2026-12-05 · Status: design, awaiting approval · Branch: `feat/explain-diff`

## Intent

Bring [Chris-Graffagnino/explain-diff](https://github.com/Chris-Graffagnino/explain-diff) (MIT) into the toolkit so its **expert** mode (ranked review-focus map, removed-behavior audit) is available, and give every explainer page two destinations: a local view through `/browse`, or a public GitHub Pages URL posted to the PR so anyone reviewing it can open it.

The maintainer's existing user-level `explain-this` skill already makes teaching pages with a quiz, but it can't point a reviewer at risk and forbids sharing. Rather than run two competing skills, `explain-this` becomes an alias for `explain-diff`, and its features move into the toolkit's layer on top of upstream.

## Goals

- `explain-diff` ships in the `orchx-maker` plugin with upstream's license honored and its updates pullable.
- Expert, teach-me and summary modes all work; `--html` pages reach the quality `explain-this` pages have today (evidence-backed "why", `/pro-voice` register, `check-page.mjs` gate).
- A page can be viewed locally via `/browse`, or published to a public GitHub Pages site and linked on the PR.
- `/explain-this` keeps working for the maintainer, as an alias.

## Non-goals

- Verifying bugs. Expert mode points attention; `/code-review`, `/pr-review` and `/live-code-review` verify.
- Sharing through claude.ai Artifacts. Replaced by GitHub Pages (Artifacts only reach the claude.ai org).
- Porting to Gemini (`.gemini/skills/`).

## Anti-goals (failure even if it works)

- **Code from a private repo appears on a public URL.** Publishing must refuse when the source repo is private or its visibility can't be determined.
- A secret from a diff appears on any page, local or public.
- Anything pushed to the explainers repo without an explicit yes for that run, except an unattended run that passes every gate (see "Unattended runs"), which the maintainer authorized. (The PR comment that follows a confirmed push is the one default outward step: the maintainer chose it.)
- Upstream's files edited so heavily that `git subtree pull` conflicts on every update.
- A plugin user without the maintainer's setup (`/pro-voice` profile, `~/pr-reviews`, `~/project-plans`, Linear) gets an error instead of upstream behavior.

## Constraints

- Toolkit license is GPL-3.0; upstream is MIT, which is GPL-compatible. Vendored files keep their MIT notice; the combined distribution is GPL-3.0.
- Shipped skills reference their own files through `${CLAUDE_SKILL_DIR}`, never `~/.claude/skills/<name>/`.
- Publishing a new Claude skill takes three edits: the directory, a `!.claude/skills/explain-diff` line in `.gitignore`, and an entry in `marketplace.json` → `plugins[0].skills`. Plus a mention in `CLAUDE.md`.
- Config in `~/.config/orchx-maker/config.yml` (plugin namespace, every key has a default); runtime state in `~/.claude/state/explain-diff/`.
- `mise run publish-prep` must pass: the toolkit layer must not hard-code the maintainer's paths, voice name or Linear team.
- GitHub Pages sites are public regardless of the backing repo's visibility (except Enterprise Cloud private Pages, not assumed).

## Approaches considered

- **Vendor via `git subtree --squash`, toolkit layer in separate files (chosen).** Upstream stays nearly untouched and updatable with `git subtree pull`; license travels with the code; ships in the plugin.
- Fold expert mode into `explain-this` and move it into the repo. One skill, but upstream updates stop flowing, the MIT notice must live inside a rewritten skill, and its setup dependencies keep it out of the plugin.
- Git submodule plus a thin wrapper. Cleanest license separation, but plugin installs clone the repo and don't reliably fetch submodules, so the skill could arrive empty.

Publish targets considered: claude.ai Artifact (org-only, manual share: rejected, "anyone" is the requirement); secret gist via an HTML preview proxy (third-party renderer, unlisted-not-private: rejected); `gh-pages` branch in each source repo (pollutes every repo, impossible for private repos on a free plan: rejected); **one dedicated public Pages repo (chosen)**.

## Design

### Layout

```text
.claude/skills/explain-diff/
  SKILL.md                 upstream, plus one short hook (see "Upstream edits")
  LICENSE                  upstream MIT, untouched
  README.md, AGENTS.md     upstream, untouched
  references/              upstream analysis-lenses.md, output-formats.md
  agents/openai.yaml       upstream, untouched
  NOTICE                   attribution + upstream commit SHA (toolkit-owned)
  toolkit/                 everything the toolkit adds
    overlay.md             the toolkit layer's instructions, read via the hook
    assets/template.html   from explain-this, extended with expert sections
    references/            visual-voice.md, quiz-design.md from explain-this
    scripts/collect.sh     from explain-this
    scripts/check-page.mjs from explain-this, plus expert-mode rules
    scripts/share.mjs      local write, /browse hand-off, publish, PR comment
    test/                  check-page and share tests
```

Keeping all additions under `toolkit/` means a subtree pull only ever touches upstream's own files, and the one hook line is the only expected conflict point.

### Flow

```mermaid
flowchart TD
  A[/explain-diff mode --html target/] --> C{toolkit/overlay.md present?}
  C -- no --> U[Pure upstream: steps 1-5, freeform HTML to /tmp]
  C -- yes --> B[collect.sh, then choose mode if none named]
  B --> D[Gather why: PR, commits, tickets, ~/pr-reviews, plans — each only if present]
  D --> E[Voice: /pro-voice profile if present, else upstream voice rules]
  E --> W[Upstream steps 3-4: lenses, terminal markdown]
  W --> V{--html?}
  V -- no --> Z[Done]
  V -- yes --> F[Fill toolkit template for the mode]
  F --> G{check-page.mjs passes? up to 3 rounds}
  G -- no --> X[Report problems, stop]
  G -- yes --> H[Write ~/.claude/state/explain-diff/pages/&lt;owner&gt;/&lt;repo&gt;/&lt;key&gt;.html]
  H --> J[browse-ctl ensure page --open]
  J --> K{Publishable? see Publishing}
  K -- no --> Z2[Local only, say why]
  K -- yes --> L[Ask: also publish to Pages URL?]
  L -- yes --> M[Commit + push to explainers repo]
  M --> N{PR target?}
  N -- yes --> O[gh pr comment with the link, by default]
```

### Choosing a mode

Upstream defaults to `summary` when no mode is given. The overlay replaces that default with a judgment, made after collecting the diff (so it is based on the real change, not a guess):

- **Small and simple** (roughly under 150 changed lines, one theme, no deleted invariants): run `summary` without asking.
- **Substantial** (more lines, several themes, removed behavior, or a large uncommitted working tree on top of the branch): ask once which mode to run, recommending one with a one-line reason. `expert` when the change removes or reshapes behavior a reviewer must check; `teach-me` when the change lives in a part of the codebase the reader hasn't touched (no commits by them in the touched paths).
- A mode or `--html` the user names is never second-guessed.

The question also offers `--html` when the recommendation is `expert` or `teach-me`, since those are the modes a page helps most.

### Unattended runs

> **Changed 2026-12-25:** an unattended run never publishes. The page would be public at once, and it can quote tickets, plans or review notes with nobody there to notice. Wherever this spec says an unattended run publishes, it now stays local. It could return for the maintainer's own PRs, with pages built only from the diff, commits and PR body.

When another workflow runs the skill (the backlog worker, a review skill, any subagent), it must not stop to ask. Callers pass `--unattended`; the overlay also treats a run as unattended when it is executing inside a subagent with no user to answer. In that mode every question becomes a decision, and the decision is reported instead of asked:

```mermaid
flowchart TD
  A[Unattended run] --> B{Change trivial?}
  B -- yes --> S[Terminal summary only, no page]
  B -- no --> M[Pick mode by the Choosing a mode rules]
  M --> P[Write local page, never open a browser]
  P --> G{Publishable and no security label?}
  G -- no --> L[Stay local; report the path]
  G -- yes --> R{Pages repo already exists?}
  R -- no --> L
  R -- yes --> U[Push, comment the link on the PR]
  U --> Rep[Report URL, mode and why to the caller]
  L --> Rep
```

- **If:** a trivial change gets the terminal summary and no page at all.
- **How:** mode is chosen by the same rules as an attended run, without the question.
- **Where:** a page always lands locally. It is published only when every publish gate passes and the PR carries no `security` label; a draft PR alone doesn't block it here, since a draft in a public repo is already public. It never creates the Pages repo (that needs one attended yes first), and it never opens `/browse`.
- **What the caller gets back:** one line with the mode, the local path, and the URL or the reason it stayed local, so a hand-off or PR body can carry it.

### Upstream edits

The only change to upstream's `SKILL.md`: one line directly above its Step 1 saying "If `toolkit/overlay.md` exists in this skill's folder, read it first: it amends Steps 1, 2 and 5 below." The overlay then states its amendments by upstream step number: Step 1 loses the `summary` default (see "Choosing a mode"), Step 2 uses `collect.sh` and adds why-gathering, so the terminal markdown and the page share the same evidence, and Step 5 is replaced by the template, check and destination flow. A hook above Step 1 conflicts with upstream only if they edit that heading. Plus a `metadata.vendored_by` note in frontmatter. Trigger phrases from `explain-this` ("walk me through this change", "help me understand this PR", "teach me this change", "quiz me on this diff") are appended to upstream's `description`.

### Moved over from explain-this

Every feature, each degrading to upstream behavior when its dependency is absent:

| Feature | Depends on | Fallback |
| --- | --- | --- |
| Why-gathering from tickets, `~/pr-reviews`, `~/project-plans`, CHANGELOG, `CLAUDE.md` | those folders, Linear tools | PR body and commits only (upstream) |
| `/pro-voice` register, perspective × reader-distance cell | `/pro-voice` skill + a profile in `~/.claude/voice/` | upstream's voice rules per mode |
| Template + quiz engine | ships in `toolkit/assets` | none needed |
| `check-page.mjs` gate | ships in `toolkit/scripts` | none needed |
| Same URL on re-run | replaced: the Pages path is deterministic | — |

`collect.sh` replaces upstream's ad hoc diff collection only inside the overlay; upstream's Step 2 still describes the same targets.

`explain-this`'s rule "never post the page" is replaced by: push only after a yes for this run, then link it on the PR by default.

### Template and check-page for expert mode

The template gains expert sections: intent & approach, delta semantics with the removed-behavior audit table, cross-file impact, the review-focus map table, and open questions. Expert and summary pages carry no quiz; teach-me pages keep the quiz engine.

New `check-page.mjs` rules for expert pages: the audit table and the focus-map table each have at least one row or an explicit "None" row; every focus-map row has a `file:line`, a concern and a failure scenario; no leftover placeholders. Existing rules (secrets, placeholders, quiz fairness, a diagram in `#how`) stay and apply per mode.

### Local page and /browse

Pages are written to `~/.claude/state/explain-diff/pages/<owner>/<repo>/<key>.html`, where `<key>` is `pr-<N>-<mode>` or `<branch-slug>-<mode>`. `share.mjs local` runs `browse-ctl.mjs ensure <page> --open` from the `browse` skill (sibling in the same plugin: `${CLAUDE_SKILL_DIR}/../browse/`), and prints the path if `browse` isn't installed.

**`/browse` change (ships in this work):** `ensure <file>` serves the file's folder, and folder mode renders only `.md`, so an `.html` page 404s today (`browse-ctl.mjs:344,393`, `serve-md.mjs:977`). Folder mode will serve `.html`/`.htm` files as-is with `Content-Security-Policy: sandbox allow-scripts`. The sandbox gives the page an opaque origin, so its quiz script runs but cannot fetch any other file from the preview server. Path containment checks stay as they are. Tested in `browse`'s existing test suite.

### Publishing

**What drives it:** no flag. Every `--html` run writes the page and opens it through `/browse`. When the page is publishable, the skill then asks once, "Also publish to `<url>`?", and that question is the push confirmation. `--html` with no answer (or a no) behaves as local-only, so the `explain-this` alias stays local unless you say yes.

**Which repo is "the source repo":** for a PR target, the PR's base repo from `gh pr view --json baseRepository,headRepository`; for a PR from a fork, both base and head must be public. For any other target, the repo `gh repo view` resolves in the working directory (its default remote). No resolvable remote means not publishable.

**Publishable targets:** PRs, pushed branches, and pushed commit ranges in a public repo. Uncommitted work is never publishable (it isn't public anywhere yet), and neither is a branch or range with commits not on any remote. Keys: `pr-<N>`, `<branch-slug>`, or `<sha7>..<sha7>` for a range or `<sha7>` for one commit.

- **Config** (`~/.config/orchx-maker/config.yml`, key `explain-diff.pages_repo`): default `<gh-user>/explainers`.
- **First publish:** if the repo doesn't exist, `share.mjs` asks once, then `gh repo create --public`, commits a `robots.txt` (`Disallow: /`) and an `index.html`, and enables Pages from `main` via `gh api`.
- **Each publish:**
  1. Visibility of the source repo(s) as defined above. Anything other than `PUBLIC`, or a failed call, keeps the page local.
  2. `check-page.mjs` must already have passed; the page carries `<meta name="robots" content="noindex">`.
  3. Show the destination URL `https://<user>.github.io/<pages-repo>/<owner>/<repo>/<key>.html` and ask. For a PR target, check `gh pr view --json isDraft,labels` first: if the PR is a draft, or carries a label containing `security` (case-insensitive), the same question opens with a warning naming which ("This PR is a draft and labelled `security`: its diff may not be meant to be public yet."). The warning adds no extra step; a failed check is treated as both flags set. On yes, copy, commit (`explain: <owner>/<repo> <key>`), push to a local clone kept in `~/.claude/state/explain-diff/pages-repo/`.
  4. Re-runs overwrite the same path, so a link already on the PR stays valid.
- **PR comment (default on):** for PR targets, after a successful push, post without asking: `gh pr comment <n> --body` with one line naming the mode and the URL, and noting Pages may take about a minute to update.

### explain-this alias

`~/.claude/skills/explain-this/SKILL.md` (user-level, outside the repo) becomes a short skill: same name, description trimmed to its slash command, body "Run `/explain-diff teach-me --html` with the same target." Its old files are moved to `~/.claude/skill-backups/explain-this-<timestamp>/` after their content is copied into `toolkit/`. Trigger phrases move to `explain-diff`.

### Placement and install

Claude skill, in this repo, globally mounted with `mise run install:claude-global explain-diff` after merge; listed in `marketplace.json` so it ships in `orchx-maker`. `CHANGELOG.md` entry credits upstream.

## Decided by the maintainer

- Option 1 (vendor + separate layer), with `explain-this` aliasing the new skill and its features moved over.
- Shareable means anyone: GitHub Pages.
- Private source repos: refuse to publish, offer `/browse` only.
- Post the link on the PR by default once a page is published (changed from "ask each time" during design).
- Draft PRs and PRs labelled `security` are warned about inside the publish question, not refused; the per-run yes stays the control.
- In agentic workflows the skill uses discretion on whether, how and where an explainer lands, to minimize interruptions (see "Unattended runs").
- Mode choice uses discretion: when the user names no mode, the skill weighs the change's complexity and the volume of work in progress before deciding whether to ask (see "Choosing a mode").

## Calls made by the designer (correctable)

- All additions under `toolkit/` so subtree pulls stay clean.
- `check-page.mjs` gains expert-mode rules.
- Sandboxed `.html` serving in `/browse` folder mode.
- Page paths, config key, default repo name `explainers`, `robots.txt` + `noindex`.
- The overlay hook sits above upstream Step 1 so mode choice and why-gathering shape the terminal markdown too, not only the page.
- Unattended runs: `--unattended` plus subagent detection; trivial changes get no page; auto-publish only past every gate and without a `security` label; never create the Pages repo or open a browser unattended.
- No publish flag: every `--html` page opens locally, then publishable pages get one "also publish?" question.
- Source-repo and key rules in "Publishing", including both repos public for fork PRs and never publishing unpushed or uncommitted work.
- Publishing asks before the first repo creation and before each push; the PR comment follows without a question.
- A re-run doesn't post a second comment when one with the same URL already exists on the PR.
- The thresholds in "Choosing a mode".

## Left to the builder

- Exact template markup for the expert sections.
- `share.mjs` argument shape and error messages.
- Test structure, following the existing `node --test` pattern in `explain-this` and `browse`.
