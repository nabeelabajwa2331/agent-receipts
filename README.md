# agentreceipts 🧾

**Your AI coding agent says "All tests pass ✅". Does it, though?**

`agentreceipts` does two things for AI coding agents like Claude Code:

1. **Checks their claims.** When the agent says *tests pass*, *build succeeds*, *lint is clean* or *I updated `src/app.js`*, it actually runs the checks. If a claim is false, the agent is sent back to fix it before it's allowed to stop.
2. **Remembers your corrections.** Tell it "use pnpm instead of npm" once. If the agent runs `npm install` again later, it gets caught.

```
agentreceipts: 0 verified, 1 false, 0 unverified
❌ "All tests pass"
   `npm run --silent test` failed:
   FAIL auth.test.js: expected 200, got 401
   (the agent never ran a command for this before claiming it)
🔁 Repeated mistake: you were told "use pnpm instead of npm", but your Bash call used `npm` instead of `pnpm`.
```

Zero dependencies. Works with Node and Python projects.

## Install (Claude Code)

In your project folder:

```bash
npx agentreceipts init
```

Then restart Claude Code. This adds two hooks to `.claude/settings.json`:

- **Stop hook:** every time Claude finishes, its claims are verified and its actions are checked against your past corrections. If something is wrong, Claude gets the real error and keeps working. If it's still wrong after one retry, you get a warning instead of an endless loop.
- **UserPromptSubmit hook:** when you correct the agent ("don't use `any`", "I told you to…"), the correction is saved and reminded to the agent on every future prompt.

## Mistake memory

Corrections are saved automatically from your prompts, or you can add them yourself:

```bash
npx agentreceipts remember "use pnpm instead of npm"
npx agentreceipts remember "never import lodash"
npx agentreceipts memory          # list saved corrections
npx agentreceipts forget 2        # delete one
```

They're stored in `.receipts/memory.json`. Commit that file to share the rules with your team, or add it to `.gitignore` to keep them personal.

Corrections the tool recognises and enforces:

| You say | It flags |
|---|---|
| "use pnpm instead of npm" | `npm` in commands or code |
| "instead of axios, use fetch" | `axios` |
| "don't use the \`any\` type" | `any` |
| "never import lodash" / "stop using console.log" | `lodash` / `console.log` |

Other corrections, like "I told you to keep the API stable", are saved and reminded to the agent, but they can't be checked automatically.

## Use with any agent (CLI)

```bash
npx agentreceipts check "Done! All tests pass and I updated src/api.js"
echo "$AGENT_OUTPUT" | npx agentreceipts check
npx agentreceipts check --transcript ~/.claude/projects/.../session.jsonl
```

The exit code is `1` when a claim is false, so you can use it in CI or scripts.

## What gets checked

| Claim | How it's verified |
|---|---|
| "tests pass" | `npm test` / `pytest` |
| "build succeeds" | `npm run build` |
| "lint is clean" | `npm run lint` |
| "no type errors" | `npm run typecheck` or `tsc --noEmit` |
| "I updated `file.js`" | the file exists **and** has changes in git |

Hedged statements ("tests *should* pass once…") are ignored. It also points out when the agent **never ran** the relevant command before claiming success.

## Configuration

Optional `.receipts.json` in your project root:

```json
{
  "commands": {
    "tests": "pnpm vitest run",
    "build": "make build"
  },
  "timeoutSeconds": 300
}
```

## Roadmap

- [x] Verify claims (tests, build, lint, types, files)
- [x] Mistake memory
- [ ] Support for Cursor, Codex and Aider transcripts
- [ ] Optional LLM-based claim extraction for fuzzier statements

## License

MIT © Nabeela Iqbal
