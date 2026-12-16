// Regression tests for the bugs reported on GitHub (issues #1-#5), using the reporter's examples.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { extractClaims } from '../src/claims.js';
import { verifyClaims, isWatcher, elapsedSeconds } from '../src/verify.js';
import { extractRule, findRepeats } from '../src/memory.js';
import { parseTranscript } from '../src/transcript.js';

const BIN = fileURLToPath(new URL('../bin/agent-receipts.js', import.meta.url));

/* ---------- #1: scoped claims must not pass on `ls test` ---------- */

test('#1 a command that only mentions tests is never proof that tests passed', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'recy-i1-'));
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(1)"' } })); // tests fail
  const check = (command) =>
    verifyClaims(extractClaims('The parser tests pass.'), { cwd, runs: [{ command, at: 5, ok: true }], lastEditAt: 3, config: {}, persist: false })[0];
  for (const cmd of ['ls test', 'cat test/parser.test.js', 'grep -r vitest package.json', 'mkdir test']) {
    assert.notEqual(check(cmd).status, 'pass', cmd);
  }
  for (const cmd of ['npm test -- -t parser', 'npx vitest run parser', 'pytest tests/test_parser.py', 'cd server && go test ./parser/...', 'CI=1 npm test']) {
    assert.equal(check(cmd).reused, true, cmd);
  }
  rmSync(cwd, { recursive: true, force: true });
});

/* ---------- #2: the right forbidden word, or a reminder only ---------- */

test('#2 unclear corrections become reminders, not rules on the wrong word', () => {
  for (const p of ['never use any in TypeScript', 'stop running tests in watch mode', "don't use the default export here", 'avoid long functions']) {
    assert.deepEqual(extractRule(p), {}, p); // saved, but nothing flagged automatically
  }
});

test('#2 clear corrections still produce the right term', () => {
  const forbid = (p) => extractRule(p).forbid;
  assert.equal(forbid('never use `any` in TypeScript'), 'any');
  assert.equal(forbid('never import lodash'), 'lodash');
  assert.equal(forbid("don't install moment"), 'moment');
  assert.equal(forbid('avoid console.log'), 'console.log');
  assert.equal(forbid("don't use useEffect in components"), 'useEffect');
  assert.equal(forbid("don't use axios, use fetch instead"), 'axios');
  assert.equal(forbid("don't use axios in this project"), 'axios');
  assert.deepEqual(extractRule('use pnpm instead of npm'), { prefer: 'pnpm', forbid: 'npm' });
});

test('#2 the prompt hook says what it saved', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'recy-i2-'));
  const prompt = (text) => {
    const out = spawnSync(process.execPath, [BIN, 'hook'], {
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: text, cwd }), encoding: 'utf8',
    }).stdout.trim();
    return out ? JSON.parse(out) : {};
  };
  assert.match(prompt('never import lodash').systemMessage, /saved correction #1 and will flag `lodash`.*forget 1/);
  assert.match(prompt('never use any in TypeScript').systemMessage, /saved correction #2 as a reminder/);
  assert.equal(prompt('never import lodash').systemMessage, undefined, 'already saved: no second notice');
  rmSync(cwd, { recursive: true, force: true });
});

/* ---------- #3: writing about a thing isn't using it ---------- */

test('#3 docs, echo text and commit messages are not repeated mistakes', () => {
  const memory = { corrections: [{ id: 1, text: 'use pnpm instead of npm', prefer: 'pnpm', forbid: 'npm' }] };
  const flagged = (action) => findRepeats(memory, [{ removed: '', ...action }]).length > 0;
  assert.equal(flagged({ tool: 'Write', file: 'README.md', added: 'npm install @acme/lib' }), false);
  assert.equal(flagged({ tool: 'Write', file: 'docs/setup.mdx', added: 'npm install' }), false);
  assert.equal(flagged({ tool: 'Edit', file: 'CHANGELOG.md', added: 'Moved from npm to pnpm' }), false);
  assert.equal(flagged({ tool: 'Bash', added: 'echo "use npm to install"' }), false);
  assert.equal(flagged({ tool: 'Bash', added: 'git commit -m "switch from npm to pnpm"' }), false);
  // still caught when the agent really uses it
  assert.equal(flagged({ tool: 'Bash', added: 'npm install dotenv' }), true);
  assert.equal(flagged({ tool: 'Bash', added: 'echo installing && npm install dotenv' }), true);
  assert.equal(flagged({ tool: 'Write', file: 'scripts/setup.sh', added: 'npm install' }), true);
});

test('#3 the transcript records which file was written', () => {
  const lines = [
    { type: 'user', message: { content: 'go' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'w', name: 'Write', input: { file_path: 'README.md', content: 'npm i' } }] } },
  ];
  assert.equal(parseTranscript(lines.map((l) => JSON.stringify(l)).join('\n')).actions[0].file, 'README.md');
});

/* ---------- #4: hedges only cancel the claim they belong to ---------- */

test('#4 confident claims with extra context are checked', () => {
  for (const t of ['All 55 tests pass, including the one that previously failed.', 'All tests pass and I did not change the public API.', 'Tests pass, but the old snapshot file is not used anymore.']) {
    assert.deepEqual(extractClaims(t).map((c) => c.kind), ['tests'], t);
  }
});

test('#4 real hedges still cancel the claim', () => {
  for (const t of ['Before my change, all tests passed.', 'All tests pass, as long as Postgres is running.', 'All tests pass, but not on Windows.',
    "Tests pass on Node 18, but I didn't verify that.", 'Tests should pass once you install deps.', 'If lint passes, we can merge.']) {
    assert.deepEqual(extractClaims(t), [], t);
  }
});

/* ---------- #5: watch-mode runners are not waited for ---------- */

test('#5 elapsedSeconds reads ps etime', () => {
  assert.equal(elapsedSeconds('05:06'), 306);
  assert.equal(elapsedSeconds('02:03:04'), 7384);
  assert.equal(elapsedSeconds('1-02:03:04'), 93784);
  assert.equal(elapsedSeconds('nonsense'), null);
});

test('#5 isWatcher: explicit watch flags, and a plain vitest left running from before the turn', () => {
  const now = Date.now();
  const since = now - 60_000; // the turn started a minute ago
  const proc = (cmd, age = null) => ({ cmd, age });
  for (const cmd of ['jest --watch', 'jest --watchAll', 'ptw', 'npx vitest watch']) assert.equal(isWatcher(proc(cmd), since, now), true, cmd);
  assert.equal(isWatcher(proc('node node_modules/vitest/vitest.mjs', 3600), since, now), true, 'plain vitest running for an hour');
  assert.equal(isWatcher(proc('node node_modules/vitest/vitest.mjs', 10), since, now), false, 'plain vitest started this turn');
  for (const cmd of ['vitest run', 'jest --watch=false', 'jest -w 4']) assert.equal(isWatcher(proc(cmd, 3600), since, now), false, cmd);
  assert.equal(isWatcher(proc('vitest'), since, now), false, 'unknown age');
});
