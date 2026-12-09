// Go, Rust and Makefile projects, and telling this project's test runs apart from other projects'.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectCommands, belongsToProject } from '../src/verify.js';

function dirWith(files) {
  const dir = mkdtempSync(join(tmpdir(), 'recy-lang-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

test('Go projects: go test / go build / go vet', () => {
  const dir = dirWith({ 'go.mod': 'module example.com/x\n' });
  const c = detectCommands(dir);
  assert.equal(c.tests, 'go test ./...');
  assert.equal(c.build, 'go build ./...');
  assert.equal(c.lint, 'go vet ./...');
  rmSync(dir, { recursive: true, force: true });
});

test('Rust projects: cargo test / cargo build (no optional tools like clippy)', () => {
  const dir = dirWith({ 'Cargo.toml': '[package]\nname = "x"\n' });
  const c = detectCommands(dir);
  assert.equal(c.tests, 'cargo test --quiet');
  assert.equal(c.build, 'cargo build --quiet');
  assert.equal(c.lint, undefined);
  rmSync(dir, { recursive: true, force: true });
});

test('Makefile targets, and sub-projects in other languages', () => {
  const dir = dirWith({ Makefile: 'VAR := 1\ntest:\n\tgo test\nlint:\n\techo ok\n' });
  const c = detectCommands(dir);
  assert.equal(c.tests, 'make test');
  assert.equal(c.lint, 'make lint');
  assert.equal(c.build, undefined); // "VAR :=" is a variable, not a target
  rmSync(dir, { recursive: true, force: true });

  const mono = dirWith({ 'api/go.mod': 'module x\n', 'web/package.json': JSON.stringify({ scripts: { test: 'jest' } }) });
  const m = detectCommands(mono);
  assert.match(m.tests, /cd "api" && go test \.\/\.\.\./);
  assert.match(m.tests, /--prefix "web"/);
  rmSync(mono, { recursive: true, force: true });
});

test('a test run in another project is not mistaken for one in this project', () => {
  const root = join(tmpdir(), 'My Project');
  const other = join(tmpdir(), 'Other Project');
  const run = (cmd) => belongsToProject({ pid: 999999, ppid: 0, cmd }, new Map(), root);
  assert.equal(run(`"node" "${join(root, 'test', 'a.test.js')}" vitest`), true, 'path inside this project');
  assert.equal(run(`"node" "${join(other, 'test', 'a.test.js')}" vitest`), false, 'path in another project');
  assert.equal(run('vitest run'), true, 'no path at all: assume it is here and wait');
  assert.equal(run(`node ${join(tmpdir(), 'My')} vitest`), true, 'a path cut off at a space proves nothing');
});
