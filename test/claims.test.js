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

test('ignores claims the agent is only quoting', () => {
  const msg = [
    'I tested these cases in a sample project:',
    '| "I updated src/auth.js" (missing) | caught |',
    '| “I updated src/api.js” (edited) | verified |',
    '> All tests pass',
    '```',
    'Done! The build succeeds.',
    '```',
  ].join('\n');
  assert.deepEqual(extractClaims(msg), []);
});

test('still detects real claims next to quotes, and quoted bare filenames', () => {
  const kinds = extractClaims('I updated "config.json" and all tests pass.').map((c) => c.file || c.kind);
  assert.deepEqual(kinds.sort(), ['config.json', 'tests']);
});
