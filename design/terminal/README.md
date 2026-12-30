How the toolkit's command line tools look and speak in a terminal. It covers command output, errors, questions and status lines. It doesn't cover web pages.

You don't control much in a terminal: the font, colors, background and width all belong to the person using it. What's left is words, glyphs, order and restraint, so most of this system is rules. The colors and type here are only for drawing a terminal in a design.

## Content fundamentals
- State a fact, then the action: "stopped, resume it", "82% over cap", "1 needs you".
- Sentence case. No capitals for emphasis, no exclamation marks, no emoji.
- Never write *obviously, simply, just, of course* or *trivially*.
- A message starts with the tool's name: `spawn-tab: no such folder: ~/x`.
- An error names the value that was wrong and what would be right: `spawn-tab: --split takes right or down`. It goes to stderr.
- Quiet success is one line that says what changed: `browse: optional hooks already in ~/.claude/settings.json`.
- A question says what happens for each answer, and shows the default in brackets.

## Color roles
Print the ANSI code, not a hex value, so the person's palette decides the shade.

| Role | ANSI | Means |
| --- | --- | --- |
| `ink` | default | Almost everything |
| `muted` | 90 | Prompts, separators, the unused part of a meter |
| `good` | 32 | Went well, or is on |
| `warn` | 33 | You may need to act |
| `bad` | 31 | Failed, stopped or out |
| `accent` | 36 | Something to follow or copy |

- Neutral at rest. `warn` and `bad` always come with the reason in words.
- Remove every color and the line must still make sense.

## Glyphs
Use only glyphs seen working in both iTerm and Rex.

| Glyph | Use |
| --- | --- |
| `━` `─` | Used and unused cells of a meter |
| `┃` `╋` | Elapsed time, alone and where use has reached it |
| `·` | Between facts on one row |
| `↻` | Resets at |
| `–` | Not known yet, and only if it will be |

Never use shade blocks (`░▒▓`): iTerm drew them solid.

## Layout
- Most important first. The right-hand end is the first thing a narrow terminal loses.
- Drop whole facts to fit the width. Never cut one in half.
- Leave out a fact this machine can't know, rather than print a dash forever.
- One fact per segment on a status line, one per line in output.
- No motion. A status line redraws about once a minute, so anything that should move looks stuck.

## Iconography and brand
No icons beyond the glyphs above, and no logo. Set the name in plain type.

## Using the components
Load `components/bundle.css`, React 18 and `components/bundle.js`, then use `window.Maker.<Component>`: `StatusLine`, `Meter` and `CommandSample`. They draw terminals in a design. The variables they read are in `tokens.json`, named `--<token>`. Put `data-theme="dark"` on any element to make that part dark.

## Not covered yet
Tables, long-running progress, multi-step prompts, and how output changes when it is piped rather than shown.

## Where this lives
The master copy is `design/terminal/` in the toolkit repo, and the design system page is updated from it. You can still edit the page: the next sync stops at your edit and treats it as a proposal. New ideas start on the UX flows canvas.
