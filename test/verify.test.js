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

test('monorepo: runs checks in sub-projects when the root has none', async () => {
  const { detectCommands } = await import('../src/verify.js');
  const root = mkdtempSync(join(tmpdir(), 'receipts-mono-'));
  mkdirSync(join(root, 'server'));
  mkdirSync(join(root, 'client'));
  mkdirSync(join(root, 'node_modules', 'junk'), { recursive: true });
  writeFileSync(join(root, 'server', 'package.json'), JSON.stringify({ scripts: { test: 'vitest run', typecheck: 'tsc' } }));
  writeFileSync(join(root, 'client', 'package.json'), JSON.stringify({ scripts: { test: 'jest', build: 'vite build' } }));
  writeFileSync(join(root, 'node_modules', 'junk', 'package.json'), JSON.stringify({ scripts: { test: 'x' } }));
  const cmds = detectCommands(root);
  assert.match(cmds.tests, /--prefix "server" run --silent test/);
  assert.match(cmds.tests, /--prefix "client" run --silent test/);
  assert.doesNotMatch(cmds.tests, /junk/);
  assert.match(cmds.build, /--prefix "client"/);
  assert.match(cmds.types, /--prefix "server" run --silent typecheck/);
  rmSync(root, { recursive: true, force: true });
});

test('manual checks (no transcript) never claim the agent skipped running something', () => {
  const [r] = verifyClaims(extractClaims('The build succeeds.'), { cwd: dir, config: {} });
  assert.equal(r.ranIt, undefined);
});

function failingProject() {
  const root = mkdtempSync(join(tmpdir(), 'receipts-reuse-'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(1)"' } }));
  return root;
}

test('reuses a passing run by the agent after its last edit (no re-run)', () => {
  const root = failingProject(); // re-running would fail, so a pass proves the run was reused
  const runs = [{ command: 'npm test', ok: true, at: 5 }];
  const [r] = verifyClaims(extractClaims('All tests pass.'), { cwd: root, runs, lastEditAt: 3, config: {} });
  assert.equal(r.status, 'pass');
  assert.equal(r.reused, true);
  rmSync(root, { recursive: true, force: true });
});

test('does not reuse a run that came before the last edit, or a partial run', () => {
  const root = failingProject();
  const before = verifyClaims(extractClaims('All tests pass.'), {
    cwd: root, runs: [{ command: 'npm test', ok: true, at: 2 }], lastEditAt: 4, config: {},
  })[0];
  assert.equal(before.status, 'fail');
  const partial = verifyClaims(extractClaims('All tests pass.'), {
    cwd: root, runs: [{ command: 'npm test -- -t login', ok: true, at: 9 }], lastEditAt: 4, config: {},
  })[0];
  assert.equal(partial.status, 'fail');
  rmSync(root, { recursive: true, force: true });
});

test('claims about specific tests are not called false when the whole suite fails', () => {
  const root = failingProject();
  const claims = extractClaims('The new parser tests pass.');
  assert.equal(claims[0].scoped, true);
  const [r] = verifyClaims(claims, { cwd: root, config: {} });
  assert.equal(r.status, 'unverified');
  const [all] = verifyClaims(extractClaims('All tests pass.'), { cwd: root, config: {} });
  assert.equal(all.status, 'fail');
  rmSync(root, { recursive: true, force: true });
});

test('monorepo: only sub-projects with changes are checked', async () => {
  const { detectPlan } = await import('../src/verify.js');
  const root = mkdtempSync(join(tmpdir(), 'receipts-changed-'));
  for (const d of ['server', 'client']) {
    mkdirSync(join(root, d));
    writeFileSync(join(root, d, 'package.json'), JSON.stringify({ scripts: { test: 'x' } }));
  }
  spawnSync('git init -q && git add -A && git -c user.name=t -c user.email=t@t commit -q -m init', { cwd: root, shell: true });
  writeFileSync(join(root, 'server', 'index.js'), 'changed');
  const plan = detectPlan(root);
  assert.match(plan.cmds.tests, /server/);
  assert.doesNotMatch(plan.cmds.tests, /client/);
  assert.deepEqual(plan.scope.skipped, ['client']);
  rmSync(root, { recursive: true, force: true });
});

test('transcript records each command outcome and the last edit', () => {
  const lines = [
    { type: 'user', message: { content: 'fix it' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Edit', input: { file_path: 'x.js', old_string: '1', new_string: '2' } }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'npm test' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'b', content: '3 passed' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'c', name: 'Bash', input: { command: 'npm run lint' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c', is_error: true, content: 'Exit code 1' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } },
  ];
  const t = parseTranscript(lines.map((l) => JSON.stringify(l)).join('\n'));
  assert.deepEqual(t.runs.map((r) => [r.command, r.ok]), [['npm test', true], ['npm run lint', false]]);
  assert.ok(t.runs[0].at > t.lastEditAt);
});
