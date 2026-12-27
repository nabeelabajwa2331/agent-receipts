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
