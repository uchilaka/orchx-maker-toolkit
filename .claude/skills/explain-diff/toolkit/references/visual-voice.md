# The voice on the page, with a bias toward visuals

When the `pro-voice` skill and a profile in `~/.claude/voice/` are present, they own the voice: the overlay's Step 2 loads both before anything is written. Without them, upstream's per-mode voice rules in `references/output-formats.md` own it. Either way, this file covers only how that voice turns into a page that explains a diff. <!-- publish-prep: allow portability — optional evidence source, skipped when absent -->

## The cell

Pick it before writing, and say which one you picked in the final reply (not on the page):

- **Perspective:** the user's own change (they authored the PR or the commits) → direct and unhedged. Someone else's → blameless and curious. Describe what the code does and why the author likely chose it, and never grade it.
- **Reader distance:** default to **newcomer**, someone smart who hasn't read this diff. That's the reader a quiz is for. Switch to peer only when the user says the reader knows the area.

## The picture comes before the paragraph

Each idea gets one picture, and the prose underneath annotates it instead of retelling it. Choose the diagram from what the change has:

| The change has…                                            | Draw                                     | Where            |
| ---------------------------------------------------------- | ---------------------------------------- | ---------------- |
| behaviour that differs before and after                    | before/after pair (`.pair`)              | `#why`           |
| a decision or branching rule                               | flowchart                                | `#how`           |
| something crossing components (request, hook, job, webhook) | sequence diagram                         | `#how`           |
| a status or lifecycle                                      | state diagram                            | `#how` or a card |
| 2+ services, packages or hosts                             | flowchart of who talks to whom           | `#how`           |
| a data shape change (schema, payload, config)              | before/after excerpt in a `.hunk`        | its card         |
| an abstract concept with no mechanism to draw              | an analogy from ordinary life, one short paragraph | next to the term |

- `#how` always has a diagram. The checker enforces it.
- Use mermaid (`<pre class="mermaid">`, with `<` written as `&lt;`) by default. Use inline SVG only when mermaid can't show it (a timeline to scale, a layout), and take every SVG color from the page's tokens, so it follows the light/dark switch.
- Draw from the real mechanism: names from the code, real exit codes, real file names. A box labelled "Process data" is noise.
- Keep a diagram to about 9 nodes. If it needs more, split it into two ideas.

## Prose rules on the page

- **The first sentence answers the question.** The hero's `.answer` says what changed and what it's for, in words a newcomer recognises. The mechanism comes second, and history last or not at all.
- **Define a term in one clause where it's first used,** and add it to `#terms`.
- **Show the path, capped at one clause:** "Took me a second read too:" is enough.
- **Claims carry their evidence:** a ticket, a review finding, an error message, a test name. "This fixes a bug" isn't enough. Say which input broke what.
- **Banned words:** *obviously, simply, just, of course, trivially.*
- **One `<mark>` per card at most,** on the one thing to notice.
- **Excerpts, not dumps.** A `.hunk` is at most about 15 lines. Elide with `…` and name the hunk in `.at` (`@@ install/hooks.json @@`). Escape `<`, `>` and `&`. Never copy a secret value: write `<redacted>`.

## Organise by concern, not by file

A change card is one idea a reviewer would name ("Remove hooks before the link"), and it may touch several files. List the files in `.files`. Generated files (lockfiles, built archives, snapshots) get one line in Trade-offs or the hero chips, never a card.
