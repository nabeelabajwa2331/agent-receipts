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

test('skips questions, instructions, other people\'s work and later contradictions', () => {
  for (const text of [
    'Can you check whether the tests pass?',
    'Run npm test to make sure all tests pass.',
    'You updated package.json earlier, so I left it alone.',
    'Tests pass on Node 18, but I didn\'t verify that.',
    'Before my change, all tests passed, but now 3 fail.',
  ]) assert.deepEqual(extractClaims(text), [], text);
});

test('understands tool output formats, lists and "in <file>"', () => {
  const got = (t) => extractClaims(t).map((c) => c.file || c.kind).sort();
  assert.deepEqual(got('pytest: 37 passed, 0 failed.'), ['tests']);
  assert.deepEqual(got('All green: tests and lint both pass.'), ['lint', 'tests']);
  assert.deepEqual(got('I edited `src/a.ts` and `src/b.ts`.'), ['src/a.ts', 'src/b.ts']);
  assert.deepEqual(got('Fixed the login bug in auth.js.'), ['auth.js']);
});

test('files in a list are quoted with their verb', () => {
  const quotes = extractClaims('I updated src/api.js and src/auth.js.').map((c) => c.quote);
  assert.deepEqual(quotes, ['updated src/api.js', 'updated src/auth.js']);
});

test('detects dot-files', () => {
  const files = (t) => extractClaims(t).map((c) => c.file);
  assert.deepEqual(files('I updated .gitignore.'), ['.gitignore']);
  assert.deepEqual(files('Created .env.local and edited config/.eslintrc.json.'), ['.env.local', 'config/.eslintrc.json']);
  assert.deepEqual(files('I updated src/api.js.'), ['src/api.js']);
});

test('quotes never contain stray backticks', () => {
  assert.equal(extractClaims('Verified: `vitest` really passed.')[0].quote.includes('`'), false);
});

test('code words like `.skip`, .only and .bak are not file claims; real dot-files are', () => {
  const files = (t) => extractClaims(t).map((c) => c.file);
  assert.deepEqual(files('Flagged: newly added `.skip`, `.only`, `xit`; or test files renamed away (to `.bak`).'), []);
  assert.deepEqual(files('I updated .gitignore and created .env.example.'), ['.gitignore', '.env.example']);
  assert.deepEqual(files('Added a new .prettierrc and edited config/.eslintrc.json.'), ['.prettierrc', 'config/.eslintrc.json']);
  assert.deepEqual(files('I updated docs/guide.markdown.'), ['docs/guide.markdown']);
});

test('method calls and properties like `it.skip` or console.log are not file claims', () => {
  const files = (t) => extractClaims(t).map((c) => c.file);
  assert.deepEqual(files('The PR added `it.skip` to the payment test.'), []);
  assert.deepEqual(files('Removed the console.log calls and added res.status checks.'), []);
  assert.deepEqual(files('Updated package-lock.json, vitest.config.ts and src/it.skip.'), ['package-lock.json', 'vitest.config.ts', 'src/it.skip']);
  assert.deepEqual(files('I updated auth.js and README.md.'), ['auth.js', 'README.md']);
});
