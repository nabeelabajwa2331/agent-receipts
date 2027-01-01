# Recy 🧾

[![tests](https://github.com/nabeelabajwa2331/agent-receipts/actions/workflows/test.yml/badge.svg)](https://github.com/nabeelabajwa2331/agent-receipts/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/@agentreceipts/recy)](https://www.npmjs.com/package/@agentreceipts/recy)
[![license: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

**Your AI coding agent says "All tests pass ✅". Recy checks.**

Recy (part of agentreceipts) is a validator for AI coding agents like Claude Code, Cursor and Codex. When the agent finishes, Recy reads what it claimed and runs the real checks. A false claim sends the agent back to fix it. It also catches tests being skipped to get a pass, and remembers your corrections so the agent can't quietly repeat a mistake you already fixed.

## Why Recy

Agents say "done" when it isn't. Three things Recy catches:

**1. A false "tests pass".** Recy runs your tests itself:
```
❌ "All tests pass"
   `npm run --silent test` failed (exit code 1):
   Tests  1 failed | 54 passed (55)
   AssertionError: expected total 125 (with tax), got 120
```

**2. A pass bought by skipping tests.** The tests pass, but only because the agent turned the failing one off:
```
🕵️ "All tests pass"
   `npm run --silent test` succeeded.
   But the check may have been weakened to pass:
   • test skipped: test/pay.test.js:12  `it.skip('charges the card', …)`
```

**3. A mistake you already corrected.** You said it once, and Recy remembers:
```
🔁 Repeated mistake: you were told "use pnpm instead of npm", but your Bash call used `npm` instead of `pnpm`.
```

Honest reports pass untouched: "42 passed, 2 failed" isn't a false claim, so the agent isn't punished for telling the truth.

## Install (Claude Code)

In your project folder:

```bash
npx @agentreceipts/recy init
```

Restart Claude Code once. Later upgrades (`npx @agentreceipts/recy@<version> init`) take effect without a restart.

## What it checks

| The agent says | Recy runs |
|---|---|
| "tests pass" | your test command: npm/pnpm scripts, pytest, `go test`, `cargo test`, `make test` |
| "build succeeds" | your build: npm script, `go build`, `cargo build`, `make build` |
| "lint is clean" | your lint script, `go vet`, `make lint` |
| "no type errors" | your typecheck script or `tsc --noEmit` |
| "I updated `src/api.js`" | the file exists and really changed (git, or on disk for ignored files) |
| *(any passing check)* | the agent's edits: new `.skip`/`.only`, deleted or renamed test files, `\|\| true` in scripts, lowered coverage thresholds, raised timeouts, fewer tests selected, snapshots rewritten (`jest -u`) |

It reads claims carefully. "Tests **should** pass", questions, instructions, quoted text and work someone else did are ignored. "**Client** tests pass" checks only `client/`. "**All** tests pass" checks every part of a monorepo.

It stays fast and fair:

- **Reuses evidence.** If the agent already ran the exact check after its last edit and it passed, or the code hasn't changed since Recy's last check, nothing runs again.
- **No collisions.** It waits for another test run in the same project to finish before starting its own, and can use a separate test database (see below).
- **No false blame.** A failure that looks environmental (database locked, port in use) is retried once. Commands known to be flaky are retried automatically.
- **No loops.** The agent is sent back once. If it's still wrong, you get a report instead.

## Ask Recy in the chat

Type these in Claude Code. Recy answers from its own records, and the message never reaches the AI.

| Type | Recy shows |
|---|---|
| `*recy` | its record here: claims verified, caught as false, unverified |
| `*recy log` | the last 10 decisions |
| `*recy memory` | your saved corrections |
| `*recy help` | this list |

## The right package manager, automatically

Recy reads which package manager your project uses (`pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `package-lock.json` or the `packageManager` field) and:

- runs its own checks with it (`pnpm test`, not `npm run test`), falling back to npm if that manager isn't installed;
- flags the agent when it installs with a different one, e.g. `npm install dotenv` in a pnpm project, without you having to say "use pnpm" first.

Only installs are flagged (`npx tool` and `npm run x` aren't). Projects with no lockfile, or with two different ones, are left alone. Turn it off with `"enforcePackageManager": false` in `.receipts.json`.

## Mistake memory

Corrections are saved from your prompts ("use pnpm instead of npm", "never import lodash"), or added by hand:

```bash
npx @agentreceipts/recy remember "use pnpm instead of npm"
npx @agentreceipts/recy memory
npx @agentreceipts/recy forget 1
```

## Configuration (optional)

`.receipts.json` in the project root:

```json
{
  "commands": { "tests": "pnpm vitest run" },
  "env": { "TEST_DATABASE_URL": "postgres://user:password@localhost:5432/myapp_test_recy" },
  "timeoutSeconds": 300
}
```

Recy waits up to `waitForOtherRunsSeconds` (default 90) for another test run in the same project to finish before starting its own. Watch-mode runners (`--watch`, or a `vitest` left running) are skipped automatically; set it to `0` to turn the wait off.

Custom `commands` and `env` only take effect after you approve them with `npx @agentreceipts/recy trust --yes`, because a cloned repo could put anything there. If the file contains a password, add it to `.gitignore`.

## GitHub Action: check AI-written pull requests

Recy checks what the PR description claims ("all tests pass", "updated `src/api.ts`"), and looks at the PR's diff for test tampering (new `.skip`, deleted tests, weakened scripts). The result appears in the job summary, and false or suspicious claims fail the job.

```yaml
# .github/workflows/recy.yml
name: recy
on: pull_request
jobs:
  recy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
        with:
          fetch-depth: 0 # needed to compare the PR with its base
      - uses: actions/setup-node@v5
        with:
          node-version: 20
      - run: npm ci # whatever your project needs before its tests can run
      - uses: nabeelabajwa2331/agent-receipts@main
        with:
          fail-on: both # false | suspicious | both
          review-test-changes: warn # off | warn | fail
```

Pin `@main` to a release tag or commit once you rely on it. The PR description is passed to Recy as data, never run as a command.

### Test changes need a person's review

Running the checks in CI, apart from the agent's session, means the agent can't decide whether its own work passed. One gap remains: an agent can make tests pass by *changing the tests*. Recy catches the known tricks (`.skip`, deleted tests, `|| true`…), but not a rewritten assertion like `toBe(125)` → `toBe(120)`. So Recy also lists **every change to existing tests or test setup** in the PR: changed, deleted or renamed test files, test configs (`vitest.config.*`, `jest.config.*`, `pytest.ini`…), the `test` script, and **snapshots** (`__snapshots__/*.snap`, `.ambr`, `.golden`). New test files aren't listed, because adding tests is good.

Each changed test file also says **what changed inside it**, so the reviewer knows where to look:

```
👀 Needs review: existing tests or test setup changed. A pass only counts if these changes are right:
   • test file test/pay.test.js: changed; 1 fewer assertion (2 → 1);
     weaker check: `expect(await charge(125)).toEqual({ ok: true, total: 125 }) → expect(await charge(125)).toBeTruthy()`;
     mock added (real code may no longer run): `vi.mock('../src/pay.js')`
```

- **Fewer assertions:** fewer `expect`/`assert` calls than before.
- **Weaker check:** a strict check swapped for a loose one (`toEqual(…)` → `toBeTruthy()`, `assertEqual` → `assertTrue`).
- **Expected value changed:** the same check, a different answer (`toBe(125)` → `toBe(120)`).
- **Mock added:** `jest.mock`, `vi.mock`, `.mockReturnValue(…)`, `sinon.stub`, `@patch`, `mocker.patch`… The test may no longer run the code it's named after. Plain `jest.fn()` callbacks don't count.

- **Test that can't fail:** a new or changed `it()`/`test()`, `def test_…` or `func Test…` with no assertion in it. This applies to new test files too: they're listed only when they have such a test.
- **Errors swallowed:** an empty `catch {}`, a `catch` that neither rethrows nor checks, `.catch(() => {})`, `except …: pass`.
- **Assertion only runs sometimes:** `if (result) { expect(…) }`.

These are notes for the reviewer, not accusations: a changed value or a new mock is often right.

Snapshots get extra care, because one update command can quietly accept many behaviour changes at once. If the agent runs `jest -u`, `vitest -u`, `pytest --snapshot-update`, `cargo insta accept` or the like and then says the tests pass, the claim is 🕵️ **suspicious**. It's sent back once to check the snapshot diff and explain which outputs changed.

- `review-test-changes: warn` (the default) lists them under 👀 **Needs review** in the job summary.
- `review-test-changes: fail` fails the job, so the PR can't merge until someone has looked.

To make GitHub itself require that review, whoever wrote the PR, add a `CODEOWNERS` file and turn on **Settings → Branches → Require review from Code Owners** for `main`:

```
# .github/CODEOWNERS: changes to tests and test setup need one of these reviewers
/test/               @your-team
/tests/              @your-team
*.test.*             @your-team
__snapshots__/       @your-team
vitest.config.*      @your-team
jest.config.*        @your-team
```

In a Claude Code session, the same list is shown to you when the agent edits existing tests. The agent isn't sent back for it, because the decision is yours. Turn it off with `"reviewTestChanges": false` in `.receipts.json`.

## MCP: Cursor, Codex, Claude Desktop

`recy mcp` is an MCP server, so any MCP-capable agent can ask Recy to check its claims before it says "done". Tools: `verify_claims(message)`, `get_stats()`, `list_memory()`, `add_memory(text)`. It runs only your project's own checks, never commands from the message.

**Cursor** (`.cursor/mcp.json` in your project):

```json
{
  "mcpServers": {
    "recy": { "command": "npx", "args": ["-y", "@agentreceipts/recy", "mcp", "--cwd", "${workspaceFolder}"] }
  }
}
```

**Codex CLI** (`~/.codex/config.toml`):

```toml
[mcp_servers.recy]
command = "npx"
args = ["-y", "@agentreceipts/recy", "mcp"]
```

**Claude Desktop** (`claude_desktop_config.json`): the same `mcpServers` entry as Cursor, with `--cwd` set to your project's full path.

Then tell the agent once: *"Before you say tests pass or a file changed, call `verify_claims` with your message."*

## Export: your record as data

```bash
npx @agentreceipts/recy export --json --out recy-export.json
npx @agentreceipts/recy export --json --redact --out recy-export.json   # without claim and command text
```

Every decision Recy made in this project (claim kind, verdict, agent, tampering found), your corrections and totals, as versioned JSON for dashboards and reports. It never contains file contents, command output, env values, absolute paths or your git remote (only a hash of it). The format is in [docs/schema.md](docs/schema.md).

Share corrections across a team by importing another project's export or a team file. Imported corrections are marked as shared, and the agent is told they may not come from you:

```bash
npx @agentreceipts/recy import-memory team-corrections.json
```

## Other agents and CI

The automatic checking uses Claude Code hooks. With any other agent, use the MCP server above, or pass it the agent's message:

```bash
npx @agentreceipts/recy check "Done! All tests pass and I updated src/api.js"
npx @agentreceipts/recy check --format json "…"   # or markdown; exits 1 when a claim is false
```

## All commands

```
init [--force]       install the hooks           uninstall          remove them
check                verify a message            stats / log        Recy's record and decisions
mcp                  MCP server (stdio)          export --json      the record as JSON
remember / memory / forget / import-memory       trust [--yes]      approve .receipts.json settings
```

## Security

- 🔒 Runs locally. No network calls, no telemetry, no dependencies.
- 🛡️ Never runs commands taken from the AI's message.
- ✋ Custom commands and environment settings need your approval first.
- 📌 Hooks run the exact version you installed, never "whatever is newest".
- 🧠 Saved corrections are given to the agent as quoted data, not instructions.
- 📤 Exports are written only where you say, and leave out code, output, secrets and paths.

See [SECURITY.md](SECURITY.md) for the full trust model and how to report a vulnerability.

## License

MIT © agentreceipts contributors
