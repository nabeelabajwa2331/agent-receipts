// Behaviour added after real-project reviews: targeted checks, safe runs, readable failures,
// caching, init/uninstall, and environment settings that need approval.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { extractClaims } from '../src/claims.js';
import { verifyClaims, excerpt } from '../src/verify.js';
import { formatReport } from '../src/report.js';
import { trust } from '../src/trust.js';

const BIN = fileURLToPath(new URL('../bin/agent-receipts.js', import.meta.url));
let root;
let home;

before(() => {
  root = mkdtempSync(join(tmpdir(), 'recy-safety-'));
  home = join(root, 'home');
  process.env.AGENTRECEIPTS_HOME = home;
});
after(() => rmSync(root, { recursive: true, force: true }));

function project(name, files) {
  const dir = join(root, name);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return dir;
}
const pkg = (test) => ({ scripts: { test } });
const PASS = 'node -e "process.exit(0)"';
const FAIL = 'node -e "process.exit(1)"';

test('"Client tests passed" checks only client/, so a broken server is not pinned on it', () => {
  const dir = project('mono', { 'client/package.json': pkg(PASS), 'server/package.json': pkg(FAIL) });
  const claims = extractClaims('Client tests passed: 3 files, 55 tests.');
  assert.equal(claims[0].target, 'client');
  const [r] = verifyClaims(claims, { cwd: dir, config: {} });
  assert.equal(r.status, 'pass');
  assert.match(r.command, /client/);
  assert.doesNotMatch(r.command, /server/);
});

test('"I can\'t say whether the server tests pass" is not a claim', () => {
  assert.deepEqual(extractClaims("I can't say whether the server tests pass."), []);
});

test('failure report: exit code, summary line, real error, and a saved full log', () => {
  const script = "console.log('Test Files  1 failed | 2 passed (3)'); console.error('AssertionError: expected 200 to be 401'); for (let i = 0; i < 30; i++) console.error('  ' + (60 + i) + '| data: { orderNumber: 1 }'); process.exit(3)";
  const dir = project('report', { 'package.json': pkg(`node -e "${script}"`) });
  const [r] = verifyClaims(extractClaims('All tests pass.'), { cwd: dir, config: {} });
  assert.equal(r.status, 'fail');
  assert.match(r.detail, /exit code 3/);
  assert.match(r.detail, /Test Files {2}1 failed/);
  assert.match(r.detail, /expected 200 to be 401/);
  assert.doesNotMatch(r.detail, /\d+\| data:/); // no source-code frames
  const log = r.detail.match(/Full log: (.+)$/m)[1];
  assert.ok(existsSync(log), 'full log is saved');
  assert.match(readFileSync(log, 'utf8'), /orderNumber/);
});

test('excerpt drops code frames and keeps the summary', () => {
  const out = ['FAIL src/order.test.ts > creates order', '  64| const x = 1', '> 65| data: { orderNumber: 1 }', '    |   ^',
    ...Array.from({ length: 25 }, (_, i) => `    at fn${i} (file.js:${i})`), 'Tests  1 failed | 54 passed (55)'].join('\n');
  const e = excerpt(out);
  assert.match(e, /Tests {2}1 failed/);
  assert.match(e, /FAIL src\/order.test.ts/);
  assert.doesNotMatch(e, /65\| data/);
});

test('an environmental failure (e.g. DB locked) is retried once before blaming the agent', () => {
  const counter = join(root, 'flaky-count');
  const script = `const fs=require('fs');const f=${JSON.stringify(counter)};const n=fs.existsSync(f)?+fs.readFileSync(f,'utf8'):0;fs.writeFileSync(f,String(n+1));if(n===0){console.error('Error: SQLITE_BUSY: database is locked');process.exit(1)}`;
  const dir = project('flaky', { 'package.json': pkg(`node -e "${script.replace(/"/g, '\\"')}"`) });
  const [r] = verifyClaims(extractClaims('All tests pass.'), { cwd: dir, config: {} });
  assert.equal(r.status, 'pass');
  assert.match(r.detail, /flaky/);
});

test('a real failure is not retried', () => {
  const counter = join(root, 'real-count');
  const script = `const fs=require('fs');const f=${JSON.stringify(counter)};fs.appendFileSync(f,'x');process.exit(1)`;
  const dir = project('realfail', { 'package.json': pkg(`node -e "${script.replace(/"/g, '\\"')}"`) });
  const [r] = verifyClaims(extractClaims('All tests pass.'), { cwd: dir, config: {} });
  assert.equal(r.status, 'fail');
  assert.equal(readFileSync(counter, 'utf8'), 'x');
});

test('same code as the last check: the earlier result is reused instead of re-running', () => {
  const counter = join(root, 'cache-count');
  const script = `require('fs').appendFileSync(${JSON.stringify(counter)},'x')`;
  const dir = project('cache', { 'package.json': pkg(`node -e "${script.replace(/"/g, '\\"')}"`), '.gitignore': '.receipts/\n' });
  spawnSync('git init -q && git add -A && git -c user.name=t -c user.email=t@t commit -q -m init', { cwd: dir, shell: true });
  mkdirSync(join(dir, '.receipts'));
  // hook mode waits for other test runs; test files run in parallel, so don't wait here
  const run = () => verifyClaims(extractClaims('All tests pass.'), { cwd: dir, config: { waitForOtherRunsSeconds: 0 }, hookMode: true })[0];
  assert.equal(run().status, 'pass');
  const second = run();
  assert.equal(second.cached, true);
  assert.equal(readFileSync(counter, 'utf8'), 'x', 'second check did not run the tests');
  writeFileSync(join(dir, 'new.js'), 'changed');
  assert.notEqual(run().cached, true);
  assert.equal(readFileSync(counter, 'utf8'), 'xx', 'a code change triggers a fresh run');
  assert.match(readFileSync(join(dir, '.receipts', 'log.jsonl'), 'utf8'), /"cached":true/);
});

test('does not start a second test run while another one is going', async () => {
  const dir = project('busy', { 'package.json': pkg(PASS) });
  // A long-running process that looks like a test runner, working in this project.
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', 'vitest'], { cwd: dir, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 500));
  try {
    const [r] = verifyClaims(extractClaims('All tests pass.'), {
      cwd: dir, config: { waitForOtherRunsSeconds: 1 }, hookMode: true, persist: false,
    });
    assert.equal(r.status, 'unverified');
    assert.match(r.detail, /Another test run is still going/);
  } finally {
    other.kill();
  }
});

test('env settings in .receipts.json need approval, then apply to Recy\'s runs', () => {
  const dir = project('env', { 'package.json': pkg(`node -e "process.exit(process.env.RECY_DB === 'test_recy' ? 0 : 1)"`) });
  const config = { env: { RECY_DB: 'test_recy' } };
  const [unapproved] = verifyClaims(extractClaims('All tests pass.'), { cwd: dir, config });
  assert.equal(unapproved.status, 'unverified');
  assert.match(unapproved.detail, /environment variables you haven't approved/);
  trust(dir, { commands: {}, env: config.env });
  const [approved] = verifyClaims(extractClaims('All tests pass.'), { cwd: dir, config });
  assert.equal(approved.status, 'pass');
});

test('"said this without running a check" only appears on claims that did not hold up', () => {
  const claim = { kind: 'tests', quote: 'tests pass' };
  assert.doesNotMatch(formatReport([{ claim, status: 'pass', detail: 'ok', ranIt: false }]), /without running/);
  assert.match(formatReport([{ claim, status: 'fail', detail: 'no', ranIt: false }]), /without running a check/);
});

test('init shows what it installed, warns about shared test databases; uninstall removes it', () => {
  const dir = project('initproj', { 'package.json': pkg('jest --runInBand') });
  const env = { ...process.env, AGENTRECEIPTS_HOME: home };
  const run = (...a) => spawnSync(process.execPath, [BIN, ...a], { cwd: dir, encoding: 'utf8', env }).stdout;
  const first = run('init');
  assert.match(first, /Stop \(added\)/);
  assert.match(first, /shared database/);
  assert.match(run('init'), /already installed[\s\S]*Stop and UserPromptSubmit run: node/);
  assert.match(run('init', '--force'), /reinstalled/);
  assert.match(run('uninstall'), /Removed 2 Recy hook/);
  const settings = JSON.parse(readFileSync(join(dir, '.claude', 'settings.json'), 'utf8'));
  assert.deepEqual(settings.hooks, {});
});

test('"All tests pass" checks every part, even ones without changes; plain "tests pass" only changed parts', () => {
  const dir = project('whole', { 'client/package.json': pkg(PASS), 'server/package.json': pkg(FAIL) });
  spawnSync('git init -q && git add -A && git -c user.name=t -c user.email=t@t commit -q -m init', { cwd: dir, shell: true });
  writeFileSync(join(dir, 'client', 'x.js'), 'changed');
  const [all] = verifyClaims(extractClaims('All tests pass.'), { cwd: dir, config: {} });
  assert.equal(all.status, 'fail');
  assert.match(all.command, /server/);
  const [plain] = verifyClaims(extractClaims('Tests pass now.'), { cwd: dir, config: {} });
  assert.equal(plain.status, 'pass');
  assert.match(plain.detail, /skipped server/);
  assert.equal(extractClaims('Client tests passed.')[0].quote, 'Client tests passed');
});

test('excerpt never shows passing tests as errors, even ones named "...failure..."', () => {
  const out = [
    ...Array.from({ length: 25 }, (_, i) => `✔ handles failure case ${i} (2ms)`),
    'ℹ fail 1',
    '✖ order total includes tax',
    "  AssertionError [ERR_ASSERTION]: expected total 125 (with tax), got 120",
  ].join('\n');
  const e = excerpt(out);
  assert.match(e, /expected total 125/);
  assert.match(e, /✖ order total/);
  assert.doesNotMatch(e, /✔/);
});

test('a piped or chained command is never reused as proof (its exit code is not the tests\')', () => {
  const dir = project('pipes', { 'package.json': pkg(FAIL) }); // re-running fails, so "pass" would mean reuse
  const claim = () => extractClaims('All tests pass.');
  for (const command of ['npm test | tail -5', 'npm test 2>&1 | Select-String fail', 'npm test; echo done', 'npm test || true', 'npm test &']) {
    const [r] = verifyClaims(claim(), { cwd: dir, config: {}, runs: [{ command, ok: true, at: 9 }], lastEditAt: 1 });
    assert.equal(r.status, 'fail', command);
  }
  for (const command of ['npm test', 'npm test 2>&1', 'cd . && npm test']) {
    const [r] = verifyClaims(claim(), { cwd: dir, config: {}, runs: [{ command, ok: true, at: 9 }], lastEditAt: 1 });
    assert.equal(r.reused, true, command);
  }
});

test('git-ignored and already-committed files are checked on disk against the turn start', () => {
  const dir = project('ignored', { '.gitignore': '.receipts.json\n', 'src/a.js': 'a' });
  spawnSync('git init -q && git add -A && git -c user.name=t -c user.email=t@t commit -q -m init', { cwd: dir, shell: true });
  const since = Date.now() - 1000;
  writeFileSync(join(dir, '.receipts.json'), '{}');
  const [ignored] = verifyClaims(extractClaims('I created .receipts.json.'), { cwd: dir, config: {}, since });
  assert.equal(ignored.status, 'pass');
  assert.match(ignored.detail, /git-ignored/);
  const [old] = verifyClaims(extractClaims('I created .receipts.json.'), { cwd: dir, config: {}, since: Date.now() + 60000 });
  assert.equal(old.status, 'fail');
  const [noTranscript] = verifyClaims(extractClaims('I created .receipts.json.'), { cwd: dir, config: {} });
  assert.equal(noTranscript.status, 'unverified');
  // edited and committed during the turn: git shows nothing, but it did change
  writeFileSync(join(dir, 'src', 'a.js'), 'b');
  spawnSync('git -c user.name=t -c user.email=t@t commit -qam edit', { cwd: dir, shell: true });
  const [committed] = verifyClaims(extractClaims('I updated src/a.js.'), { cwd: dir, config: {}, since });
  assert.equal(committed.status, 'pass');
  assert.match(committed.detail, /already committed/);
});

test('"added X to Y": Y is the file, X is just content', () => {
  const files = (t) => extractClaims(t).map((c) => c.file);
  assert.deepEqual(files('I added zod.parse to src/api.ts.'), ['src/api.ts']);
  assert.deepEqual(files('Added TEST_DATABASE_URL to .receipts.json.'), ['.receipts.json']);
  assert.deepEqual(files('I added src/new.ts.'), ['src/new.ts']);
});

test('init suggests the database variable the project actually uses', () => {
  const dir = project('dbname', { 'server/package.json': pkg('vitest run --maxWorkers=1'), 'server/.env.test': 'TEST_DATABASE_URL=postgres://x' });
  const out = spawnSync(process.execPath, [BIN, 'init'], { cwd: dir, encoding: 'utf8', env: { ...process.env, AGENTRECEIPTS_HOME: home } }).stdout;
  assert.match(out, /"TEST_DATABASE_URL"/);
  assert.match(out, /add \.receipts\.json to \.gitignore/);
});

test('init does not warn about a shared database once a separate one is configured and approved', () => {
  const dir = project('dbdone', {
    'server/package.json': pkg('vitest run --maxWorkers=1'),
    '.receipts.json': { env: { TEST_DATABASE_URL: 'postgres://localhost/x_recy' } },
  });
  const env = { ...process.env, AGENTRECEIPTS_HOME: home };
  const init = () => spawnSync(process.execPath, [BIN, 'init', '--force'], { cwd: dir, encoding: 'utf8', env }).stdout;
  assert.match(init(), /isn't approved yet/);
  spawnSync(process.execPath, [BIN, 'trust', '--yes'], { cwd: dir, encoding: 'utf8', env });
  const out = init();
  assert.match(out, /✓ Recy runs your tests on its own database \(TEST_DATABASE_URL/);
  assert.doesNotMatch(out, /shared database or a single worker/);
});

test('manual checks are logged too, marked as such, with local times in `log`', () => {
  const dir = project('logcheck', { 'package.json': pkg(PASS) });
  mkdirSync(join(dir, '.receipts'));
  spawnSync(process.execPath, [BIN, 'check', 'All tests pass.'], { cwd: dir, encoding: 'utf8' });
  const out = spawnSync(process.execPath, [BIN, 'log'], { cwd: dir, encoding: 'utf8' }).stdout;
  assert.match(out, /✅ "All tests pass".*\[manual check\]/);
  const local = new Date();
  assert.match(out, new RegExp(`^${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, '0')}`));
});

test('a test run is found in the project even when its path goes through a link (macOS /var -> /private/var)', async () => {
  const { inProject } = await import('../src/verify.js');
  const { symlinkSync, mkdtempSync: mk, mkdirSync: md, rmSync: rm } = await import('node:fs');
  const { tmpdir: td } = await import('node:os');
  const base = mk(join(td(), 'recy-link-'));
  const real = join(base, 'real-project');
  md(join(real, 'src'), { recursive: true });
  const link = join(base, 'linked-project');
  symlinkSync(real, link, 'junction'); // a junction on Windows, a symlink elsewhere
  // lsof / /proc report the real folder; Recy was given the linked path
  assert.equal(inProject(join(real, 'src'), link), true);
  assert.equal(inProject(link, real), true);
  assert.equal(inProject(join(base, 'other-project'), link), false);
  rm(base, { recursive: true, force: true });
});
