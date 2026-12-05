---
name: browse
description: Serve and view Claude artifacts (plans, reviews, goals, memory, pull-requests) in the browser with rendered markdown and live reload. Use this skill when the user says "/browse", "/view", "browse my artifacts", "browse my plans", "view my reviews", "open my goals", or wants to preview any file or directory from ~/.claude or ~/project-plans or ~/pr-reviews in a local web server. Also trigger when the user wants to serve a local directory or file for quick browser viewing.
---

# /browse — Browse Claude Artifacts in the Browser

This skill lets the user pick an artifact from their Claude ecosystem and view it in the browser as **rendered markdown** with **live reload** (changes on disk update the preview automatically).

Every script path below uses `${CLAUDE_SKILL_DIR}`, which Claude Code expands to this skill's own folder, wherever it was installed.

## Server Script

The markdown preview server lives at `${CLAUDE_SKILL_DIR}/serve-md.mjs`. It:
- Renders `.md` files with Tailwind 3 + `@tailwindcss/typography`: sticky header with breadcrumbs, "On this page" sidebar, code blocks with copy buttons, plan checklists as checkboxes, and `## Status:` lines as badges. A Light / System / Dark switch in the header, defaulting to System and remembered per browser
- Shows a card index when serving a directory: title, status badge and last-updated per file, grouped by folder, filterable (press `/`)
- Pushes live reload via Server-Sent Events — any saved `.md` change refreshes the browser
- No npm install — runs with plain `node`; Tailwind loads from its Play CDN, so pages render unstyled offline
- Shows markdown as text first: raw HTML in a document renders as literal text, and links keep only `http`, `https`, `mailto` and relative targets. A plan can quote a hostile issue body, and a script on the preview port could read every served file
- Serves `.html`/`.htm` files as-is, in a folder or as the single target, with `Content-Security-Policy: sandbox allow-scripts`. The page's own scripts run, but the sandbox gives it an opaque origin, so they cannot fetch or read the other files the server serves. Not listed in the card index; reach one by its URL

## Artifact Sources

Scan these locations for servable artifacts:

| Location | Label |
|---|---|
| `~/project-plans/` | Project Plans (each subdirectory is one artifact) |
| `~/pr-reviews/` | PR Reviews (each subdirectory is one artifact) |
| `~/.claude/goals/` | Goals |
| `~/.claude/memory/` | Memory |
| `~/.claude/plans/` | Plans |
| `~/.claude/pull-requests/` | Pull Requests |
| `~/.claude/guides/` | Guides |
| `~/.claude/skills/` | Skills |

Only include locations that actually exist and contain files. If none do (a fresh install), skip the list and ask the user which folder to serve.

## Workflow

### Step 1: Determine what to serve

If the user specified a **specific file or directory** (e.g. `/browse ~/project-plans/sapphire`), skip discovery and go straight to Step 2 with that path.

Otherwise, list the servable artifacts by scanning the locations above. For directories that contain subdirectories (like `~/project-plans/`), list each subdirectory as a separate option. For flat directories (like `~/.claude/goals/`), list the directory itself as one option.

Present a numbered list like:

```
What would you like to browse?

1. Project Plans / sapphire
2. Project Plans / sapphire-jsonb-refactor
3. PR Reviews / sapphire
4. Goals
5. Memory
6. Plans
7. Pull Requests
8. Skills
```

Ask the user to pick a number.

### Step 2: Ensure a server for that path

```bash
node "${CLAUDE_SKILL_DIR}/browse-ctl.mjs" ensure <path> --open
```

`<path>` can be a folder or a single `.md` file. The command:
- reuses a live server whose folder is `<path>` or contains it, if it's shared or this session's, and prints a deep link into it
- otherwise starts one, owned by this Claude session. A file gets its folder served, with the link pointing at the file
- restarts that server, on the same port and with the same owner, if it runs older code than the skill files on disk. Node never reloads a loaded module, so without this an update (a renderer fix, say) wouldn't show until the server was stopped by hand. Open tabs reconnect and reload by themselves
- leaves every other browse server running
- opens the browser only if it started a new server. When it prints `(already running)` or `(restarted: code changed)` and the user wants to see it, run `open '<url>'`

It prints the URL, followed by `(started)`, `(already running)` or `(restarted: code changed)`. An older server that won't exit is reused with a warning on stderr. The host is `plans.localhost` once `/etc/hosts` maps it (see **Vanity URL**), and `localhost` until then.

### Step 2b: Offer it as the autostart folder (once)

When you served a folder, not a single file, check what the session-start hook would serve:

```bash
node "${CLAUDE_SKILL_DIR}/browse-ctl.mjs" autostart
```

If it prints `not set` and `~/project-plans` doesn't exist, the hook has nothing to serve. Ask once whether to serve this folder at every session start. Only on yes, run:

```bash
node "${CLAUDE_SKILL_DIR}/browse-ctl.mjs" autostart <folder>
```

It refuses a folder that doesn't exist, the home folder and `/`. Don't ask again in the same conversation, and don't ask when an autostart folder is already set.

### Step 3: Stand by

Tell the user:

> Serving at **<url>** with live reload. Edit any `.md` file and the browser updates automatically. Say **done** when you're finished and I'll stop the server.

### Step 4: Tear down

When the user says "done" (or any clear signal they're finished), stop this session's servers:

```bash
node "${CLAUDE_SKILL_DIR}/browse-ctl.mjs" stop --mine
```

This stops only servers this session started. Other sessions' servers and the shared `~/project-plans` autostart keep running. To stop one specifically, use `stop --port <port>`; `stop --all` stops every registered server. Confirm what was stopped from its output.

Ownership is keyed on `CLAUDE_CODE_SESSION_ID`, which survives `/compact` and `--resume` but changes on `/clear`. If it says `nothing to stop` but you started a server earlier in this conversation (for example before a `/clear`), run `list` and stop that one with `--port`. A server that ignores SIGTERM is reported as `did not exit`, keeps its entry, and exits 1.

## Notes

- Styling is Tailwind utility classes only — no inline CSS. Components (badge, code block, table, checkbox) are small functions near the top of `serve-md.mjs`.
- Live reload works via Server-Sent Events — no browser extensions needed.
- Directory mode shows a card-based index of all `.md` files with click-through to rendered previews.
- If `node` is not available, fall back to `yarn dlx serve` for raw file serving.
- Ports come from 3200–3220, first free wins (`BROWSE_PORT_MIN`/`BROWSE_PORT_MAX` override the range). A port anything answers on, over 127.0.0.1 or ::1, is skipped and never killed. Servers bind to 127.0.0.1 only. Each server logs to `~/.claude/state/browse/<port>.log`.
- **Registry:** each live server has an entry, `~/.claude/state/browse/<port>.json` (directory mode 0700), with its pid, port, path, owner and start time. `browse-ctl.mjs list` shows them. An entry is pruned when its pid is gone or isn't a browse server, or its port answers as something else. One that is merely slow to answer is kept. `ensure` holds `~/.claude/state/browse/.lock` while it runs, so parallel sessions don't start duplicates.
- `GET /__health` returns `{"path", "pid", "code"}` as JSON. `browse-ctl.mjs` checks path and pid against an entry before trusting or signalling it. `code` is a fingerprint of `serve-md.mjs` and `registry.mjs` taken at startup (`codeVersion()` in `registry.mjs`). A server that reports a different one, or none, is running older code.
- Every request whose `Host` isn't `localhost`, `127.0.0.1` or `BROWSE_HOST` gets a 403, `/__health` and `/__sse` included. That stops DNS rebinding: a web page that re-resolves its own name to 127.0.0.1 still sends its own name as the Host.

## Autostart

A `SessionStart` hook (matcher `startup`) runs, with output discarded so it costs no context:

```bash
ensure-server.sh --open >/dev/null 2>&1
```

With no folder argument, `ensure-server.sh` serves the autostart folder (`browse-ctl.mjs autostart`, saved in `~/.claude/state/browse/autostart`), else `~/project-plans` if it exists, else nothing. It always exits 0, so a missing folder never shows a hook error, and it appends the reason to `~/.claude/state/browse/autostart.log`. It skips `--open` over SSH and on Linux without a display. `/clear`, `/compact` and resumed sessions don't trigger it. Its servers are owned by `shared`, so `stop --mine` never stops them.

There are two ways to install the hook. **Pick one.**

- **The `hot-reload-preview` plugin**, from the `orchx-maker-toolkit` marketplace. It holds only the hook and depends on `orchx-maker`, which brings this skill. Enabling it runs code from the marketplace's source at every session start, without asking. Install the marketplace from a tag rather than `main` if you don't want each new push to run unreviewed on your machine.
- **`mise run install:claude-global browse`**, in the toolkit repo, for a symlinked install. It asks whether to add the hook from `install/hooks.json` (`--with-hooks` or `--no-hooks` answer up front), creates `~/project-plans` and `~/pr-reviews`, and `uninstall:claude-global browse` removes it. Re-run it to replace an older hook that passed `~/project-plans`; the old one still works.

Both installs together load this skill twice and run the hook twice. The second run finds the first server and reuses it, so you still get one server and one tab, but there's no reason to keep both.

## Vanity URL

`/etc/hosts` maps a name to an address, never a port, so the URL keeps its port (`:3200` for the autostart). Removing the port would need a reverse proxy on port 80.

Use `plans.localhost`, not `.local` or `.test`:
- `.local` names go through a multicast-DNS (Bonjour) lookup first on macOS, which can stall for seconds.
- Browsers treat `*.localhost` as a secure context, and the code blocks' Copy button needs one for clipboard access.

Add it outside the `/patch-my-hosts` managed block so hosts syncs keep it:

```bash
echo "127.0.0.1 plans.localhost   # /browse preview server" | sudo tee -a /etc/hosts
sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder
```

`tee -a` adds the line at the end of the file. `/patch-my-hosts` puts its block at the end too, so if that block is already there, move the line above its `BEGIN` marker.

## Tests

```bash
node --test "${CLAUDE_SKILL_DIR}"/test/'*.test.mjs'
```

Built-in `node:test`, so there's still nothing to install. Pass the glob, not the folder: Node 24 treats `test/` as a single file and fails. In this repo, `mise run test:claude` runs them too. About 3 seconds.

| File | Covers |
|---|---|
| `render.test.mjs` | Markdown renderer (including raw HTML and unsafe link targets), page shell, theme script (every OS-setting × saved-choice combination, run in a stub DOM) |
| `server.test.mjs` | `/__health` (including the code fingerprint), the Host check, index and sub-index links, breadcrumbs, 404, path traversal, SSE live reload |
| `registry.test.mjs` | The server writes its registry entry on listen and removes it on exit, never removing a newer server's |
| `ctl.test.mjs` | `ensure` reuse by owner, restarting a server on older code (and reusing one that won't stop), deep links and URL escaping, port scan, foreign holders on every loopback address, the lock; pruning only stale entries; `list`; `stop --mine/--port/--all`, and a server that won't exit; `autostart` and `ensure --autostart` |
| `ensure-server.test.mjs` | The wrapper: shared ownership, reuse, parallel servers, the no-folder hook mode and its log, `~` expansion, the OS guard, finding node, dropping `--open` when headless, and the `SessionStart` hook (only when `~/.claude/settings.json` has one) |
| `tailwind.test.mjs` | Compiles every class with a real Tailwind 3.4. The Play CDN skips a class it can't build without any error, so this is the only check that would catch one. Skipped unless `TAILWIND_DIR` (default: `cami-ritv`) has `tailwindcss` installed |

Every test uses its own registry (`BROWSE_STATE_DIR` or a temp `HOME`) and a port range away from 3200, and `stop` only signals servers in its own registry, so running tests never touches the real `plans.localhost` server.
