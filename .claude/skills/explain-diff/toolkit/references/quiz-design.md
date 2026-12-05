# Writing the quiz

The quiz checks whether the reader can reason about the change, not whether they
remember the page. A question someone could answer correctly without understanding
the change is a wasted question.

## How many, and of what

- **5 to 8 questions** for most diffs; 3 for a one-concern change. The checker allows 3
  to 10.
- **At least one per change card.** The checker enforces this: each card's id must be
  some question's `section`.
- **Mix the kinds.** No more than half the questions of one kind.

| `kind`    | Asks                                                       | Example prompt                                                      |
| --------- | ---------------------------------------------------------- | ------------------------------------------------------------------- |
| `predict` | what happens for a concrete input or state                | "The script is deleted. Which command still runs?"                  |
| `why`     | why this design over the obvious alternative               | "Why does the command start with `bash`?"                           |
| `apply`   | what the change does in a situation the page didn't walk through | "`settings.json` is invalid and you uninstall. What's left?"   |
| `locate`  | where a behaviour lives, by concern, not by line number    | "Which part decides that a cwd naming openv doesn't count?"         |
| `recall`  | a fact the rest depends on. At most one, and only if the other questions build on it | "Which exit code blocks a tool call?"    |

Prefer `predict` and `apply`: they test the mechanism. Lead with an easier question and
end with the hardest one.

## Options

- **3 or 4 options, exactly one correct**, and vary where the correct one sits. The
  checker refuses a quiz whose correct answer is in the same slot every time.
- **Distractors come from real misconceptions,** in this order of preference:
  1. the behaviour before the change (the reader who skimmed thinks nothing changed);
  2. the rejected alternative from the Trade-offs section;
  3. the bug a review found and this change fixed;
  4. a plausible over- or under-generalisation of the rule.
  Never an absurd option, and never "all of the above" or "none of the above".
- **Every option has a `why`, the wrong ones included.** A wrong option's `why` says
  what's true instead, in one or two sentences, without scolding. The page shows the
  chosen option's `why`, then the correct one's `why` with a link back to `section`.
- **Similar length and grammar.** The longest, most qualified option shouldn't be the
  correct one every time.
- **Backticks** in `prompt`, `text` and `why` become inline code. Nothing in the quiz
  data is parsed as HTML. Use the optional `code` field for a short block (≤ 8 lines) the
  question is about.

## Fairness

- Every question is answerable from the page. Its `section` points at where the answer
  is, and that section must actually contain it.
- No trivia: no line numbers, no counts of files, no author names, no dates.
- No trick wording, and no negatives in a prompt ("Which is NOT…") unless the negative
  is the point. If you use one, put it in bold.
- The voice rules apply to the quiz too. "Not quite." is the verdict for a wrong answer,
  and its `why` never implies the reader should have known.

## Shape

```json
{
  "questions": [
    {
      "id": "q-missing",
      "kind": "predict",
      "prompt": "The guard script has been deleted. Which command still runs?",
      "code": "optional short block",
      "options": [
        { "text": "…", "correct": false, "why": "…" },
        { "text": "…", "correct": true,  "why": "…" },
        { "text": "…", "correct": false, "why": "…" }
      ],
      "section": "how"
    }
  ]
}
```

`id` is lowercase letters, digits and hyphens, unique on the page. `section` is an
element id on the page: `why`, `how`, `tradeoffs`, or a change card's id.
