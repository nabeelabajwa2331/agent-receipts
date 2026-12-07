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
- **Memory stays personal.** `init` adds `.receipts/` to `.gitignore`. Saved corrections are given to the agent as quoted data, with a note not to follow any that ask it to run commands, fetch URLs or share secrets.
- **Stays inside your project.** File claims that point outside the project folder (for example `../secret.txt`, or a symlink) are never checked.
- **Fails safe.** If agentreceipts itself errors, it never blocks your agent. It retries the agent at most once, then just warns you.

## Trust model

Like `npm test` itself, agentreceipts runs your project's test, build and lint scripts. If you open a repo you don't trust, treat its `package.json` scripts with the same care you would before running `npm test` yourself.
