# Contributing to OrchX Maker Toolkit

We'd love to accept your patches and contributions to this project!

## 🚀 Getting Started

1.  **Fork the repository** on GitHub.
2.  **Clone your fork** locally:
    ```bash
    git clone https://github.com/uchilaka/orchx-maker-toolkit.git
    ```
3.  **Install tooling**:
    ```bash
    mise run bundle   # Homebrew dependencies, including gemini-cli and gitleaks
    mise install      # pinned tools, extensions, and the shared git hooks
    ```

## 🛠 Development Workflow

1.  **Create a new branch** for your feature or fix.
2.  **Make your changes** in the `.gemini/skills/` directory.
3.  **Run the test suite** to ensure your skills are valid:
    ```bash
    mise run test
    ```
4.  **Commit your changes** using semantic commit messages (e.g., `feat:`, `fix:`, `docs:`).
5.  **Push your branch** and open a Pull Request.
6.  **Request a Claude review** (optional) by commenting `@claude review` on the PR. Reviews never run automatically; see [docs/claude-github-actions.md](docs/claude-github-actions.md).

## 🧩 Adding a Skill

The toolkit targets Claude Code by default. Every new skill answers these placement
questions before any files are written. Agents working in this repo must ask the
maintainer, not assume.

1.  **Which harness: Claude, Gemini, or both?** This decides where the source lives:

    | Harness          | Source                    | Packaged in `dist/` |
    | ---------------- | ------------------------- | ------------------- |
    | Claude (default) | `.claude/skills/<name>/`  | No                  |
    | Gemini           | `.gemini/skills/<name>/`  | Yes                 |
    | Both             | `.gemini/skills/<name>/`  | Yes — `mise run mount:claude` exposes it to Claude Code |

    A Claude skill in `.claude/skills/` also needs a `!.claude/skills/<name>` line in
    `.gitignore`, which ignores everything else in that directory, and an entry in
    `plugins[0].skills` in `.claude-plugin/marketplace.json`. Without that entry the
    skill validates but never ships in the plugin.
2.  **User-level or repo?** A personal skill lives in `~/.claude/skills/<name>/` (or the
    Gemini equivalent) and never enters this repo. A repo skill gets a `docs/<name>.md`
    page and a row in the README's skills table.
3.  **For a repo skill: mountable or repo-specific?**
    - **Mountable** — globally mounted: symlinked from this checkout into the user's
      harness skill directory, so edits here go live in every session on the machine:
      ```bash
      ln -s "$PWD/.claude/skills/<name>" ~/.claude/skills/<name>   # Claude
      gemini skills link ./.gemini/skills                           # Gemini
      ```
      A mountable skill runs from whatever repo the session is in, so it must not use
      paths relative to this repo. Reference its own files relative to the skill
      directory.
    - **Repo-specific** — not globally mounted. It is used in sessions opened inside
      this repo, or (for Gemini) by installing it from `dist/`.

    This is separate from `mise run mount:claude`, which symlinks every Gemini skill
    into this repo's `.claude/skills/` for testing.

Record the answers to questions 1 and 3 in the skill's `docs/<name>.md` under an
`## Installation` heading, including the symlink command when it is mountable.

## 🔌 Developing with the Plugin

The repo is its own Claude Code marketplace, `orchx-maker-toolkit`, defined in
`.claude-plugin/marketplace.json`. It holds four plugins, all sourced from the repo root:

- `orchx-maker` ships the skills named in its `skills` array, and nothing else in
  `.claude/skills/`.
- `check-mermaid-artifact` ships that one skill, so it can be installed on its own.
- `hot-reload-preview` ships only `browse`'s `SessionStart` autostart hook. It depends on
  `orchx-maker`.
- `openv` ships that skill along with its secrets guard hook.

After changing a plugin entry or a skill that ships, validate both the plugins and the
marketplace entries:
```bash
mise run build:claude   # tolerates only the CLAUDE.md-at-plugin-root warning
mise run test:claude    # includes scripts/marketplace.test.cjs
```

Install from one of two sources. The commands below install `orchx-maker`. The other
plugins install the same way, by name.

- **Local checkout**: for development. `claude plugin list` shows
  `Read from: <checkout>`, so edits take effect without reinstalling. The plugin follows
  whatever branch that checkout is on. If you've installed `hot-reload-preview`, its hook
  runs code from that branch at every session start.
  ```bash
  claude plugin marketplace add /path/to/orchx-maker-toolkit
  claude plugin install orchx-maker@orchx-maker-toolkit
  ```
- **GitHub**: the published plugin. The marketplace is cloned over SSH and follows the
  default branch. Refresh it after a merge with
  `claude plugin marketplace update orchx-maker-toolkit`.
  ```bash
  claude plugin marketplace add uchilaka/orchx-maker-toolkit
  claude plugin install orchx-maker@orchx-maker-toolkit
  ```

To switch sources, run `claude plugin marketplace remove orchx-maker-toolkit`, which
also uninstalls every plugin from it. Then add the other source and install again.
Plugin changes load only in new sessions, not in ones already running.

Sessions opened in this repo also load the same skills from `.claude/skills/`. So with
the plugin installed, each skill appears twice: plain, and as `<plugin>:<name>`. Turn the
plugin off for this repo only, repeating the command for each plugin you've installed:
```bash
claude plugin disable orchx-maker@orchx-maker-toolkit --scope local
```
This writes `"enabledPlugins": {"orchx-maker@orchx-maker-toolkit": false}` to
`.claude/settings.local.json`. The repo's `.gitignore` does not cover that file, so make
sure your global gitignore does, and never commit it. Don't use `--scope project`: it
writes to the committed `.claude/settings.json` and turns the plugin off for everyone.

The plugins and `mise run install:claude-global` (see `CLAUDE.md`) are alternatives. Use
the plugins to test what users install. Use `install:claude-global` for skills no plugin
ships yet, such as `pr-review` or `link-refs-guard`. Don't do both for the same skill: a
global symlink plus the plugin gives you two copies in every project.

## ⚖️ License

By contributing, you agree that your contributions will be licensed under the project's **GPL-3.0** license.
