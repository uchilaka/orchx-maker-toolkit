# OrchX Maker Toolkit

A collection of specialized task-automation skills designed explicitly for the **Gemini CLI** ecosystem. 

This toolkit provides high-leverage workflows for software engineers, helping automate the repetitive parts of the development lifecycle—from starting a feature in an isolated worktree to drafting the final pull request.

## 🎯 Project Mission

The **OrchX Maker Toolkit** aims to provide a canonical, open-source distribution of skills that empower developers to work more efficiently within the Gemini CLI. Each skill is designed to be surgical, predictable, and highly integrated with standard engineering tools (Git, Jira, etc.).

## 🏗 Project Structure

- `.gemini/skills/`: **The Source of Truth.** Uncompressed source folders for each skill. Modify code here.
- `dist/`: **Distribution.** Versioned `.skill` files (ZIP archives) ready for installation.
- `docs/`: **Documentation.** Human-friendly guides and references for each skill.
- `.claude/skills/`: Claude Code skills scoped to this repo only, independent of the Gemini `.gemini/skills/` catalog above (see `CLAUDE.md`).
- `.claude-plugin/`: **Claude Code distribution.** A plugin marketplace that publishes the Claude-native skills from `.claude/skills/`.
- `LICENSE`: The project is licensed under **GPL-3.0**.

## 🛠 Available Skills

| Skill | Description | Documentation |
| :--- | :--- | :--- |
| `browse` | Claude Code: renders plans, reviews and other markdown artifacts in the browser with live reload. | [SKILL.md](./.claude/skills/browse/SKILL.md) |
| `cc-status-line` | A one-row status line for Claude Code: context, rate limits and Remote Control, plus the backlog worker's run when there is one. | [Docs](./docs/cc-status-line.md) |
| `finish-worktree` | Exits Git worktrees, prepares draft PRs, and applies templates. | [Docs](./docs/finish-worktree.md) |
| `import-profile` | Syncs global preferences and memory from external profiles. | [Docs](./docs/import-profile.md) |
| `llm-wikify` | Claude Code: scaffolds a Karpathy-style LLM-maintained wiki (sources, wiki, schema) in any repo. | [Docs](./docs/llm-wikify.md) |
| `markdown-manager` | Enforces documentation standards and manages planning artifacts. | [Docs](./docs/markdown-manager.md) |
| `playbook` | Claude Code: finds or writes a playbook from the session, then optionally publishes it to a gist, Notion or a blog. | [Docs](./docs/playbook.md) |
| `ux-explain-diff` | Claude Code: shows what a pull request changes on screen, as before/after images with a slider, on the PR's Artifacts tab. | [Docs](./docs/ux-explain-diff.md) |
| `publish-prep` | Checks skills, agents and scripts for secrets, personal paths, frontmatter and undeclared dependencies before they're shared, then proposes fixes for approval. | [Docs](./docs/publish-prep.md) |
| `release` | Automates the version bump, changelog, build, and git release process, gated on `publish-prep`. | [Docs](./docs/release.md) |
| `specialist` | Orchestrates expert code, architecture, security, design, and devops reviews. | [Docs](./docs/specialist.md) |
| `start-worktree` | Scaffolds isolated work environments for new Jira tickets. | [Docs](./docs/start-worktree.md) |
| `summon-profile` | Synchronizes local profile with remote machines via scp. | [Docs](./docs/summon-profile.md) |

## 🚀 Installation & Usage

### Prerequisites
<!-- TODO(LAR-371): `mise run bundle` also fires postinstall, so the ordering rationale below is not quite accurate. -->
Requires Gemini CLI `>=0.37.0`. Tooling is managed via [mise](https://mise.jdx.dev/) and Homebrew. Run these in order — the second step depends on binaries the first one installs:
```bash
mise run bundle   # Homebrew dependencies from the Brewfile: gitleaks, git-crypt, … (dev-only casks: see docs/brewfile.md)
mise install      # pinned node/direnv, then the postinstall hook
```
The `postinstall` hook runs two tasks, each of which can be re-run on its own:
- `mise run install:extensions` installs a pinned Gemini CLI from npm (`mise run install:gemini-cli`) unless you already have one that `mise run test` can use, then the external Gemini CLI extensions this toolkit depends on *(or run `gemini extensions install https://github.com/gemini-cli-extensions/ralph --auto-update --consent` directly)*.
  - That Gemini CLI belongs to this repo's Node version, so `gemini` may be missing in a project that uses another one. To have it everywhere, also run `mise use -g npm:@google/gemini-cli`.
  - Gemini CLI updates itself by default. `mise run test` warns when that moves it off the pinned version.
- `mise run install:hooks` turns on the repo's shared git hooks (see below).

### Git Hooks
Hooks live in the tracked `.githooks/` directory, so everyone gets the same ones from a normal clone or pull. `mise run install:hooks` sets `core.hooksPath` to `.githooks`. The setting is shared by every worktree of the checkout and the path is relative, so each worktree runs the hooks from its own branch — a branch cut before `.githooks/` existed has no hooks, and git skips them silently. To add a hook, commit an executable file named after the git hook (e.g. `.githooks/commit-msg`).

| Hook         | What it does                                                                                |
| ------------ | ------------------------------------------------------------------------------------------- |
| `pre-commit` | Scans staged changes with `gitleaks` and blocks the commit if it finds a secret (redacted). |

The `pre-commit` hook fails closed: if `gitleaks` isn't installed, the commit is refused until you run `mise run bundle`. To get past a false positive, use `git commit --no-verify` for one commit, or add a `gitleaks:allow` comment to the offending line.

<!-- TODO(LAR-374): deduplicate with Future Work and compress the migration steps there. -->
*Why not husky?* Husky installs from npm, and this repo has no `package.json` (it was removed in `3d533dd` because there were no npm dependencies). A tracked hooks directory plus a mise task gives the same auto-install with no extra dependency. See [Future Work](#future-work) for when that changes.

### Installing Skills
You can install these skills into your Gemini CLI environment using the built `.skill` files in the `dist/` directory.

**Install a single skill:**
```bash
gemini skills install dist/<skill-name>.skill
```

**Install all skills at once:**
(Gemini CLI currently accepts one source at a time, so use a shell loop to install all artifacts in `dist/`):
```bash
for f in dist/*.skill; do gemini skills install "$f" --consent; done
```

**Link source skills (For Developers):**
To link the uncompressed source directories directly (useful for local development without building):
```bash
gemini skills link ./.gemini/skills
```

### Installing the Claude Code plugin

The repo's Claude-native skills (currently `patch-my-hosts`, `llm-wikify`, `browser-test-assist` and `browse`) ship as a Claude Code plugin, `orchx-maker`, from this repo's own marketplace:
```bash
claude plugin marketplace add uchilaka/orchx-maker-toolkit
claude plugin install orchx-maker@orchx-maker-toolkit
```

To also start the `/browse` live-reload preview at every session start, install `hot-reload-preview`. It holds only that hook and brings `orchx-maker` along as a dependency:
```bash
claude plugin install hot-reload-preview@orchx-maker-toolkit
```
It serves the folder you choose the first time `/browse` offers, or `~/project-plans` if it exists, or nothing. The hook runs code from this repo at every session start, so add the marketplace at a release tag if you'd rather not run each new push to `main`.
The Gemini skills above are not part of the plugin. Several share a name with a different skill in a typical Claude Code setup, so they stay Gemini-only.

### Activating Skills
Once installed, activate a skill within a Gemini CLI session:

```javascript
activate_skill({ name: "start-worktree" })
```

## 👩🏾‍💻 Development

If you want to modify a skill or add a new one:

1.  Modify the source files in `.gemini/skills/<skill-name>/`.
2.  **Validate** your changes using the test suite:
    ```bash
    mise run test
    ```
3.  **Build** the distribution archives:
    ```bash
    mise run build:gemini
    ```
4.  Check that nothing personal or machine-specific is about to ship (the same gate `/release` runs):
    ```bash
    mise run publish-prep
    ```
5.  The updated `.skill` files will be available in the `dist/` folder.

To publish a new Claude-native skill, add it in three places: its directory under `.claude/skills/`, a `!` allowlist line in `.gitignore`, and its path in the `skills` array of `.claude-plugin/marketplace.json`. That array is an explicit allowlist, so a skill that isn't in it doesn't ship. Then validate:
<!-- TODO(LAR-397): build:claude fails --strict on the CLAUDE.md-at-plugin-root warning; the add-a-skill steps are also duplicated across CLAUDE.md and CONTRIBUTING.md. -->
```bash
mise run build:claude
```

### Testing skills as Claude Code skills

Every skill's `SKILL.md` is also valid Claude Code skill format. To check a skill mounts
and validates cleanly as one (without permanently duplicating it into `.claude/skills/`):
```bash
mise run test:claude
```
This symlinks `.gemini/skills/*` into `.claude/skills/`, validates each one's frontmatter,
then unmounts — `.claude/skills/` is left exactly as it started. Run `mise run mount:claude`
/ `mise run unmount:claude` directly if you want to inspect a mounted skill by hand.

The repo-local Claude skills in `.claude/skills/` (`patch-my-hosts`, `llm-wikify`, `browser-test-assist`, `browse`, `check-mermaid-artifact`, `pr-triage`, `agentic-backlog-worker`, `cc-status-line`)
can be installed for use from any project, as symlinks back to this checkout:

```sh
mise run install:claude-global                       # all repo-local skills
mise run install:claude-global browser-test-assist   # just one
mise run install:claude-global -- --with-hooks browse   # and add its optional hook
mise run uninstall:claude-global browser-test-assist
```

A skill can ship optional hooks in `install/hooks.json` (today: `browse`'s session-start
preview server). Install asks before adding them to `~/.claude/settings.json`;
`--with-hooks` or `--no-hooks` answers up front, and without a terminal to ask they're
skipped. Uninstall removes them.

A skill's `agents/*.md` files are always linked into `~/.claude/agents/` on install and unlinked
on uninstall. A `statusLine` entry in `install/hooks.json` is applied behind the same prompt as
hooks (today: `cc-status-line`, which is globally mounted but not in `marketplace.json`).
It is set only when you have no status line of your own; otherwise yours is kept, and
`agentic-backlog-worker` won't start until you point `statusLine` at `cc-status-line`'s
`scripts/statusline.sh`, which records the usage it reads.

See `CLAUDE.md` for what install does to an existing copy, and why it links to the main
checkout rather than a worktree.

### Future Work

- **Revisit husky if `package.json` comes back.** Once the repo has npm dependencies again, husky costs nothing extra: its `prepare` script installs the hooks on `npm install`, and it fits with npm-based hook tooling like `lint-staged` (checking only staged files) or `commitlint` (enforcing the semantic commit format in `CONTRIBUTING.md`). Wanting either of those is the signal. Migrating means moving `.githooks/*` into `.husky/`, removing the `install:hooks` mise task and its `postinstall` call, and rewriting the [Git Hooks](#git-hooks) section. Until then, `.githooks/` does the same job without npm.

## ⚖️ License

This project is licensed under the **GNU General Public License v3.0**. See the [LICENSE](./LICENSE) file for details.

---
**Note:** These skills are purpose-built for the Gemini CLI and its underlying context-injection mechanics. They are **not** generic agents compatible with other local LLM runners without modification.
