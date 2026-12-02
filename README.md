# agent-receipts 🧾

**Your AI coding agent says "All tests pass ✅". Does it, though?**

`agent-receipts` reads what your agent claims at the end of a task — *tests pass*, *build succeeds*, *lint is clean*, *I updated `src/app.js`* — and **actually checks it**. If a claim is false, the agent is sent back to fix it before it's allowed to stop.

```
agent-receipts: 0 verified, 1 false, 0 unverified
❌ "All tests pass"
   `npm run --silent test` failed:
   FAIL auth.test.js: expected 200, got 401
   (the agent never ran a command for this before claiming it)
```

Zero dependencies. Works with Node and Python projects.

## Install (Claude Code)

```bash
git clone https://github.com/<you>/agent-receipts
cd your-project
node /path/to/agent-receipts/bin/agent-receipts.js init
```

This adds a **Stop hook** to `.claude/settings.json`. Every time Claude finishes a turn:

1. Its final message is scanned for claims.
2. Each claim is verified (commands are run, files are checked against `git status`).
3. If anything is false, Claude gets the real error output and keeps working.
4. If it's still wrong after one retry, you get a warning instead of an endless loop.

## Use with any agent (CLI)

```bash
agent-receipts check "Done! All tests pass and I updated src/api.js"
echo "$AGENT_OUTPUT" | agent-receipts check
agent-receipts check --transcript ~/.claude/projects/.../session.jsonl
```

Exit code is `1` when a claim is false, so it drops straight into CI or scripts.

## What gets checked

| Claim | How it's verified |
|---|---|
| "tests pass" | `npm test` / `pytest` |
| "build succeeds" | `npm run build` |
| "lint is clean" | `npm run lint` |
| "no type errors" | `npm run typecheck` or `tsc --noEmit` |
| "I updated `file.js`" | file exists **and** has changes in git |

Hedged statements ("tests *should* pass once…") are ignored. It also flags when the agent **never ran** the relevant command before claiming success.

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

- [ ] Remember past corrections and warn when the agent repeats a mistake
- [ ] Support for Cursor, Codex, Aider transcripts
- [ ] Optional LLM-based claim extraction for fuzzier statements
- [ ] Publish to npm (`npx agent-receipts init`)

## License

MIT
