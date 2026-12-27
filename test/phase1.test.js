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
