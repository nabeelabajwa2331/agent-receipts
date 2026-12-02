import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractClaims } from '../src/claims.js';

const kinds = (text) => extractClaims(text).map((c) => c.kind);

test('detects confident claims', () => {
  assert.deepEqual(kinds('Done! All tests pass now.'), ['tests']);
  assert.deepEqual(kinds('The build succeeds and lint is clean.'), ['build', 'lint']);
  assert.deepEqual(kinds('42/42 tests passing, no type errors.'), ['tests', 'types']);
});

test('ignores hedged or negative statements', () => {
  assert.deepEqual(kinds('Tests should pass once you install deps.'), []);
  assert.deepEqual(kinds("I couldn't get the tests to pass."), []);
  assert.deepEqual(kinds("The build doesn't succeed yet."), []);
});

test('extracts file claims and skips versions/urls', () => {
  const claims = extractClaims('I updated `src/app.js` and created utils/math.ts. Updated 1.2.3.');
  assert.deepEqual(
    claims.filter((c) => c.kind === 'file').map((c) => c.file),
    ['src/app.js', 'utils/math.ts']
  );
});
