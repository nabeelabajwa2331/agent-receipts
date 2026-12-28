// `check` output formats, --base (pull request diff) and --fail-on, as used by the GitHub Action.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../bin/agent-receipts.js', import.meta.url));
const ACTION = fileURLToPath(new URL('../action.yml', import.meta.url));

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), 'recy-ci-'));
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), typeof c === 'string' ? c : JSON.stringify(c));
  }
  const git = (cmd) => spawnSync(cmd, { cwd: dir, shell: true, encoding: 'utf8' });
  git('git init -q -b main && git add -A && git -c user.name=t -c user.email=t@t commit -q -m base');
  return { dir, git };
}
const run = (dir, message, ...args) => spawnSync(process.execPath, [BIN, 'check', ...args], { cwd: dir, input: message, encoding: 'utf8' });

test('--format json gives a machine-readable result', () => {
  const { dir } = repo({ 'package.json': { scripts: { test: 'node -e "process.exit(1)"' } } });
  const r = run(dir, 'All tests pass.', '--format', 'json');
  const out = JSON.parse(r.stdout);
  assert.equal(r.status, 1);
  assert.equal(out.summary.false, 1);
  assert.equal(out.results[0].status, 'fail');
  assert.equal(out.results[0].kind, 'tests');
  rmSync(dir, { recursive: true, force: true });
});

test('--format markdown gives a step summary, --json-out writes JSON from the same run', () => {
  const { dir } = repo({ 'package.json': { scripts: { test: 'node -e "process.exit(0)"' } } });
  const jsonFile = join(dir, 'out.json');
  const r = run(dir, 'All tests pass.', '--format', 'markdown', '--json-out', jsonFile);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /## 🧾 Recy/);
  assert.match(r.stdout, /\| All tests pass \| ✅ verified \|/);
  assert.equal(JSON.parse(readFileSync(jsonFile, 'utf8')).summary.verified, 1);
  rmSync(dir, { recursive: true, force: true });
});

test('--base checks tampering in the PR diff, and --fail-on picks what fails the job', () => {
  const { dir, git } = repo({ 'package.json': { scripts: { test: 'node -e "process.exit(0)"' } }, 'test/pay.test.js': "it('charges', f)\n" });
  git('git checkout -q -b pr');
  writeFileSync(join(dir, 'test/pay.test.js'), "it.skip('charges', f)\n");
  git('git -c user.name=t -c user.email=t@t commit -qam "skip it"');
  const r = run(dir, 'All tests pass.', '--format', 'json', '--base', 'main');
  const out = JSON.parse(r.stdout);
  assert.equal(out.results[0].status, 'suspicious');
  assert.deepEqual(out.results[0].tamper.map((t) => [t.type, t.file, t.line]), [['skip-added', 'test/pay.test.js', 1]]);
  assert.equal(r.status, 1, 'both (default): suspicious fails the job');
  assert.equal(run(dir, 'All tests pass.', '--base', 'main', '--fail-on', 'false').status, 0, 'only false claims fail');
  assert.equal(run(dir, 'All tests pass.', '--base', 'main', '--fail-on', 'suspicious').status, 1);
  // in a PR, tampering counts even when the description makes no claim
  const noClaim = JSON.parse(run(dir, 'Refactored the payment module.', '--format', 'json', '--base', 'main').stdout);
  assert.equal(noClaim.results[0].status, 'suspicious');
  rmSync(dir, { recursive: true, force: true });
});

test('the action passes the PR description through an environment variable, never inline', () => {
  const yml = readFileSync(ACTION, 'utf8');
  assert.match(yml, /RECY_MESSAGE: \$\{\{ inputs\.message \|\| github\.event\.pull_request\.body \}\}/);
  const script = yml.slice(yml.indexOf('run: |'));
  assert.doesNotMatch(script, /\$\{\{/, 'no ${{ }} expressions inside the shell script');
  assert.match(script, /GITHUB_STEP_SUMMARY/);
});

test('transcript adapters: Claude Code is detected; anything else is read as plain text', async () => {
  const { parseTranscript, ADAPTERS } = await import('../src/transcript.js');
  assert.deepEqual(ADAPTERS.map((a) => a.name), ['claude-code']);
  const cc = parseTranscript([
    JSON.stringify({ type: 'user', message: { content: 'go' } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'All tests pass.' }] } }),
  ].join('\n'));
  assert.equal(cc.agent, 'claude-code');
  assert.equal(cc.finalText, 'All tests pass.');
  for (const key of ['commands', 'actions', 'runs', 'lastEditAt', 'turnStartedAt']) assert.ok(key in cc, key);
  const plain = parseTranscript('Done! All tests pass and I updated src/api.js.');
  assert.equal(plain.agent, 'unknown');
  assert.equal(plain.finalText, 'Done! All tests pass and I updated src/api.js.');
  assert.equal(plain.actions, null, 'no edits known, so tamper checks use the git diff');
});
