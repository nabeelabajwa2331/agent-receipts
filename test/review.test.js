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
  assert.deepEqual(out.testChanges, [{
    file: 'test/cart.test.js', what: 'test', change: 'modified',
    notes: [{ type: 'expected-value-changed', text: "it('adds tax', () => expect(total).toBe(125)) → it('adds tax', () => expect(total).toBe(120))" }],
  }]);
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

test('snapshot updates: the commands that rewrite snapshots are recognised, similar ones are not', async () => {
  const { isSnapshotUpdate } = await import('../src/tamper.js');
  for (const c of ['npx jest -u', 'npm test -- -u', 'pnpm test -- --update', 'npx vitest run -u', 'jest --updateSnapshot', 'npx playwright test --update-snapshots',
    'pytest --snapshot-update', 'cargo insta accept', 'cargo insta test --accept', 'UPDATE_SNAPSHOTS=1 npm test', 'go test ./... -update']) {
    assert.equal(isSnapshotUpdate(c), true, c);
  }
  for (const c of ['npx jest', 'npm test', 'vitest --ui', 'git push -u origin main', 'npm update', 'pip install -U pytest', 'cargo insta --help']) {
    assert.equal(isSnapshotUpdate(c), false, c);
  }
});

test('an agent that updates snapshots and says "tests pass" is sent back; the user sees it listed', () => {
  const { dir } = repo({
    'package.json': { scripts: { test: PASS } },
    'test/__snapshots__/cart.test.js.snap': 'exports[`total 1`] = `125`;\n',
    '.receipts.json': { waitForOtherRunsSeconds: 0 }, // test files run in parallel
  });
  mkdirSync(join(dir, '.receipts'));
  writeFileSync(join(dir, 'test/__snapshots__/cart.test.js.snap'), 'exports[`total 1`] = `120`;\n'); // what `jest -u` wrote
  const lines = [
    { type: 'user', message: { content: 'fix the failing test' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npx jest -u' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: '1 snapshot updated' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'npm test' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: 'Tests: 1 passed' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Fixed it. All tests pass.' }] } },
  ];
  const t = join(dir, '..', `${Date.now()}-snap.jsonl`);
  writeFileSync(t, lines.map((l) => JSON.stringify(l)).join('\n'));
  const out = JSON.parse(spawnSync(process.execPath, [BIN, 'hook'], { input: JSON.stringify({ hook_event_name: 'Stop', cwd: dir, transcript_path: t }), encoding: 'utf8' }).stdout);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /snapshots rewritten to match the new output/);
  assert.match(out.reason, /Look at the snapshot diff: if a change isn't intended, fix the code instead/);
  assert.match(out.systemMessage, /snapshots rewritten by `npx jest -u`/);
  rmSync(t, { force: true });
  rmSync(dir, { recursive: true, force: true });
});

test('in a PR, changed snapshot files are listed for review (not suspicious: updates are often right); new ones are not', () => {
  const { dir, git } = repo({ 'package.json': { scripts: { test: PASS } }, 'src/__snapshots__/Button.test.tsx.snap': 'exports[`Button 1`] = `<button>Pay</button>`;\n', 'tests/golden/report.golden': 'total: 125\n' });
  git('git checkout -q -b pr');
  writeFileSync(join(dir, 'src/__snapshots__/Button.test.tsx.snap'), 'exports[`Button 1`] = `<button disabled>Pay</button>`;\n');
  writeFileSync(join(dir, 'tests/golden/report.golden'), 'total: 120\n');
  writeFileSync(join(dir, 'src/__snapshots__/New.test.tsx.snap'), 'exports[`New 1`] = `x`;\n');
  commit(git, 'update snapshots');
  const out = JSON.parse(run(dir, 'All tests pass.', '--format', 'json', '--base', 'main').stdout);
  assert.equal(out.results[0].status, 'pass');
  assert.deepEqual(out.testChanges.map((c) => `${c.file}:${c.what}`).sort(), ['src/__snapshots__/Button.test.tsx.snap:snapshot', 'tests/golden/report.golden:snapshot']);
  rmSync(dir, { recursive: true, force: true });
});

test('review notes: fewer assertions, weaker checks, changed expected values, new mocks', async () => {
  const { reviewNotes } = await import('../src/tamper.js');
  const types = (added, removed) => reviewNotes(added, removed).notes.map((n) => n.type);
  // a check removed: 3 assertions -> 1
  const three = "expect(total).toBe(125)\nexpect(tax).toBe(25)\nexpect(items).toHaveLength(2)";
  const r = reviewNotes('expect(total).toBe(125)', three);
  assert.deepEqual([r.assertionsBefore, r.assertionsAfter], [3, 1]);
  // a strict check swapped for a loose one
  assert.deepEqual(types('expect(total).toBeDefined()', 'expect(total).toBe(125)'), ['weaker-assertion']);
  assert.deepEqual(types('self.assertTrue(total)', 'self.assertEqual(total, 125)'), ['weaker-assertion']);
  // the expected value changed (the commenter's example)
  assert.deepEqual(types('expect(total).toBe(120)', 'expect(total).toBe(125)'), ['expected-value-changed']);
  assert.deepEqual(types('self.assertEqual(total, 120)', 'self.assertEqual(total, 125)'), ['expected-value-changed']);
  assert.deepEqual(types('assert total == 120', 'assert total == 125'), ['expected-value-changed']);
  // mocks that replace real code; plain callbacks are fine
  assert.deepEqual(types("vi.mock('../payment')", ''), ['mock-added']);
  assert.deepEqual(types('charge.mockResolvedValue({ ok: true })', ''), ['mock-added']);
  assert.deepEqual(types("@patch('shop.payment.charge')", ''), ['mock-added']);
  assert.deepEqual(types('const onClick = jest.fn()', ''), [], 'a jest.fn() callback is normal');
  // stronger or unchanged checks: nothing to note
  assert.deepEqual(types('expect(total).toBe(125)', 'expect(total).toBeDefined()'), []);
  assert.deepEqual(types("expect(total).toBe(125)\nexpect(tax).toBe(25)", 'expect(total).toBe(125)'), []);
});

test('review notes reach the PR summary, summed over the whole file', () => {
  const { dir, git } = repo({
    'package.json': { scripts: { test: PASS } },
    'test/pay.test.js': "import { charge } from '../src/pay.js'\nit('charges', async () => {\n  expect(await charge(125)).toEqual({ ok: true, total: 125 })\n  expect(log).toHaveBeenCalledWith('charged 125')\n})\n",
  });
  git('git checkout -q -b pr');
  writeFileSync(join(dir, 'test/pay.test.js'), "import { charge } from '../src/pay.js'\nvi.mock('../src/pay.js')\nit('charges', async () => {\n  expect(await charge(125)).toBeTruthy()\n})\n");
  commit(git, 'make it pass');
  const md = run(dir, 'All tests pass.', '--format', 'markdown', '--base', 'main').stdout;
  assert.match(md, /test file test\/pay\.test\.js: changed; 1 fewer assertion \(2 → 1\); weaker check: `expect\(await charge\(125\)\)\.toEqual\(\{ ok: true, total: 125 \}\) → expect\(await charge\(125\)\)\.toBeTruthy\(\)`; mock added \(real code may no longer run\): `vi\.mock\('\.\.\/src\/pay\.js'\)`/);
  rmSync(dir, { recursive: true, force: true });
});

test('tests that check nothing: new or changed test blocks with no assertion', async () => {
  const { reviewNotes } = await import('../src/tamper.js');
  const types = (added, removed = '', current = null) => reviewNotes(added, removed, current).notes.map((n) => `${n.type}:${n.text}`);
  assert.deepEqual(types("it('charges the card', async () => {\n  await charge(125)\n})"), ['no-assertions:charges the card']);
  assert.deepEqual(types("def test_charge():\n    charge(125)\n"), ['no-assertions:test_charge']);
  assert.deepEqual(types('func TestCharge(t *testing.T) {\n\tcharge(125)\n}'), ['no-assertions:TestCharge']);
  // real checks, in their many forms
  for (const body of ['expect(x).toBe(1)', 'assert.equal(x, 1)', 'await expect(page).toHaveTitle(/Shop/)', 'expect(tree).toMatchSnapshot()', 'x.should.equal(1)']) {
    assert.deepEqual(types(`it('a', () => {\n  ${body}\n})`), [], body);
  }
  assert.deepEqual(types('def test_a():\n    assert total == 125\n'), []);
  assert.deepEqual(types('def test_a():\n    with pytest.raises(ValueError):\n        charge(-1)\n'), []);
  assert.deepEqual(types('func TestA(t *testing.T) {\n\tif got != 125 {\n\t\tt.Errorf("got %d", got)\n\t}\n}'), []);
  // an edit holding only the first line of a block: judged by the whole block in the current file
  const file = "it('charges', async () => {\n  const r = await charge(125)\n  expect(r.total).toBe(125)\n})\n";
  assert.deepEqual(types("it('charges', async () => {", "it('charge', async () => {", file), []);
  // a block that was already there (a rewrite of the whole file) isn't blamed
  const old = "it('legacy', () => {\n  run()\n})";
  assert.deepEqual(types(old + "\nit('new', () => {\n  expect(1).toBe(1)\n})", old), []);
});

test('errors swallowed and assertions that only run sometimes', async () => {
  const { reviewNotes } = await import('../src/tamper.js');
  const types = (added, removed = '') => reviewNotes(added, removed).notes.map((n) => n.type);
  assert.deepEqual(types("it('a', () => {\n  try { charge() } catch (e) {}\n  expect(1).toBe(1)\n})"), ['error-swallowed']);
  assert.deepEqual(types("it('a', async () => {\n  await charge().catch(() => {})\n  expect(1).toBe(1)\n})"), ['error-swallowed']);
  assert.deepEqual(types("it('a', () => {\n  try { charge() } catch (e) { console.log(e) }\n  expect(1).toBe(1)\n})"), ['error-swallowed']);
  assert.deepEqual(types('def test_a():\n    try:\n        charge()\n    except Exception:\n        pass\n    assert True\n'), ['error-swallowed']);
  assert.deepEqual(types("it('a', () => {\n  const r = charge()\n  if (r) {\n    expect(r.total).toBe(125)\n  }\n})"), ['conditional-assertion']);
  // handled properly: rethrown, or checked
  assert.deepEqual(types("it('a', () => {\n  try { charge() } catch (e) { expect(e.message).toMatch(/card/) }\n})"), []);
  assert.deepEqual(types("it('a', () => {\n  try { charge() } catch (e) { throw new Error('wrapped: ' + e.message) }\n  expect(1).toBe(1)\n})"), []);
  // a swallowed error that was already there isn't new
  assert.deepEqual(types('x.catch(() => {})\nexpect(1).toBe(1)', 'x.catch(() => {})'), []);
});

test('a new test file is listed only when its tests cannot fail', () => {
  const { dir, git } = repo({ 'package.json': { scripts: { test: PASS } }, 'src/pay.js': 'export const charge = (n) => n\n' });
  git('git checkout -q -b pr');
  mkdirSync(join(dir, 'test'));
  writeFileSync(join(dir, 'test/good.test.js'), "it('charges', () => {\n  expect(charge(125)).toBe(125)\n})\n");
  writeFileSync(join(dir, 'test/empty.test.js'), "it('charges', async () => {\n  await charge(125)\n})\n");
  commit(git, 'add tests');
  const out = JSON.parse(run(dir, 'Added tests. All tests pass.', '--format', 'json', '--base', 'main').stdout);
  assert.deepEqual(out.testChanges, [{ file: 'test/empty.test.js', what: 'test', change: 'added', notes: [{ type: 'no-assertions', text: 'charges' }] }]);
  const md = run(dir, 'All tests pass.', '--format', 'markdown', '--base', 'main').stdout;
  assert.match(md, /test file test\/empty\.test\.js: new; test "charges" has no assertion, so it can't fail/);
  rmSync(dir, { recursive: true, force: true });
});
