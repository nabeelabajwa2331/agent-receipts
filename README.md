# agentreceipts 🧾

**Your AI coding agent says "All tests pass ✅". Does it, though?**

agentreceipts makes AI coding agents like Claude Code prove what they say. It is built around **Recy**, a small validator that checks the agent's work before the agent is allowed to call it done.

## What it does

1. **Checks the agent's claims.** When the agent says *tests pass*, *build succeeds*, *lint is clean* or *I updated `src/app.js`*, Recy runs the real checks. If a claim is false, the agent is sent back to fix it.
2. **Remembers your corrections.** Tell it "use pnpm instead of npm" once. If the agent makes the same mistake later, it gets caught.

```
agentreceipts: 0 verified, 1 false, 0 unverified
❌ "All tests pass"
   `npm run --silent test` failed:
   FAIL auth.test.js: expected 200, got 401
   (the agent never ran a command for this before claiming it)
🔁 Repeated mistake: you were told "use pnpm instead of npm", but your Bash call used `npm` instead of `pnpm`.
```

## What gets checked

| Claim | How it's verified |
|---|---|
| "tests pass" | runs your tests |
| "build succeeds" | runs your build |
| "lint is clean" | runs your linter |
| "no type errors" | runs the type checker |
| "I updated `file.js`" | the file exists **and** has changes |

## Built to be safe

- 🔒 Runs locally on your machine and sends nothing anywhere.
- 🛡️ Never runs commands taken from the AI's message.
- ✋ Custom commands need your approval before they run.
- 🧠 Saved corrections can't be used to hijack the agent.

See [SECURITY.md](SECURITY.md) for the full trust model and how to report a vulnerability.

## Status

Install instructions and the website are coming soon.

## License

MIT © [Nabeela Iqbal](https://github.com/nabeelabajwa2331)
