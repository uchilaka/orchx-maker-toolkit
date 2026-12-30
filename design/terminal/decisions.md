# Decisions

A digest of what we decided and why. Each reason is written to stand on its own, because the links open the maintainer's private [UX flows canvas](https://claude.ai/artifact/8uTFXcLhkPdRcHkrfshAPj), which holds the screenshots and the options that lost. Add a row in the pull request that ships the approved proposal. Change one only when the decision changes.

## Terminal

| Rule | Because | Decided |
| --- | --- | --- |
| A meter shows something its number doesn't | The percentage already says how much is used. A tick for elapsed time says whether you'll run out. | [Progress bar](https://claude.ai/artifact/8uTFXcLhkPdRcHkrfshAPj#artboard-ProgressBar), 2026-12-29 |
| Rules, never shade blocks | iTerm drew `░` as a solid band, so 1% looked full. | [Status line](https://claude.ai/artifact/8uTFXcLhkPdRcHkrfshAPj#artboard-Main), 2026-12-29 |
| Any use at all is visible | 7% used, 7% of the way in, hid behind the tick and looked like nothing. A cross now joins them. | [In use](https://claude.ai/artifact/8uTFXcLhkPdRcHkrfshAPj#artboard-Feature), 2026-12-29 |
| Neutral at rest; color comes with a reason | A line that is always colored stops being read. | [What the line says](https://claude.ai/artifact/8uTFXcLhkPdRcHkrfshAPj#artboard-States), 2026-12-29 |
| Drop whole facts, never half of one | The old line was 78 characters, and 80 columns show 76. | [Fit the terminal](https://claude.ai/artifact/8uTFXcLhkPdRcHkrfshAPj#artboard-Fit), 2026-12-29 |
| News expires, requests don't | "86 PRs" stayed long after they were merged. Results show for 12 hours; a question stays until it is answered. | [In use](https://claude.ai/artifact/8uTFXcLhkPdRcHkrfshAPj#artboard-Feature), 2026-12-29 |

## Still open

- **When does a standing request stop being a warning?** "30 need you" is always yellow, which breaks the neutral-at-rest rule.
- **Is heavy against light enough in iTerm?** The two weights look closer there than in Rex.
- **Does the tick explain itself?** If not, the plain rule is the fallback.

## Checked in

iTerm2 and Rex on macOS, 2026-12-29. A glyph that hasn't been seen in both is not approved.
