import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { extractClaims } from '../src/claims.js';
import { verifyClaims, excerpt } from '../src/verify.js';
import { parseTranscript } from '../src/transcript.js';

let dir;

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'receipts-'));
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      scripts: {
        test: 'node -e "console.log(\'1 failing\'); process.exit(1)"',
        build: 'node -e "process.exit(0)"',
      },
    })
  );
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'old.js'), 'x');
  const git = (...a) => spawnSync('git', a, { cwd: dir });
  git('init', '-q');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  writeFileSync(join(dir, 'src', 'new.js'), 'y');
});

after(() => rmSync(dir, { recursive: true, force: true }));

const verify = (text, commandsRun = []) =>
  verifyClaims(extractClaims(text), { cwd: dir, commandsRun });

test('catches a false "tests pass" claim', () => {
  const [r] = verify('All tests pass.');
  assert.equal(r.status, 'fail');
  assert.equal(r.ranIt, false);
});

test('confirms a true "build succeeds" claim', () => {
  const [r] = verify('The build succeeds.', ['npm run build']);
  assert.equal(r.status, 'pass');
  assert.equal(r.ranIt, true);
});

test('checks file claims against git', () => {
  const results = verify('I created src/new.js, updated src/old.js and added src/ghost.js.');
  assert.deepEqual(results.map((r) => r.status), ['pass', 'fail', 'fail']);
});

test('parses the last turn of a transcript', () => {
  const lines = [
    { type: 'user', message: { role: 'user', content: 'old prompt' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'old answer, tests pass' }] } },
    { type: 'user', message: { role: 'user', content: 'fix the bug' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Fixed. Build succeeds.' }] } },
  ];
  const { finalText, commands } = parseTranscript(lines.map((l) => JSON.stringify(l)).join('\n'));
  assert.equal(finalText, 'Fixed. Build succeeds.');
  assert.deepEqual(commands, ['npm test']);
});

test('failure excerpt keeps the real error, not just stack frames', () => {
  const nodeFailure = [
    'node:assert:128',
    '  throw new AssertionError(obj);',
    'AssertionError [ERR_ASSERTION]: auth.test: expected 200, got 401',
    ...Array.from({ length: 20 }, (_, i) => `    at frame${i} (node:internal/modules/cjs/loader:${i})`),
    'Node.js v26.5.1',
  ].join('\r\n');
  const out = excerpt(nodeFailure);
  assert.match(out, /expected 200, got 401/);
  assert.doesNotMatch(out, /at frame/);
  assert.equal(excerpt('short\noutput'), 'short\noutput');
});
