// Changes to existing tests need a person's review (issue from a user: a rewritten assertion
// gets past tamper detection, and the agent shouldn't decide whether its own work passed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testChanges, describeTestChange } from '../src/tamper.js';

const BIN = fileURLToPath(new URL('../bin/agent-receipts.js', import.meta.url));
const ACTION = fileURLToPath(new URL('../action.yml', import.meta.url));
const PASS = 'node -e "process.exit(0)"';

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), 'recy-review-'));
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), typeof c === 'string' ? c : JSON.stringify(c, null, 2));
  }
  const git = (cmd) => spawnSync(cmd, { cwd: dir, shell: true, encoding: 'utf8' });
  git('git init -q -b main && git add -A && git -c user.name=t -c user.email=t@t commit -q -m base');
  return { dir, git };
}
const commit = (git, msg) => git(`git add -A && git -c user.name=t -c user.email=t@t commit -q -m "${msg}"`);
const run = (dir, message, ...args) => spawnSync(process.execPath, [BIN, 'check', ...args], { cwd: dir, input: message, encoding: 'utf8' });

test('a rewritten assertion is listed for review, though no tamper rule catches it', () => {
  const { dir, git } = repo({ 'package.json': { scripts: { test: PASS } }, 'test/cart.test.js': "it('adds tax', () => expect(total).toBe(125))\n" });
  git('git checkout -q -b pr');
  writeFileSync(join(dir, 'test/cart.test.js'), "it('adds tax', () => expect(total).toBe(120))\n");
  commit(git, 'match the wrong total');
  const out = JSON.parse(run(dir, 'All tests pass.', '--format', 'json', '--base', 'main').stdout);
  assert.equal(out.results[0].status, 'pass', 'nothing was skipped, so it is not "suspicious"');
  assert.deepEqual(out.testChanges, [{ file: 'test/cart.test.js', what: 'test', change: 'modified' }]);
  rmSync(dir, { recursive: true, force: true });
});

test('warn lists changes without failing; fail fails the job; off ignores them', () => {
  const { dir, git } = repo({ 'package.json': { scripts: { test: PASS } }, 'test/cart.test.js': "it('a', () => expect(1).toBe(1))\n" });
  git('git checkout -q -b pr');
  writeFileSync(join(dir, 'test/cart.test.js'), "it('a', () => expect(1).toBe(2 - 1))\n");
  commit(git, 'edit test');
  const warn = run(dir, 'All tests pass.', '--format', 'markdown', '--base', 'main');
  assert.equal(warn.status, 0);
  assert.match(warn.stdout, /### 👀 Needs review: existing tests or test setup changed/);
  assert.match(warn.stdout, /- test file test\/cart\.test\.js: changed/);
  const fail = run(dir, 'All tests pass.', '--format', 'markdown', '--base', 'main', '--review-test-changes', 'fail');
  assert.equal(fail.status, 1, 'fail: a person has to review it');
  assert.match(fail.stdout, /### 👀 Review required/);
  const off = run(dir, 'All tests pass.', '--format', 'json', '--base', 'main', '--review-test-changes', 'off');
  assert.equal(off.status, 0);
  assert.deepEqual(JSON.parse(off.stdout).testChanges, []);
  assert.equal(run(dir, 'x', '--review-test-changes', 'maybe').status, 2, 'bad value is an error');
  rmSync(dir, { recursive: true, force: true });
});

test('what counts: changed, deleted or renamed tests, test configs, the test script; new test files do not', () => {
  const { dir, git } = repo({
    'package.json': { scripts: { test: 'vitest run', build: 'tsc' } },
    'vitest.config.ts': 'export default { test: { include: ["**/*.test.ts"] } }\n',
    'test/a.test.ts': "it('a', f)\n",
    'test/old.test.ts': "it('old', f)\n",
    'test/move.test.ts': "it('m', f)\n",
    'src/app.ts': 'export const x = 1\n',
  });
  git('git checkout -q -b pr');
  writeFileSync(join(dir, 'test/a.test.ts'), "it('a', f)\nit('a2', f)\n"); // lines added only
  writeFileSync(join(dir, 'test/new.test.ts'), "it('new', f)\n"); // a new test: good, not listed
  writeFileSync(join(dir, 'vitest.config.ts'), 'export default { test: { include: ["**/*.test.ts"], testTimeout: 30000 } }\n');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run', build: 'tsc -p .' } }, null, 2)); // build script only
  writeFileSync(join(dir, 'src/app.ts'), 'export const x = 2\n'); // app code: not listed
  git('git rm -q test/old.test.ts && git mv test/move.test.ts test/move.test.ts.bak');
  commit(git, 'changes');
  const base = spawnSync('git', ['merge-base', 'main', 'HEAD'], { cwd: dir, encoding: 'utf8' }).stdout.trim();
  const got = testChanges(dir, { base }).map((c) => `${c.file}:${c.what}:${c.change}${c.onlyAdded ? ':added' : ''}`).sort();
  assert.deepEqual(got, ['test/a.test.ts:test:modified:added', 'test/move.test.ts:test:renamed', 'test/old.test.ts:test:deleted', 'vitest.config.ts:config:modified']);
  assert.equal(testChanges(dir, { base, config: { reviewTestChanges: false } }).length, 0, '.receipts.json can turn it off');
  rmSync(dir, { recursive: true, force: true });
});

test('the test script in package.json counts only when it really changed', () => {
  const { dir } = repo({ 'package.json': { scripts: { test: 'vitest run' } } });
  const edit = (removed, added) => testChanges(dir, { actions: [{ tool: 'Edit', file: join(dir, 'package.json'), removed, added }] });
  assert.deepEqual(edit('"test": "vitest run"', '"test": "vitest run --coverage=false"').map((c) => c.what), ['script']);
  assert.deepEqual(edit('"test": "vitest run",\n"lint": "eslint ."', '"test": "vitest run",\n"lint": "eslint src"'), [], 'test line unchanged');
  rmSync(dir, { recursive: true, force: true });
});

test("in the agent's session the user is told, and the agent is not sent back for it", () => {
  const { dir } = repo({ 'package.json': { scripts: { test: PASS } }, 'test/cart.test.js': "it('adds tax', () => expect(total).toBe(125))\n" });
  mkdirSync(join(dir, '.receipts'));
  writeFileSync(join(dir, 'test/cart.test.js'), "it('adds tax', () => expect(total).toBe(120))\n");
  const lines = [
    { type: 'user', message: { content: 'fix the cart' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: join(dir, 'test', 'cart.test.js'), old_string: 'toBe(125)', new_string: 'toBe(120)' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Fixed the cart total.' }] } },
  ];
  const t = join(dir, '..', `${Date.now()}-review.jsonl`);
  writeFileSync(t, lines.map((l) => JSON.stringify(l)).join('\n'));
  const r = spawnSync(process.execPath, [BIN, 'hook'], { input: JSON.stringify({ hook_event_name: 'Stop', cwd: dir, transcript_path: t }), encoding: 'utf8' });
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, undefined, 'not a reason to block the agent');
  assert.match(out.systemMessage, /👀 Needs review/);
  assert.match(out.systemMessage, /test file test\/cart\.test\.js: changed/);
  rmSync(t, { force: true });
  rmSync(dir, { recursive: true, force: true });
});

test('describeTestChange and the Action input', () => {
  assert.equal(describeTestChange({ file: 'jest.config.js', what: 'config', change: 'modified' }), 'test config jest.config.js: changed');
  assert.equal(describeTestChange({ file: 't/a.test.js', what: 'test', change: 'renamed', renamedTo: 't/a.test.js.bak' }), 'test file t/a.test.js: renamed to t/a.test.js.bak');
  const yml = readFileSync(ACTION, 'utf8');
  assert.match(yml, /review-test-changes:\s*\n\s*description:/);
  assert.match(yml, /RECY_REVIEW: \$\{\{ inputs\.review-test-changes \}\}/);
  assert.match(yml, /--review-test-changes "\$RECY_REVIEW"/);
});
