# Recy accuracy evaluation

```bash
node eval/run-eval.mjs
```

It measures two things:

1. **Claim detection:** does Recy find claims like "tests pass" or "I updated src/api.js" in an agent's message, and ignore everything else? Reported as precision (flagged claims that were real) and recall (real claims that were found).
2. **Verdicts:** once a claim is found, is the true/false verdict right? This runs real commands in a temporary project.

## The test sets

| File | Written by | What it's good for |
|---|---|---|
| `claims-cases.json` | the maintainers, while building Recy | Development. The rules are tuned on it, so its score is optimistic. |
| `claims-holdout.json` | the maintainers, before tuning | A check against overfitting. Its two original misses were studied while improving recall, so it's no longer fully independent. |
| `claims-independent.json` | **someone who hasn't read the code** | The honest number. Reported separately, and never used to tune the rules. |

## Contributing to `claims-independent.json`

This is the most useful help for Recy's accuracy. Please:

- **Write your sentences before looking at how Recy detects claims.** Sentences written without knowing its rules are the honest test. Write the way coding agents (Claude Code, Cursor, Codex) actually end their turns.
- Mix **real claims** ("Done, all 54 tests pass", "Updated `src/auth.ts` and the build is green") with **non-claims** that look similar: hedges ("should pass once…"), questions, instructions, quotes, failures ("2 tests still fail"), other people's work ("the README says…").
- 20 to 50 sentences is plenty. Real messages you've seen from agents are the best source (remove anything private).

Each entry lists what Recy should find: `tests`, `build`, `lint`, `types`, or `file:<path>`. An empty list means "no claim here".

```json
[
  { "text": "Done! All 54 tests pass and the build is green.", "expect": ["tests", "build"] },
  { "text": "I updated src/auth.ts to refresh tokens.", "expect": ["file:src/auth.ts"] },
  { "text": "Tests should pass once you set DATABASE_URL.", "expect": [] }
]
```

Open a pull request with your file, or paste it into a GitHub issue. The maintainers won't change Recy's rules to fit these sentences; they're only used to measure.
