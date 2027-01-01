# Changelog

## 0.3.2

- **Test changes need a person's review.** Tamper detection catches known tricks, but not a rewritten assertion (`toBe(125)` → `toBe(120)`). Recy now lists every change to *existing* tests or test setup: changed, deleted or renamed test files, test configs and the `test` script. New test files aren't listed.
  - **GitHub Action:** `review-test-changes: warn` (default) lists them in the job summary, and `fail` fails the job until someone has reviewed them. `recy check` has the same option, `--review-test-changes off|warn|fail`, and `--format json` includes `testChanges`.
  - **Claude Code:** you're shown the list when the agent edits existing tests. The agent isn't sent back for it: the decision is yours.
  - The README shows how to make GitHub require that review with `CODEOWNERS`. Turn it off with `"reviewTestChanges": false` in `.receipts.json`.
  - Suggested by a reader of the launch post.
- **What changed inside a test file.** Each changed test file in the review list says what the edit did: **fewer assertions** (3 → 1), a **weaker check** (`toEqual(…)` → `toBeTruthy()`, `assertEqual` → `assertTrue`), an **expected value changed** (`toBe(125)` → `toBe(120)`), or a **mock added** that may replace the real code (`vi.mock`, `.mockReturnValue`, `sinon.stub`, `@patch`…). They're notes for the reviewer, not "suspicious": such changes are often right.
- **Tests that can't fail.** New or changed tests with **no assertion** (JS `it`/`test`, Python `def test_…`, Go `func Test…`) are noted, and so are **swallowed errors** (`catch {}`, a `catch` that neither rethrows nor checks, `.catch(() => {})`, `except: pass`) and **assertions that only run inside an `if`**. New test files are listed only when they contain such a test. A test block is judged in full in the current file, even when the edit changed only its first line.
- **Snapshot updates are flagged** (also suggested there: one update can hide a lot of changed behaviour).
  - If the agent rewrites snapshots (`jest -u`, `vitest -u`/`--update`, `playwright test --update-snapshots`, `pytest --snapshot-update`, `cargo insta accept`, `UPDATE_SNAPSHOTS=1`, `go test -update`) and then says the tests pass, the claim is 🕵️ suspicious. The agent is sent back once to check the snapshot diff and say which outputs changed.
  - Changed snapshot files (`__snapshots__/*.snap`, `.ambr`, `.golden`, Playwright `-snapshots/` folders) are listed for review in PRs. They aren't called suspicious there, because snapshot updates are often intended. New snapshots aren't listed.

## 0.3.1

- **macOS fix:** `recy export` kept only a tampered file's name (`pay.test.js`) instead of its project path (`test/pay.test.js`) when the project's path goes through a link, as every path under `/var` or `/tmp` does on macOS. It now resolves real paths, also for files and folders that no longer exist. Claim text gets the same fix.
- **Export on Linux:** a project folder given as a Windows path (`C:\…`, e.g. a log copied from Windows) is read correctly.
- **CI:** failing tests appear as public annotations on the run page, and the workflow uses `actions/checkout` and `actions/setup-node` v5.

## 0.3.0

### Catching more, blaming less
- **Every scoped claim counts.** "Client tests pass and server tests pass" checks both parts; before, the second was dropped.
- **Honest failures aren't false claims.** "42 passed, 2 failed" is reported as 📝 *admitted failures* instead of a false "tests pass", so the agent isn't sent back for telling the truth.
- **Test tampering is caught.** A passing check becomes 🕵️ *suspicious* when the agent's edits added `.skip`/`.only` (or `xit`, `pytest.mark.skip`, `t.Skip`, `#[ignore]`, `test.todo`), deleted or renamed test files, weakened scripts (`|| true`, `--passWithNoTests`, excluded tests), lowered coverage thresholds, raised test timeouts, or narrowed which tests run (fewer globs, or a test script cut down to some files or test names), or when fewer tests pass than last time. The evidence names the file and line. Suspicious claims send the agent back once, like false ones. Tampering without any claim is shown to you as a warning only.
- **Better recall.** Collective lists ("All checks are green: tests, lint and build"), checkmark summaries ("Tests ✅"), `./...` paths and names like "Phase-1 tests" are understood.
- **Fewer false positives.** Code like `.skip`, `it.skip`, `console.log` or `.bak` is no longer read as a file name, and long extensions like `.env.example` are kept whole.
- **Windows:** commands the agent runs through PowerShell count the same as Bash.
- **macOS fix:** Recy could start a second test run next to one already going when the project's path goes through a link (every project under `/var` or `/tmp`, where `/var` is really `/private/var`, or a linked folder like `~/dev`). It now compares real paths.

### New: more agents
- **GitHub Action** (`action.yml`) checks the claims in an AI-written PR's description and looks for tampering in the PR's diff. The result appears in the job summary. `fail-on: false | suspicious | both`. The PR description is passed as data, never run.
- **`recy check`** gained `--format text|json|markdown`, `--base <ref>` (tampering checked against a PR's base), `--fail-on` and `--json-out`.
- **`recy mcp`**, an MCP server for Cursor, Codex and Claude Desktop, with no dependencies. Tools: `verify_claims`, `get_stats`, `list_memory`, `add_memory`.
- **Transcript adapters:** one internal shape for every agent. Claude Code is built in, and other files are read as plain text. A Codex adapter waits for Codex to document its session format.

### New: data for dashboards
- **`recy export --json [--out file] [--redact]`** writes Recy's record as versioned JSON (`schemaVersion: 1`, spec in `docs/schema.md` and `docs/schema.v1.json`). It never contains file contents, command output, env values, absolute paths or the git remote URL. `--redact` also drops claim and command text. Decisions now record which agent made the claim.
- **`recy import-memory <file>`** merges team corrections, dedupes them by text and marks them *shared*, so the agent is warned they may not come from the current user.
- **Benchmark:** `eval/benchmark.mjs` reports how many claims in a folder of saved transcripts were verified, false, suspicious or unverified, per claim kind. Only a synthetic sample is included.

### Evaluation
- New dev-set cases for every claim-parsing change (92 cases, 100% precision and recall). The held-out set is unchanged.
- `eval/claims-independent.json` is a place for cases written by people who haven't read the code, reported separately.

## 0.2.4 and earlier

See the [commit history](https://github.com/nabeelabajwa2331/agent-receipts/commits/main).
