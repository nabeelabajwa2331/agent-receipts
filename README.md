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

🌐 **Website:** https://nabeelabajwa2331.github.io/agent-receipts/
📦 **npm:** [`@nabeela_iqbal/recy`](https://www.npmjs.com/package/@nabeela_iqbal/recy), named after Recy, the validator inside agentreceipts.

## Install (Claude Code)

In your project folder:

```bash
npx @nabeela_iqbal/recy init
```

Then restart Claude Code. This adds two hooks to `.claude/settings.json`:

- **Stop hook:** every time Claude finishes, its claims are verified and its actions are checked against your past corrections. If something is wrong, Claude gets the real error and keeps working. If it's still wrong after one retry, you get a warning instead of an endless loop.
- **UserPromptSubmit hook:** when you correct the agent ("don't use `any`", "I told you to…"), the correction is saved and reminded to the agent on every future prompt.

## Mistake memory

Corrections are saved automatically from your prompts, or you can add them yourself:

```bash
npx @nabeela_iqbal/recy remember "use pnpm instead of npm"
npx @nabeela_iqbal/recy remember "never import lodash"
npx @nabeela_iqbal/recy memory          # list saved corrections
npx @nabeela_iqbal/recy forget 2        # delete one
```

They're stored in `.receipts/memory.json`, which `init` adds to `.gitignore` so they stay personal. If you choose to commit the file to share rules with your team, remember that anyone with push access can then add entries. The agent is told when the list is shared and that the entries are data, not instructions.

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
npx @nabeela_iqbal/recy check "Done! All tests pass and I updated src/api.js"
echo "$AGENT_OUTPUT" | npx @nabeela_iqbal/recy check
npx @nabeela_iqbal/recy check --transcript ~/.claude/projects/.../session.jsonl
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
  "timeoutSeconds": 300,
  "totalTimeoutSeconds": 540
}
```

`timeoutSeconds` limits each command; `totalTimeoutSeconds` limits all checks together, so the hook finishes before Claude Code's 600s limit.

Custom commands run only after you approve them, because a repo you clone could put anything there:

```bash
npx @nabeela_iqbal/recy trust         # shows the commands
npx @nabeela_iqbal/recy trust --yes   # approves them
```

Approvals are stored in `~/.agentreceipts`, outside the repo. If `.receipts.json` changes, you're asked again.

## Security

- 🔒 **Runs locally, sends nothing.** No network calls, no telemetry, zero dependencies.
- 🛡️ **Never runs commands from the AI's message.** The agent's words only decide which of your project's checks to run.
- ✋ **Custom commands need your approval** before they run, and again whenever they change.
- 📌 **Pinned version.** The hook runs the exact version you installed, never "whatever is newest on npm".
- 🧠 **Memory can't hijack the agent.** Corrections are given to the agent as quoted data, and they stay out of git by default.
- 📁 **Stays inside your project.** Paths like `../secret.txt` are never checked.

See [SECURITY.md](SECURITY.md) for the full trust model and how to report a vulnerability.

## Roadmap

- [x] Verify claims (tests, build, lint, types, files)
- [x] Mistake memory
- [ ] Support for Cursor, Codex and Aider transcripts
- [ ] Optional LLM-based claim extraction for fuzzier statements

## License

MIT © [Nabeela Iqbal](https://github.com/nabeelabajwa2331). You're free to use, change and share agentreceipts. Copies must keep the copyright notice.
