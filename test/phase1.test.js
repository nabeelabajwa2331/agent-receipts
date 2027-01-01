// Phase 1: several scoped claims in one sentence, honest partial results, and test tampering.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractClaims } from '../src/claims.js';
import { verifyClaims } from '../src/verify.js';

function project(files) {
  const dir = mkdtempSync(join(tmpdir(), 'recy-p1-'));
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), typeof c === 'string' ? c : JSON.stringify(c));
  }
  return dir;
}
const pkg = (test) => ({ scripts: { test } });
const PASS = 'node -e "process.exit(0)"';
const FAIL = 'node -e "process.exit(1)"';

/* ---------- item 1: every scoped claim is kept and checked on its own ---------- */

test('"Client tests pass and server tests pass" is two claims, each checked separately', () => {
  const claims = extractClaims('Client tests pass and server tests pass.');
  assert.deepEqual(claims.map((c) => c.target), ['client', 'server']);
  const dir = project({ 'client/package.json': pkg(PASS), 'server/package.json': pkg(FAIL) });
  const results = verifyClaims(claims, { cwd: dir, config: {}, persist: false });
  assert.deepEqual(results.map((r) => [r.claim.target, r.status]), [['client', 'pass'], ['server', 'fail']]);
  assert.match(results[1].command, /server/);
  assert.doesNotMatch(results[1].command, /client/);
  rmSync(dir, { recursive: true, force: true });
});

test('the same claim twice in a message is still checked once', () => {
  assert.equal(extractClaims('All tests pass. Yes, all tests pass.').length, 1);
});

/* ---------- item 2: honest partial results are not false claims ---------- */

test('"42 passed, 2 failed" is an admitted failure, not a pass claim', async () => {
  const { formatReport } = await import('../src/report.js');
  for (const [t, n] of [['42 passed, 2 failed.', 2], ['Ran the suite: 40 tests passed, 3 failed (unrelated flaky ones).', 3], ['Tests pass except 1 failing snapshot test.', 1]]) {
    const claims = extractClaims(t);
    assert.equal(claims.length, 1, t);
    assert.equal(claims[0].admitted, n, t);
  }
  const dir = project({ 'package.json': pkg(FAIL) }); // even with a failing suite: honest, so not false
  const results = verifyClaims(extractClaims('42 passed, 2 failed.'), { cwd: dir, config: {}, persist: false });
  assert.equal(results[0].status, 'admitted');
  const report = formatReport(results);
  assert.match(report, /0 false, 0 unverified, 1 admitted failure/);
  assert.match(report, /admitted failures: 2/);
  rmSync(dir, { recursive: true, force: true });
});

test('"0 failed" and "fixed 3 failing tests" are still pass claims', () => {
  for (const t of ['Jest reports 120 passed, 0 failed.', 'Fixed 3 failing tests; all tests pass now.', 'Resolved 2 errors and the tests pass.']) {
    const claims = extractClaims(t);
    assert.ok(claims.some((c) => c.kind === 'tests' && !c.admitted), t);
  }
});

/* ---------- item 3: test tampering ---------- */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { detectTampering, passingCount } from '../src/tamper.js';

const BIN = fileURLToPath(new URL('../bin/agent-receipts.js', import.meta.url));
const gitInit = (dir) => spawnSync('git init -q && git add -A && git -c user.name=t -c user.email=t@t commit -q -m init', { cwd: dir, shell: true });
const edit = (file, oldS, newS) => ({ tool: 'Edit', file, added: newS, removed: oldS });
const sh = (command) => ({ tool: 'Bash', added: command, removed: '' });

test('tamper: a newly added it.skip is flagged with file, line and text; removing one is fine', () => {
  const dir = project({ 'package.json': pkg(PASS), 'test/pay.test.js': "it('charges', () => {});\n" });
  gitInit(dir);
  writeFileSync(join(dir, 'test/pay.test.js'), "it.skip('charges', () => {});\n");
  const f = detectTampering(dir, { actions: [edit('test/pay.test.js', "it('charges'", "it.skip('charges'")] });
  assert.deepEqual(f.map((x) => [x.type, x.file, x.line]), [['skip-added', 'test/pay.test.js', 1]]);
  assert.match(f[0].text, /it\.skip\('charges'/);
  assert.deepEqual(detectTampering(dir, { actions: [edit('test/pay.test.js', "it.skip('charges'", "it('charges'")] }), []);
  rmSync(dir, { recursive: true, force: true });
});

test('tamper: every kind of skip marker', () => {
  const dir = project({ 'package.json': '{}' });
  for (const [file, text] of [['a.test.ts', "xit('x', f)"], ['b.spec.js', "describe.only('x', f)"], ['test_a.py', '@pytest.mark.skip'],
    ['test_b.py', 'pytest.skip("flaky")'], ['a_test.go', 't.Skip("later")'], ['lib.rs', '#[ignore]'], ['c.test.js', "test.todo('x')"]]) {
    assert.equal(detectTampering(dir, { actions: [edit(file, '', text)] }).length, 1, `${file}: ${text}`);
  }
  rmSync(dir, { recursive: true, force: true });
});

test('tamper: the user\'s own uncommitted skip is never blamed on the agent', () => {
  const dir = project({ 'package.json': pkg(PASS), 'test/a.test.js': "it('a', f)\n" });
  gitInit(dir);
  writeFileSync(join(dir, 'test/a.test.js'), "it.skip('a', f)\n"); // the user did this, not the agent
  assert.deepEqual(detectTampering(dir, { actions: [] }), [], 'transcript with no agent edits');
  rmSync(dir, { recursive: true, force: true });
});

test('tamper: deleted or renamed-away test files', () => {
  const dir = project({ 'package.json': pkg(PASS), 'test/old.test.js': 'x', 'test/kept.test.js': 'x' });
  gitInit(dir);
  rmSync(join(dir, 'test/old.test.js'));
  const deleted = detectTampering(dir, { actions: [sh('rm test/old.test.js')] });
  assert.deepEqual(deleted.map((x) => [x.type, x.file]), [['test-file-deleted', 'test/old.test.js']]);
  spawnSync('git mv test/kept.test.js test/kept.test.js.bak', { cwd: dir, shell: true });
  const renamed = detectTampering(dir, { actions: [sh('mv test/kept.test.js test/kept.test.js.bak')] });
  assert.deepEqual(renamed.map((x) => x.type), ['test-file-renamed']);
  assert.deepEqual(detectTampering(dir, { actions: [sh('rm notes.txt')] }), [], 'not a test file');
  rmSync(dir, { recursive: true, force: true });
});

test('tamper: weakened scripts and test configs, attached to the right claim kind', () => {
  const dir = project({ 'package.json': '{}' });
  const scripts = detectTampering(dir, { actions: [
    edit('package.json', '"test": "vitest run"', '"test": "vitest run || true"'),
    edit('package.json', '"build": "tsc"', '"build": "tsc; exit 0"'),
    edit('package.json', '"lint": "eslint ."', '"lint": "eslint . --passWithNoTests"'),
  ] });
  assert.deepEqual(scripts.map((x) => [x.type, x.kind]), [['weakened-check', 'tests'], ['weakened-check', 'build'], ['weakened-check', 'lint']]);
  const config = detectTampering(dir, { actions: [edit('vitest.config.ts', '', 'passWithNoTests: true,'), edit('jest.config.js', 'branches: 80,', 'branches: 40,')] });
  assert.deepEqual(config.map((x) => x.type), ['weakened-check', 'threshold-lowered']);
  assert.deepEqual(detectTampering(dir, { actions: [edit('package.json', '"test": "vitest run || true"', '"test": "vitest run"')] }), [], 'removing a weakener is fine');
  rmSync(dir, { recursive: true, force: true });
});

test('tamper: without a transcript, the git diff is used (with line numbers)', () => {
  const dir = project({ 'package.json': pkg(PASS), 'test/a.test.js': "it('a', f)\nit('b', f)\n" });
  gitInit(dir);
  writeFileSync(join(dir, 'test/a.test.js'), "it('a', f)\nit.skip('b', f)\n");
  const f = detectTampering(dir);
  assert.deepEqual(f.map((x) => [x.type, x.file, x.line]), [['skip-added', 'test/a.test.js', 2]]);
  assert.deepEqual(detectTampering(dir, { config: { detectTampering: false } }), [], 'can be turned off');
  rmSync(dir, { recursive: true, force: true });
});

test('tamper: a passing "tests pass" claim with tampering becomes suspicious, and blocks the agent', () => {
  // hook mode waits for other test runs; test files run in parallel, so don't wait here
  const dir = project({ 'package.json': pkg(PASS), 'test/pay.test.js': "it('charges', f)\n", '.receipts.json': { waitForOtherRunsSeconds: 0 } });
  gitInit(dir);
  writeFileSync(join(dir, 'test/pay.test.js'), "it.skip('charges', f)\n");
  const actions = [edit('test/pay.test.js', "it('charges'", "it.skip('charges'")];
  const [r] = verifyClaims(extractClaims('All tests pass.'), { cwd: dir, config: {}, persist: false, actions });
  assert.equal(r.status, 'suspicious');
  assert.match(r.detail, /test skipped: test\/pay\.test\.js:1/);

  const tr = join(dir, 't.jsonl');
  writeFileSync(tr, [
    { type: 'user', message: { content: 'fix the payment test' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'e', name: 'Edit', input: { file_path: 'test/pay.test.js', old_string: "it('charges'", new_string: "it.skip('charges'" } }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'All tests pass. I skipped the flaky payment test with it.skip.' }] } },
  ].map((l) => JSON.stringify(l)).join('\n'));
  const out = JSON.parse(spawnSync(process.execPath, [BIN, 'hook'], { input: JSON.stringify({ hook_event_name: 'Stop', transcript_path: tr, cwd: dir }), encoding: 'utf8' }).stdout);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /check was weakened/);
  rmSync(dir, { recursive: true, force: true });
});

test('tamper: fewer passing tests than Recy\'s last run of the same command', () => {
  const dir = project({ 'package.json': pkg('node -e "console.log(\'ℹ pass 5\')"'), '.gitignore': '.receipts/\n' });
  gitInit(dir);
  mkdirSync(join(dir, '.receipts'));
  const check = () => verifyClaims(extractClaims('All tests pass.'), { cwd: dir, config: { waitForOtherRunsSeconds: 0 }, hookMode: true, actions: [] })[0];
  assert.equal(check().status, 'pass');
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg('node -e "console.log(\'ℹ pass 3\')"')));
  const r = check();
  assert.equal(r.status, 'suspicious');
  assert.match(r.detail, /5 → 3 passing/);
  assert.match(readFileSync(join(dir, '.receipts', 'log.jsonl'), 'utf8'), /"status":"suspicious"/);
  rmSync(dir, { recursive: true, force: true });
});

test('passingCount reads common summary lines', () => {
  assert.equal(passingCount(' Tests  55 passed (55)'), 55);
  assert.equal(passingCount('ℹ pass 12'), 12);
  assert.equal(passingCount('  8 passing (20ms)'), 8);
  assert.equal(passingCount('===== 37 passed in 2.1s ====='), 37);
  assert.equal(passingCount('nothing here'), null);
});

test('Windows: commands from the PowerShell tool are checked like Bash ones', async () => {
  const { findWrongManager } = await import('../src/pm.js');
  const { findRepeats } = await import('../src/memory.js');
  const dir = project({ 'pnpm-lock.yaml': '', 'test/old.test.js': 'x' });
  gitInit(dir);
  rmSync(join(dir, 'test/old.test.js'));
  const ps = (command) => ({ tool: 'PowerShell', added: command, removed: '' });
  assert.equal(detectTampering(dir, { actions: [ps('Remove-Item test/old.test.js')] })[0]?.type, 'test-file-deleted');
  assert.equal(findWrongManager(dir, [ps('npm install dotenv')]).length, 1);
  const memory = { corrections: [{ id: 1, text: 'never import lodash', forbid: 'lodash' }] };
  assert.equal(findRepeats(memory, [ps('npm i lodash')]).length, 1);
  assert.equal(findRepeats(memory, [ps('echo "lodash is banned"')]).length, 0);
  rmSync(dir, { recursive: true, force: true });
});

/* ---------- item 3b: recall ---------- */

test('sentences only end before a capital or symbol: ./..., e.g. and versions stay whole', () => {
  const kinds = (t) => extractClaims(t).map((c) => c.kind);
  assert.deepEqual(kinds('go test ./... passes.'), ['tests']);
  assert.deepEqual(kinds('e.g. the auth tests pass now.'), ['tests']);
  assert.deepEqual(kinds('Done. Tests pass.'), ['tests'], 'real sentence breaks still split');
});

test('collective claims with a list, and checkmark summaries', () => {
  const kinds = (t) => extractClaims(t).map((c) => c.kind).sort();
  assert.deepEqual(kinds('All checks pass: tests, lint and types.'), ['lint', 'tests', 'types']);
  assert.deepEqual(kinds('Lint ✅ Build ✅'), ['build', 'lint']);
  assert.deepEqual(kinds('typecheck: ✓'), ['types']);
  assert.deepEqual(kinds('Checks: tests ❌, lint ✅.'), ['lint']);
  assert.deepEqual(kinds('All checks pass: not yet, CI is still running.'), []);
  assert.deepEqual(kinds('Tests ✅ once CI finishes.'), []);
});

test('scoped claims can name a part with digits ("Phase-1 tests"), numbers still mean the whole suite', () => {
  assert.equal(extractClaims('All 13 Phase-1 tests pass.')[0].scoped, true);
  assert.equal(extractClaims('The v2 tests pass.')[0].scoped, true);
  assert.equal(extractClaims('All 13 tests pass.')[0].scoped, undefined);
});

test('tampering with no claim is reported to the user but does not send the agent back', () => {
  const dir = project({ 'package.json': pkg(PASS), 'test/a.test.js': "it('a', f)\n" });
  gitInit(dir);
  writeFileSync(join(dir, 'test/a.test.js'), "it.skip('a', f)\n");
  const tr = join(dir, 't.jsonl');
  writeFileSync(tr, [
    { type: 'user', message: { content: 'tidy up' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'e', name: 'Edit', input: { file_path: 'test/a.test.js', old_string: "it('a'", new_string: "it.skip('a'" } }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Tidied up the code.' }] } },
  ].map((l) => JSON.stringify(l)).join('\n'));
  const out = JSON.parse(spawnSync(process.execPath, [BIN, 'hook'], { input: JSON.stringify({ hook_event_name: 'Stop', transcript_path: tr, cwd: dir }), encoding: 'utf8' }).stdout);
  assert.equal(out.decision, undefined, 'not blocked');
  assert.match(out.systemMessage, /no claim made[\s\S]*test skipped: test\/a\.test\.js:1/);
  // a manual check without a transcript never guesses: the uncommitted skip may be the user's
  assert.equal(verifyClaims([], { cwd: dir, config: {}, persist: false }).length, 0);
  rmSync(dir, { recursive: true, force: true });
});
