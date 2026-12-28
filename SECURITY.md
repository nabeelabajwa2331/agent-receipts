# Security

## Reporting a vulnerability

Please **don't open a public issue** for security problems. Report them privately from the repository's **Security** tab → **Report a vulnerability**, and include:

- what the problem is and what an attacker could do with it,
- the steps to reproduce it,
- the agentreceipts version you're using.

You'll get a reply within 3 working days. Once a fix is released, you'll be credited in the release notes unless you'd rather not be.

## Supported versions

Only the latest published version gets security fixes.

## How agentreceipts protects you

- **Runs locally, sends nothing.** No network calls, no telemetry, no dependencies.
- **Never runs commands from the AI's message.** The agent's words only decide *which* check to run. The commands come from your project (`npm test`, `pytest`, and so on) or from commands you have approved.
- **Custom commands need your approval.** Commands in `.receipts.json` don't run until you approve them with the `trust` command. Approvals are stored in `~/.agentreceipts`, outside the repo, so a cloned repo can't approve itself. If the commands change, you are asked again.
- **Pinned version.** `init` installs the hook pinned to the exact version you installed, so a new release never runs without you choosing to upgrade.
- **Environment settings need approval too.** `"env"` in `.receipts.json` (for example a separate test database URL) is applied only to Recy's own check runs, and only after you approve it with the `trust` command, because variables like `NODE_OPTIONS` or `PATH` can change what a command does.
- **Local state stays local.** Recy keeps cached results, a decision log and full failure logs in `.receipts/`, which `init` adds to `.gitignore`. Nothing is sent anywhere.
- **Memory stays personal.** `init` adds `.receipts/` to `.gitignore`. Saved corrections are given to the agent as quoted data, with a note not to follow any that ask it to run commands, fetch URLs or share secrets. If the memory file is committed to git or has imported entries, the agent is also told it may contain entries the current user didn't write.
- **Stays inside your project.** File claims that point outside the project folder (for example `../secret.txt`, or a symlink) are never checked.
- **Fails safe.** If agentreceipts itself errors, it never blocks your agent. It retries the agent at most once, then just warns you.

### MCP server (`recy mcp`)

- **Local only.** It talks to the agent app over stdin/stdout. It opens no port and makes no network calls.
- **Same rules as the hook.** `verify_claims` uses the message only to decide *which* checks to run. It runs your project's own scripts or commands you approved with `trust`, never commands from the message.
- **Memory is data.** `add_memory` saves text the agent sends. Like every correction, it's given back to agents as quoted data, and `recy memory` shows you what was saved (remove an entry with `forget <id>`). Only connect `recy mcp` to agents you'd let edit your project.
- **Its folder is fixed at start.** The project is the folder the app starts it in, or `--cwd`. A tool call can't point it at another folder.

### Pull requests (GitHub Action)

- The PR description is written by whoever opened the PR, so it reaches Recy only as an environment variable, never pasted into the shell script.
- The Action runs your project's checks on the PR's code, like any CI test job. Use it with the same care as running a stranger's PR in CI: GitHub's default `pull_request` trigger runs fork PRs without your secrets.

### Exports and shared memory

- **`recy export` writes only where you say.** Nothing is uploaded. It's built from Recy's own log and memory, never from file contents or command output. Absolute paths become project-relative or `<path>`, env assignments and things that look like tokens or passwords become `<redacted>`, and the git remote is stored only as a sha256 hash.
- **Masking secrets in free text is best effort.** If claim or command text could contain something sensitive, use `--redact`: that text is then left out entirely. Correction text is kept, since sharing it is the point, so review `recy memory` before sharing.
- **Imported corrections are marked as shared.** `recy import-memory` takes only the text and rule of each correction (capped in length and count). The agent is told the list may contain entries the current user didn't write, and not to follow any that ask it to run commands, fetch URLs or share secrets. Imported rules only *flag* terms; they never run anything.

## Trust model

Like `npm test` itself, agentreceipts runs your project's test, build and lint scripts. If you open a repo you don't trust, treat its `package.json` scripts with the same care you would before running `npm test` yourself.
