// The project's package manager: detected from its files, used for Recy's own checks, and
// enforced automatically when the agent installs with a different one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { detectPackageManager, scriptCommand, findWrongManager } from '../src/pm.js';
import { formatReport } from '../src/report.js';

const BIN = fileURLToPath(new URL('../bin/agent-receipts.js', import.meta.url));
function project(files) {
  const dir = mkdtempSync(join(tmpdir(), 'recy-pm-'));
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), c);
  }
  return dir;
}
const bash = (added) => ({ tool: 'Bash', added, removed: '' });

test('detects the package manager from lockfiles and the packageManager field', () => {
  const cases = [
    [{ 'pnpm-lock.yaml': '' }, 'pnpm'],
    [{ 'yarn.lock': '' }, 'yarn'],
    [{ 'bun.lock': '' }, 'bun'],
    [{ 'package-lock.json': '{}' }, 'npm'],
    [{ 'package.json': JSON.stringify({ packageManager: 'pnpm@9.1.0' }), 'package-lock.json': '{}' }, 'pnpm'],
  ];
  for (const [files, want] of cases) {
    const dir = project(files);
    assert.equal(detectPackageManager(dir)?.manager, want, JSON.stringify(files));
    rmSync(dir, { recursive: true, force: true });
  }
  const none = project({ 'package.json': '{}' });
  assert.equal(detectPackageManager(none), null, 'no lockfile: unknown');
  const mixed = project({ 'pnpm-lock.yaml': '', 'package-lock.json': '{}' });
  assert.equal(detectPackageManager(mixed), null, 'two lockfiles: already mixed, so no guess');
  rmSync(none, { recursive: true, force: true });
  rmSync(mixed, { recursive: true, force: true });
});

test('a sub-project uses its own lockfile, else the root one', () => {
  const dir = project({ 'pnpm-lock.yaml': '', 'server/yarn.lock': '', 'client/package.json': '{}' });
  assert.equal(detectPackageManager(dir, 'server').manager, 'yarn');
  assert.equal(detectPackageManager(dir, 'client').manager, 'pnpm');
  rmSync(dir, { recursive: true, force: true });
});

test('checks run with the project manager, or npm when unknown', () => {
  assert.equal(scriptCommand(null, '', 'test'), 'npm run --silent test');
  assert.equal(scriptCommand('npm', 'server', 'test'), 'npm --prefix "server" run --silent test');
  // pnpm/yarn/bun are only used when installed on this machine; otherwise npm is the safe fallback
  for (const m of ['pnpm', 'yarn', 'bun']) {
    const cmd = scriptCommand(m, '', 'test');
    const has = spawnSync(m, ['--version'], { shell: true }).status === 0;
    assert.ok(has ? cmd.startsWith(m) : cmd === 'npm run --silent test', `${m}: ${cmd}`);
  }
});

test('flags installing with another manager than the project uses', () => {
  const dir = project({ 'pnpm-lock.yaml': '' });
  const wrong = (cmd) => findWrongManager(dir, [bash(cmd)]).map((h) => h.correction.forbid);
  assert.deepEqual(wrong('npm install dotenv'), ['npm']);
  assert.deepEqual(wrong('npm i -D vitest'), ['npm']);
  assert.deepEqual(wrong('yarn add lodash'), ['yarn']);
  assert.deepEqual(wrong('yarn'), ['yarn']);
  assert.deepEqual(wrong('cd src && bun add zod'), ['bun']);
  // not installs, or the right manager, or only text
  for (const ok of ['pnpm add dotenv', 'npx prettier --write .', 'npm run build', 'npm --version', 'echo "npm install x"', 'git commit -m "npm install fix"', 'yarnpkg-cli']) {
    assert.deepEqual(wrong(ok), [], ok);
  }
  assert.deepEqual(findWrongManager(dir, [bash('npm install x')], { enforcePackageManager: false }), [], 'can be turned off');
  rmSync(dir, { recursive: true, force: true });
});

test('a project with no lockfile is never enforced', () => {
  const dir = project({ 'package.json': '{}' });
  assert.deepEqual(findWrongManager(dir, [bash('yarn add x'), bash('npm install y')]), []);
  rmSync(dir, { recursive: true, force: true });
});

test('the report explains where the rule comes from', () => {
  const dir = project({ 'pnpm-lock.yaml': '' });
  const out = formatReport([], findWrongManager(dir, [bash('npm install dotenv')]));
  assert.match(out, /this project uses pnpm \(pnpm-lock\.yaml\), but your Bash call used npm: `npm install dotenv`\. Use pnpm instead\./);
  rmSync(dir, { recursive: true, force: true });
});

test('the Stop hook blocks a wrong-manager install, once, even with a typed correction too', () => {
  const dir = project({ 'pnpm-lock.yaml': '', '.receipts/memory.json': JSON.stringify({ corrections: [{ id: 1, text: 'use pnpm instead of npm', prefer: 'pnpm', forbid: 'npm' }] }) });
  const tr = join(dir, 't.jsonl');
  writeFileSync(tr, [
    { type: 'user', message: { content: 'add dotenv' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'npm install dotenv' } }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Added dotenv.' }] } },
  ].map((l) => JSON.stringify(l)).join('\n'));
  const out = spawnSync(process.execPath, [BIN, 'hook'], {
    input: JSON.stringify({ hook_event_name: 'Stop', transcript_path: tr, cwd: dir }), encoding: 'utf8',
  }).stdout;
  const r = JSON.parse(out);
  assert.equal(r.decision, 'block');
  assert.equal((r.reason.match(/Repeated mistake/g) || []).length, 1, 'reported once, not twice');
  rmSync(dir, { recursive: true, force: true });
});
