# Recy export format (schema version 1)

`recy export --json` writes Recy's record in a project as one JSON file: what agents claimed, what Recy found, and the corrections it remembers. Dashboards such as Recy Cloud read it. The machine-readable spec is [`schema.v1.json`](schema.v1.json) (JSON Schema 2020-12), and Recy's tests validate real export output against it.

```bash
npx @agentreceipts/recy export --json                       # print to stdout
npx @agentreceipts/recy export --json --out recy-export.json
npx @agentreceipts/recy export --json --redact --out recy-export.json   # also drop claim and command text
```

Exporting is local: Recy never uploads anything. You decide where the file goes.

## What's in it

```jsonc
{
  "schemaVersion": 1,
  "recyVersion": "0.3.0",
  "exportedAt": "2026-12-29T10:00:00.000Z",
  "project": {
    "name": "my-app",               // package.json "name", or the folder name
    "repoHash": "3f1c…",            // sha256 of the git remote URL (never the URL), or null
    "languages": ["javascript", "typescript"]
  },
  "decisions": [
    {
      "at": "2026-12-29T09:58:12.000Z",
      "source": "hook",              // hook | check | ci
      "agent": "claude-code",        // claude-code | cursor | codex | unknown
      "kind": "tests",               // tests | build | lint | types | file
      "status": "suspicious",        // pass | fail | unverified | suspicious | admitted
      "claim": "All tests pass",     // left out with --redact
      "command": "npm run --silent test", // left out with --redact
      "reused": true,                // optional: Recy reused the agent's own run
      "cached": true,                // optional: same code as Recy's last check
      "durationMs": 4210,            // optional
      "tamper": [ { "type": "skip-added", "file": "test/pay.test.js", "line": 12 } ]  // optional
    }
  ],
  "repeats": [
    { "correctionId": 1, "text": "use pnpm, not npm", "forbid": "npm", "count": 2, "lastAt": "2026-12-28T16:20:00.000Z" }
  ],
  "corrections": [
    { "id": 1, "text": "use pnpm, not npm", "forbid": "npm", "prefer": "pnpm", "createdAt": "2026-12-20T11:00:00.000Z", "repeats": 2 }
  ],
  "stats": { "verified": 41, "false": 6, "unverified": 3, "suspicious": 1, "admitted": 4, "repeatedMistakes": 2 }
}
```

### Fields

| Field | Meaning |
|---|---|
| `decisions` | One entry per claim Recy checked, oldest first. Recy keeps the last 500 in `.receipts/log.jsonl`. Only projects where `recy init` was run keep a log. |
| `status` | `pass`: the check ran and passed. `fail`: the claim is false. `unverified`: Recy couldn't check it. `suspicious`: the check passed, but tests were skipped, deleted or weakened. `admitted`: the agent itself reported failures ("42 passed, 2 failed"), so it claimed no success: honest, but the work isn't done. |
| `source` | `hook`: the Claude Code Stop hook. `check`: `recy check` or the MCP server's `verify_claims`. `ci`: `recy check --base` (the GitHub Action). |
| `agent` | Which agent made the claim. The hook is always `claude-code`. The MCP server uses the name the app sends when it connects. Anything else is `unknown`. |
| `tamper` | Where the check was weakened: `type` (`skip-added`, `only-added`, `test-file-deleted`, `test-file-renamed`, `weakened-check`, `threshold-lowered`, `timeout-raised`, `tests-narrowed`, `fewer-tests`, `snapshot-updated`; new types may be added), `file` (project-relative) and `line` (or `null`). |
| `repeats` | Saved corrections the agent broke again: how often, and when it last happened. |
| `corrections` | The saved corrections themselves (`forbid`: the term Recy flags; `prefer`: what to use instead). |
| `stats` | Totals over `decisions`, plus repeated mistakes. |

Fields marked optional are left out when they don't apply, rather than set to `null`. A reader should ignore fields it doesn't know about: new optional fields can be added within version 1. Anything that removes or changes a field means `schemaVersion: 2`.

Log lines that are malformed, or have a kind or status this version doesn't know, are left out.

## Privacy

The export is built only from Recy's own decision log and memory. It **never** contains:

- file contents or command output (not even for failed checks);
- environment variable values (`FOO=bar` becomes `FOO=<redacted>`, and `.receipts.json` env values aren't read at all);
- absolute paths: paths inside the project become relative, and others become `<path>`;
- the git remote URL: `repoHash` is a sha256 of the normalized URL (lowercase host and path, no credentials or `.git`), so every clone of a repo has the same hash. Without a remote, it hashes the repo's first commit. Without git, it's `null`;
- things that look like secrets in claim or command text: tokens (GitHub, npm, Slack, AWS, JWT, `sk-…`), `password=…`-style values, credentials in URLs and long random strings all become `<redacted>`.

Masking secrets in free text is best effort. If claim text could contain something sensitive, use `--redact`: claim and command text are then left out entirely, and only kinds, statuses, times and tamper locations remain.

Correction text is kept even with `--redact`, because sharing corrections across a team is the point. Review `recy memory` before sharing an export if your corrections mention anything private.
