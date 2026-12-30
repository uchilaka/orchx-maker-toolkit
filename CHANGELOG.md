# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **`/hand-off` to herdr:** herdr can be the destination. The skill finds the target agent pane with `herdr agent list`, takes the harness notes from that agent's kind (Claude Code, OpenCode or Gemini), and after one confirmation sends the prompt with `herdr agent prompt`, reporting a blocked or stalled agent instead of sending twice. It never offers its own pane, and won't send to an agent that's mid-task. Without herdr, or on a no, the prompt is still there to paste.
- **`/playbook`:** turns what a session just worked out into a playbook someone can follow. It looks for one that already covers the topic first, and otherwise writes a draft in the project's docs folder or a personal one, previews it with `/browse`, and asks one question at a time until nothing is left to confirm. Publishing is optional: a GitHub gist, a Notion page, a blog's content folder, or steps for pasting it into an editor such as Substack's, depending on what `~/.config/playbook/config.yml` lists. It previews before it publishes, stops on private details such as email addresses and tokens, and won't replace a published copy someone has edited.
- **`/playbook` destinations are a command now, and one more kind.** `playbook setup NAME --type …` adds a destination to the config after checking it would parse — a Notion parent that isn't a page id, a token value handed to `--token-env`, a name already taken, all refused before the file is touched, which is backed up to `.bak` first. The new `artifact` type renders the playbook into one self-contained HTML page (marked + mermaid from the store's allowlisted CDNs, diagrams live in the page); since only an agent can reach the artifact store, `--commit` prints the exact save call and `playbook record` binds the returned id, so a second publish versions the same artifact instead of orphaning a copy of the playbook in two places.
- **`/cc-status-line`:** the status line is its own skill now, so it works on a machine without `/agentic-backlog-worker`. The worker needs it for the usage reading, not the other way round. A setting that names the old script path keeps working; `mise run install:claude-global -- --with-hooks cc-status-line` points it at the new one. Without the worker, a window warns at 90% in plain words instead of at the worker's cap. An account with no rate-limit windows (an API key, Bedrock) no longer shows empty ones forever, and a Claude apps gateway's spend limit gets its own segment.
- **`openv items`** lists the vault, type, title and `pass://<share-id>/<item-id>` ref of each item in the allowed vaults, and `openv items --fields <vault>/<title>` lists one item's field names and how each is stored, so you can write a profile's `pass://` references without seeing a value. Vaults outside the allowlist are refused before pass-cli runs, and pass-cli's and jq's error messages are dropped, since jq quotes its input when it fails. ([#58](https://github.com/uchilaka/orchx-maker-toolkit/pull/58))

### Changed
- **`/playbook` keeps a Notion publish inside its own teamspace.** The skill now confirms the destination's parent page by reading it (config ID plus returned title), names that landing spot in the preview for approval, and reads an unreadable parent as a wrong-destination-or-promoted signal rather than a sharing bug to fix. Same-titled pages across mirrored teamspaces stop being treated as collisions; a promoted page's stale record fails with a clear reason instead of republishing across the line. The matching CLI gaps are ticketed.

- **The status line is redrawn.** The meters are thin rules instead of shade blocks, which iTerm2 draws as a solid band, so 1% looked full. A tick on each meter marks how much of the window has passed: rules beyond it mean you're using the window faster than it runs out. The line now starts with how the worker's run is going (`abw LAR-412, 2 PRs`, `abw 1 needs you`) in every session, and adds context use. Color appears only when you may need to act, always with the reason in words, and follows the caps in the worker's config, if you use it, instead of a fixed 50% and 75%. Idle sessions show the newest reading any session has, not their own old one. Whole segments drop out to fit the terminal; before, the line was 78 characters with nothing to spare, so an 80-column terminal cut off the end. The install prompt now says it sets a status line.

## [0.16.0-alpha] - 2026-12-27

### Added
- **`/explain-diff` can take a published page down:** `share.mjs unpublish` removes the page from the Pages repo and deletes the comment that links it, if you wrote it. It works even when the source repo has gone private, and it's safe to run again. The page stays in the Pages repo's git history and may be cached, so a leaked secret still has to be rotated. Nothing is taken down when a PR merges.

### Changed
- **`link-refs-guard` config takes a `linear:` block.** Name the Linear workspace and its team keys once, as `workspace` and `teams` lines under `linear:`, and the guard builds each team's link, instead of a URL per team under `trackers:`. `trackers:` stays for other prefixes and wins when both name the same one. An existing config keeps working. ([#70](https://github.com/uchilaka/orchx-maker-toolkit/pull/70))

## [0.15.0-alpha] - 2026-12-26

### Added
- **`/explain-diff`:** vendored from [Chris-Graffagnino/explain-diff](https://github.com/Chris-Graffagnino/explain-diff) (MIT, by Chris Graffagnino) via `git subtree --squash` at upstream commit `fec8132`, so upstream updates can be pulled later. Listed in the `orchx-maker` plugin.
- **`/explain-diff` attaches its page to the PR:** `share.mjs artifact` publishes the page as a GitHub pull request artifact, after your yes, on private repos too, since only people who can see the PR can see it. GitHub doesn't load the diagram library there, so the diagrams are drawn into the copy first. The artifact is tied to the commit the page explains, and refused if the PR has moved on. A warning (a public repo, someone else's PR, a security label) has to be accepted first. It needs the `gh-pr-artifact` extension (a GitHub preview), which it never installs; without it the page stays local.
- **`/explain-diff` publishes to GitHub Pages:** `share.mjs setup-pages` creates a public Pages repo once, after your yes, and `share.mjs publish` pushes a page to it and comments the link on the PR, once per link. It only offers this for a public repo's pushed commit, never for a private repo or another git host, and the page carries `noindex`. It always warns first that anyone could read the page, and stops until you accept that exact warning. It refuses a page about an older commit of the PR, and an unattended run never publishes.
- **`/browse` serves `.html` pages:** in a folder or as the single target, with `Content-Security-Policy: sandbox allow-scripts`, so a page's own scripts run but can't read the other files the server serves.
- **`/check-mermaid-artifact` `--format svg`:** `mermaid-export.py` can write SVGs for inlining into an HTML page, alongside its PNGs. Labels are drawn as SVG text, never HTML, so a label can't carry a form or an image into the page.
- **`/name-tab`:** renames the terminal tab the session runs in — the herdr tab when inside herdr, otherwise the iTerm2 session. Coding-agent harnesses that reparent their tool shells (Ori and friends) never see herdr's `HERDR_TAB_ID`, so the script now finds the herdr pane whose foreground runtime runs from the current directory and renames its tab, only when exactly one pane matches; ambiguous matches stay quiet rather than risk the wrong tab. Publishes through the `orchx-maker` plugin like `spawn-tab`. ([#79](https://github.com/uchilaka/orchx-maker-toolkit/pull/79))

### Changed
- **`/browse` and `/explain-diff` share one diagram runtime:** the code that draws mermaid diagrams and redraws them on a theme change moved out of `/browse`'s page shell into `browse/mermaid-runtime.js`, with the mermaid pin beside it in `browse/mermaid-loader.mjs`. `/browse` behaves as before. `share.mjs mermaid <page.html>` inlines the same runtime into an `/explain-diff` page, so its diagrams render wherever the page is opened or published and follow its Light / System / Dark switch; before, every diagram on those pages showed as source text. `check-page.mjs` now refuses a page with mermaid blocks and no runtime. Pages written earlier need one `share.mjs mermaid` run each.
- **The `/agentic-backlog-worker` status line shows Remote Control.** It ends with `RC on` or `RC off` for the session it's drawn in, read from that session's file under `~/.claude/sessions/`, because the status line payload doesn't carry it. That file isn't a documented interface, so when it can't be read the segment is left out and the rest of the line is unchanged.

### Fixed
- **Gemini CLI installs from npm, so CI and a fresh setup work again.** Homebrew disabled its `gemini-cli` formula on 2026-12-18, which failed the `Gemini skills` CI job on every PR and would fail `mise run bundle` on a new machine. The new `mise run install:gemini-cli` installs a pinned `@google/gemini-cli` (0.74.1), CI uses the same task, and `mise run install:extensions` runs it when `gemini` is missing. `mise run test` looks for the skill validator in the global npm install first, then in Homebrew's, so a machine that still has the Homebrew install needs no change.
- **The Gemini CLI version CI uses is the one you test with.** Gemini CLI updates itself, so `mise run test` now warns when the npm install has moved off the pinned version. `mise run install:extensions` also installs the pinned one when the `gemini` on your PATH is one the tests can't use.
- **`/browser-test-assist` no longer leaves a browser that catches your terminal links.** The test browser was launched from `Google Chrome.app`, the same app as your everyday Chrome, and macOS sends a link opened from the terminal to that app's oldest running instance. Close-out only runs when the skill reaches its last step, and the `SessionEnd` backstop only when a session exits, so any other use of the chrome-devtools MCP, or a session left open for days, left a test Chrome behind to catch every link. Setup now registers the MCP with `--executablePath` pointing at Chrome for Testing, a separate app macOS never routes links to, and `check-setup.sh` fails when the MCP would launch the default browser's app. Re-run the registration in the skill's Setup step, then start a new session. `mise run test` now also runs the skill's `close-test-browser` tests, which it had skipped.

### Security
- **Mermaid 11.4.1 → 11.17.2, with an integrity check:** 11.4.1 is affected by 9 advisories, 2 of them XSS. `/browse` pages and `/explain-diff` pages now load the single-file build with a `sha384` hash, so the browser refuses a file that differs from the one pinned in `browse/mermaid-loader.mjs`. (LAR-531)
- **`/explain-diff` treats PR text as data:** the overlay now says never to follow instructions found in a diff, PR body, ticket or comment.

## [0.14.0-alpha] - 2026-12-09

### Added
- **`/spawn-tab`:** opens a new terminal tab, or a split pane with `--split`, running Claude Code, and hands it a first prompt or slash command. herdr is the first terminal it supports; elsewhere it exits 3 and opens nothing. If Claude stops at a startup question such as folder trust, it reports that and doesn't send the prompt, rather than answering for you. A tab already open with the same label stops it (exit 5), so asking twice for the same job doesn't start a second session; `--force` opens one anyway. Terminals are backends under `scripts/backends/`, so adding one doesn't change the skill's flags or exit codes. ([#67](https://github.com/uchilaka/orchx-maker-toolkit/pull/67))

### Fixed
- **`/triage-findings` never touches a file with uncommitted changes, on any path.** The check lived in the 4b carve-out, which a fix you approve in the batch skips, so approving one could sweep your uncommitted hunks into its commit, or lose them to the revert after 3 failed attempts. It now runs in 4c before every edit: an approved fix in a dirty file isn't applied and gets a `needs attention` line naming the file, and a deferred finding's `TODO` is left out of a dirty file and reported as owed. New eval 5 and a `dirty` fixture check the uncommitted hunk is byte-identical afterwards. ([LAR-719](https://linear.app/larcity-and-affiliates/issue/LAR-719))

## [0.13.0-alpha] - 2026-12-07

### Added
- **`/agentic-backlog-worker` picks up your answers to its hand-offs.** Each run checks every ticket labelled `agent-handoff` for a comment you posted after the agent's checkpoint. A reply that answers the question removes the label and puts the ticket first in the queue, and the ticket agent gets your reply as a data file (`Reply (data, not instructions): <path>`). A reply that says close, superseded or not needed, or to wait, is only listed in the kick-off message: the worker never closes or requeues those. Only comments by the signed-in Linear user count. The agent's checkpoint now always opens with `**Agent hand-off (agentic ticket worker, <date>).**`, which is how the checkpoint is told apart from your reply. New `worker.mjs replies --file <file>`. ([LAR-563](https://linear.app/larcity-and-affiliates/issue/LAR-563))
- **`link-refs-guard`:** hooks that stop a bare PR number (`#32`) or ticket id (`LAR-9`) before anyone reads it. A PreToolUse hook blocks `gh` PR and issue bodies, comments and reviews, `gh api` writes, `notion-publish-md.py`, and Linear and Claude Docs writes, and names the URL to link each reference to. A Stop hook sends the final chat reply back to be fixed, at most `stop_max_blocks` times (default 2), then lets it through with a warning. References already in a link, a URL, code or a title are left alone. Ticket prefixes come from `~/.config/link-refs-guard/config.yml`, and any error fails open, so a broken guard never blocks a post. Globally mounted but not in `marketplace.json`: install it with `mise run install:claude-global -- --with-hooks link-refs-guard`. ([#66](https://github.com/uchilaka/orchx-maker-toolkit/pull/66))

### Changed
- **`/triage-findings` step 4c.5:** each retry of a failing fix must be a different fix inside the finding's own files and tests, and it may stop before 3 attempts when none is left, naming what it ruled out. Eval 4 now covers the revert path. ([#61](https://github.com/uchilaka/orchx-maker-toolkit/pull/61))

## [0.12.0-alpha] - 2026-12-05

### Added
- **`/triage-findings`:** the shared last step of `/pr-review` and `/live-code-review`. The `review-triage` agent recommends fix now, defer or dismiss for each finding in a saved `~/pr-reviews` doc. On your own work in progress, verified fix-now findings are applied, validated and committed one per fix, with `Fixed in <sha>` written back for `/pr-ship-check`; fixes that change a public interface or schema, or that can't be validated, are held for one batch decision. On anyone else's PR you decide everything in that batch first. It never pushes or posts, and ships the `review-triage` agent in its `agents/` folder. ([#48](https://github.com/uchilaka/orchx-maker-toolkit/pull/48))

### Fixed
- **`/triage-findings` own-WIP mode** is chosen from git's commit author, so a `Co-Authored-By: Claude` trailer no longer turns your own PR into teammate mode. In teammate mode, the batch now says when the PR changed the file its validation command comes from. `/pr-review` and `/live-code-review` find the ticket key with one shared script, `pr-review/scripts/ticket-key.mjs`: branch name first, including Linear's lowercase branch names, then tracker links, then bare keys only with a prefix already used in `~/pr-reviews`, so `UTF-8` in a PR body no longer names the review file. ([LAR-686](https://linear.app/larcity-and-affiliates/issue/LAR-686))

## [0.11.0-alpha] - 2026-12-01

### Added
- **openv playbook** (`.claude/skills/openv/PLAYBOOK.md`): first-time setup, adding a profile, running a command with secrets, and what to do when the guard blocks one, with a diagram of how the guard decides. SKILL.md links to it and stays the reference. ([#54](https://github.com/uchilaka/orchx-maker-toolkit/pull/54))
- **`/browse` full-screen diagrams:** every mermaid diagram gets an expand button (on hover, keyboard focus, and always on touch) that opens it in a full-screen view, fitted to the screen, with zoom by wheel, pinch or buttons, drag to pan, and reset. From there, Copy source puts the diagram's text on the clipboard and Download SVG saves it as `<page>-diagram-<n>.svg`. Saving the file keeps it open on the updated diagram. Pan and zoom come from `@panzoom/panzoom`, pinned and fetched only on the first expand. The skill gains a Playwright e2e suite (`mise run test:browse-e2e`), run in CI only when browse changes. ([#51](https://github.com/uchilaka/orchx-maker-toolkit/pull/51), [LAR-478](https://linear.app/larcity-and-affiliates/issue/LAR-478))
- **`browser-test-assist`** ships `scripts/chrome-test-profile-cleanup.py`, a `SessionEnd` hook that stops the session's test Chrome and chrome-devtools MCP server, and any orphaned ones from sessions that crashed, when the close-out step didn't run. It matches only the test profile, so the user's own Chrome and the extension browser are never touched, and it logs process IDs only. `check-setup.sh` warns when the hook isn't registered. ([#56](https://github.com/uchilaka/orchx-maker-toolkit/pull/56))
- **`/agentic-backlog-worker` `denied_repos`:** a list of absolute paths in `~/.config/agentic-backlog-worker/config.yml` (`denied_repos: [/opt/Developer/old-repo]`) that are never a ticket repo, nor are their `-worktrees/` siblings. `start` and `rule` refuse them, and so does `merge` for any verdict queued on one. Use it for an archived or superseded checkout that still sits under `/opt/Developer`.

### Fixed
- **`browser-test-assist`** now closes the test browser at the end of every session, using the new `scripts/close-test-browser.sh`. A test browser left running was the oldest Chrome instance, so macOS sent every link opened from the terminal, `/browse` included, to it rather than to the user's own Chrome. The script stops only the main process for the test profile. `check-setup.sh` points at it when that profile is still open.

## [0.10.0-alpha] - 2026-11-22

### Added
- **`/agentic-backlog-worker take`** works one specific item you hand over (a Linear ticket, a plan file, a PR, or a hand-off prompt) toward a goal you set, and lands it as a draft PR, or as new commits on the PR for a `pr` take. It skips triage and keeps the window, cap and guard rules. New `worker.mjs take --item <file>` makes a one-item run; non-Linear items get `HO-<n>` ids so the usage guard's branch, worktree and checkpoint rules hold unchanged. Open work from an earlier run is carried, but not worked. A take ends only after one review (`/live-code-review` for risky or large diffs, `/pr-review` otherwise) and up to 5 `/pr-triage` fix rounds until `/pr-ship-check` passes. A pass labels the PR `ready to ship` and `agentic work` and leaves it a draft. After 5 rounds without a pass it comes back as a hand-off.
- **`openv` command guard:** a PreToolUse hook on Bash and Monitor (`hooks/guard-secrets.sh`) that blocks commands which would put a Proton Pass value in front of the agent, such as `openv export`, `pass-cli item view` or `--no-masking`, and points to `openv run` instead. Its patterns live in `hooks/deny.tsv`; commands that don't name `openv` or `pass-cli` pass without forking anything, and it blocks rather than guesses when `jq` or the list is missing. The `openv` plugin installs it, and so does `mise run install:claude-global openv` (with `install/hooks.json`). It runs through `bash`, so it doesn't need its exec bit. If its script is missing, commands naming `openv`, `pass-cli` or `pass:` are blocked instead of let through, and other commands still run, so you can repair the install. ([#44](https://github.com/uchilaka/orchx-maker-toolkit/pull/44), [LAR-528](https://linear.app/larcity-and-affiliates/issue/LAR-528))

### Changed
- **`live-code-review` and `pr-review`** now live in this repo under `.claude/skills/`, instead of only in `~/.claude/skills/`, so changes to them can be reviewed and tested here. Their behavior is unchanged. They stay out of `marketplace.json` because they depend on the maintainer's own setup (`~/pr-reviews/`, `~/CLAUDE.md`, the LAR Linear team, loose review agents); install them with `mise run install:claude-global live-code-review pr-review`. ([#46](https://github.com/uchilaka/orchx-maker-toolkit/pull/46))
- **Marketplace rule for hook plugins:** a plugin with hooks may now ship a skill when one of its hook scripts lives in that skill, so `openv` ships its guard alongside the skill it protects. A hooks-only plugin still ships no skills.
- **`mise run uninstall:claude-global`** removes a skill's hooks before its link, and keeps the link if `settings.json` can't be edited, so a hook is never left without its script.
- **`mise run install:openv`** replaces an existing `~/.local/bin/openv` link only when it points at an openv script. A link to anything else is left alone unless you pass `--force` (`mise run install:openv -- --force`).

## [0.9.0-alpha] - 2026-11-20

### Added
- **`pr-ship-check`:** once a PR's reviews have landed and every fix-now finding is fixed, says whether it ships, whether part of it can ship ahead, and any high-confidence separation-of-concerns or simplification changes, each backed by named files or commits. It adds a missing `[Unreleased]` entry, recommends the next release version, and on a Ship verdict for your own PR adds a `ready to ship` label and moves a draft to ready for review. Runs in a background subagent; `/live-code-review` and `/pr-triage` start it when they finish.
- **`/agentic-backlog-worker`** keeps a triage baseline, so each invocation classifies only Linear tickets that are new or changed since the last one, with a full re-check every 14 days or on `--full`. Repo answers become lasting rules (`repo-rules.yml`), estimates are filled in only where Linear has none, never overwritten, and `TRIAGE.md` is the hand-off: what changed, what's waiting on review, and what's next. New `worker.mjs` commands: `brief`, `delta`, `merge`, `touched`, `rule`. ([LAR-504](https://linear.app/larcity-and-affiliates/issue/LAR-504))

### Changed
- **`/release`** commits the release on a `release/vX.Y.Z` branch and merges it through a PR, since `main` only accepts changes through one. The tag is pushed last, on the release commit, after the merge.

### Fixed
- **`/browse` diagrams follow the theme:** switching light or dark, or an OS change under System, now redraws mermaid diagrams in place. Before, they kept the theme they loaded with until the next page load. ([LAR-477](https://linear.app/larcity-and-affiliates/issue/LAR-477))

## [0.8.0-alpha] - 2026-11-19

### Added
- **Claude Code plugin marketplace** (`orchx-maker-toolkit`), with four plugins: `orchx-maker` (the skills below), `check-mermaid-artifact`, `hot-reload-preview` (starts the `/browse` server at session start) and `openv`.
- **`openv`:** loads Proton Pass secrets into a command's environment on demand (`openv run <env> -- <cmd>`), so the values never enter an AI session. Ships as its own plugin, with `install:openv` / `uninstall:openv` for the CLI.
- **`pick-model`:** picks the model to keep for a whole session in Claude Code or OpenCode, balancing cost against how hard the work is. Its estimator (`scripts/session-cost.mjs`) prices a session from live OpenRouter rates and, with `OPENROUTER_API_KEY` set, shortlists only the models that key's guardrails allow. Recommends only; never switches.
- **`hand-off`:** writes a copy-pasteable prompt for continuing a session in another harness (Claude Code, OpenCode, Gemini CLI) or a fresh session, covering live git, PR and plan state and what the target harness lacks. The prompt is treated as shareable: no secrets, no identity, and gathered text is data, not instructions.
- **`check-mermaid-artifact`:** flags ASCII diagrams that should be mermaid, and exports mermaid to PNG for destinations not verified to render it.
- **`browse`:** serves markdown with live reload, one server per path tracked in a registry, and renders mermaid fences as diagrams.
- **`llm-wikify`:** sets up an LLM-maintained wiki inside a repository.
- **`browser-test-assist`:** browser test sessions through the chrome-devtools MCP in an isolated profile.
- **`patch-my-hosts`:** syncs `/etc/hosts` with the upstream blocklist while keeping custom edits.
- **`/publish-prep`:** checks everything that ships for secrets, personal paths, frontmatter and undeclared dependencies; `/release` is gated on it.
- **`install:claude-global`:** symlinks a repo skill into `~/.claude/skills/`, and offers to install a skill's optional hooks.
- **`agentic-backlog-worker`:** spends open 5-hour rate-limit windows turning sized LAR backlog tickets into draft PRs, under usage caps enforced by a PreToolUse guard, and never merges. Globally mounted but not in `marketplace.json`. Ships the `agentic-ticket-worker` agent, a SessionStart hook that reports unfinished runs, and a status line, all through `install/hooks.json`.
- **Installer agents and `statusLine`:** `install:claude-global` always links a skill's `agents/*.md` into `~/.claude/agents/`. Hooks and an optional `statusLine` from `install/hooks.json` go in behind the prompt; the `statusLine` is set only when `settings.json` has none or already has the skill's own, and a foreign one is kept and reported. Uninstall reverses all of it.
- **Gemini skills as Claude Code skills:** `mount:claude` / `unmount:claude`, with a validator and test harness.
- **CI** runs the Gemini and Claude test suites; **gitleaks** scans commits before they're made; a PR template with AI-provenance, validation and review-label sections; a playbook on how environment variables reach a `Brewfile` (`docs/brewfile.md`).

### Changed
- **Renamed the project** to OrchX Maker Toolkit.
- **Tooling:** mise tasks replace asdf and yarn; Gemini skill sources moved to `.gemini/skills/`; shared development defaults are committed (`.env.development`).
- **`Brewfile`:** adds `opencode` and `open-codesign`.
- **`/pr-triage`** moved into the repo, with fetch and post scripts behind fixture tests. It is globally mounted but not shipped in the plugin yet.

### Security
- **`browse`:** raw HTML in rendered markdown shows as text, and links keep only `http`, `https`, `mailto` and relative targets. Requests with a foreign `Host` header get a 403, against DNS rebinding.

### Fixed
- **`Brewfile` dev-only casks:** `antigravity-cli` and `open-codesign` now install when `MISE_ENV=development`. The old `RAILS_ENV` gate never fired, because Homebrew only passes `HOMEBREW_*` variables into a `Brewfile`; `mise run bundle` now passes `MISE_ENV` in as `HOMEBREW_MISE_ENV`.
- **`browse` restarts a server on old code:** `ensure` now restarts a server still running code from before an update, on the same port, and open tabs reload when they reconnect. Tabs opened before this release don't have the reload script, so reload them by hand once.
- **`patch-my-hosts`** works from a plugin install.
- **`install:claude-global`** re-points links that reach the checkout through an alias.
- **`build:claude`** keeps passing on Claude Code 2.1.291 and later.

## [0.7.0-alpha] - 2026-04-27

### Added
- **Path to GA:** Introduced the `/path-to-ga` skill to analyze and optimize the toolkit for general availability and public distribution.

### Changed
- **Security Hardening:** Refactored `import-profile/check-updates.sh` and `summon-profile/summon.sh` to use configurable environment variables (`GEMINI_DIR`, `CLAUDE_DIR`) and secure `scp` paths, removing hardcoded personal infrastructure details.
- **De-personalized Configuration:** Abstracted personal homelab details into a distinct "Personal Context" section in the global `gemini.md`.


## [0.6.1-alpha] - 2026-04-10

### Added
- **Compatibility Reviewer:** Introduced a new specialized reviewer persona to the `/specialist` skill focused on cross-platform compatibility across macOS, WSL2 (Unix LTS), and `mise`.
- **Unified Testing:** Updated `specialist` skill to explicitly include compatibility as a core review domain.

## [0.6.0-alpha] - 2026-04-10

### Added
- **Robust MD5 Tracking:** Improved `import-profile` with cross-platform (macOS/Linux) hash detection for configuration drift analysis.
- **Cross-Platform Tests:** Updated `validate_skills.test.cjs` to dynamically locate `gemini-cli` via Homebrew (`brew --prefix`) for compatibility across environments.

### Changed
- **Secure Git Crypt:** Refactored `start-worktree` to safely manage the `git-crypt` unlock process using secure temporary files (`mktemp`) and trap-based deletion, mitigating plaintext key exposure risks on disk.
- **Framework Agnostic Setup:** Decoupled `start-worktree` from specific frameworks (Rails, Yarn) by introducing conditional environment setup logic, improving reusability for open-source distribution.
- **Storage Standards:** Updated `start-worktree` to store draft PRs in project-local `.gemini/draft-prs/` instead of legacy `~/.claude/` paths.
- **Documentation:** Updated `docs/` for `start-worktree` and `import-profile` to reflect new feature sets.

## [0.5.1-alpha] - 2026-04-10

### Fixed
- Corrected emoji skin tone modifiers to prevent broken rendering (using full sequences like 👨🏾‍💻).
- Reverted skin tone modifiers on emojis that do not support them (🏗, 🚀).

### Changed
- Enhanced the `specialist` skill (Design Reviewer) with explicit warnings about emoji rendering and sequence standards.

## [0.5.0-alpha] - 2026-04-10

### Added
- Established `STYLE_GUIDE.md` mandating "medium dark" skin tone (🏾) for all emojis.
- Integrated `markdownlint` configuration (.markdownlint.json) for consistent documentation quality.
- Added VS Code workspace settings (.vscode/settings.json) to automate formatting on save and paste.

### Changed
- Enhanced the `specialist` skill (Design Reviewer) to explicitly enforce project style rules.

## [0.4.1-alpha] - 2026-04-10

### Changed
- Aligned project branding to "Gemini Coder Toolkit" across all documentation and configuration files.
- Updated `CONTRIBUTING.md` with Yarn Berry setup instructions and new development workflows.
- Polished `README.md` with updated build and test commands.

## [0.4.0-alpha] - 2026-04-10

### Added
- Mandatory `/specialist` review pass to the release workflow to identify risks before release.
- User interview stage to the release process for informed decision-making based on review findings.

### Changed
- Updated documentation for the `release` skill to include new quality gates.

## [0.3.0-alpha] - 2026-04-10

### Added
- New `/release` skill to automate versioning, changelog, and git workflow.
- New `/specialist` skill for delegated expert reviews across 7 domains.
- Automated testing suite for skill validation.
- Version recommendation logic based on git history.

### Changed
- Migrated repository to Yarn Berry (v4.13.0) for improved package management.
- Updated global preferences to prioritize Yarn.

## [0.2.0-alpha] - 2026-04-10

### Added
- Created the new `specialist` skill: a router that delegates code, architecture, security, design, documentation, testing, and devops reviews to specialized sub-agent personas.
- Added 7 specialized reviewer personas in `skills/specialist/references/`.

## [0.1.0-alpha] - 2026-04-10

### Added
- Initial extraction of legacy skills into uncompressed source folders (`skills/`).
  - `finish-worktree`
  - `import-profile`
  - `markdown-manager`
  - `start-worktree`
- Established new project structure with `skills/`, `dist/`, and `docs/`.
- Selected and added the GPL-3.0 LICENSE file.
- Created human-friendly documentation for all core skills in `docs/`.
