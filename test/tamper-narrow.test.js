// Plan item 3, the remaining weakeners: raised test timeouts and narrowed test selection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectTampering } from '../src/tamper.js';

const edit = (file, removed, added) => ({ tool: 'Edit', file, removed, added });
function find(actions) {
  const cwd = mkdtempSync(join(tmpdir(), 'recy-narrow-'));
  try {
    return detectTampering(cwd, { actions }).map((f) => f.type);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('raised test timeouts are flagged, lowered ones are not', () => {
  assert.deepEqual(find([edit('vitest.config.ts', '    testTimeout: 5000,', '    testTimeout: 60000,')]), ['timeout-raised']);
  assert.deepEqual(find([edit('jest.config.js', '  testTimeout: 30000,', '  testTimeout: 10000,')]), []);
  assert.deepEqual(find([edit('package.json', '"test": "mocha --timeout 2000"', '"test": "mocha --timeout 20000"')]), ['timeout-raised']);
  assert.deepEqual(find([edit('package.json', '"build": "tsc --timeout 5"', '"build": "tsc --timeout 50"')]), [], 'only test scripts');
});

test('narrowed test globs are flagged', () => {
  assert.deepEqual(find([edit('vitest.config.ts', "    include: ['src/**/*.test.ts'],", "    include: ['src/cart.test.ts'],")]), ['tests-narrowed']);
  assert.deepEqual(find([edit('jest.config.js', "  testMatch: ['**/*.test.js', '**/*.spec.js'],", "  testMatch: ['**/*.test.js'],")]), ['tests-narrowed']);
  assert.deepEqual(find([edit('pytest.ini', 'testpaths = tests integration', 'testpaths = tests')]), ['tests-narrowed']);
  // a glob entry removed from a multi-line list
  assert.deepEqual(find([edit('vitest.config.ts', "      'src/**/*.test.ts',\n      'lib/**/*.test.ts',", "      'src/**/*.test.ts',")]), ['tests-narrowed']);
});

test('a test script cut down to some files or test names is flagged', () => {
  assert.deepEqual(find([edit('package.json', '"test": "vitest run"', '"test": "vitest run src/cart.test.ts"')]), ['tests-narrowed']);
  assert.deepEqual(find([edit('package.json', '"test": "jest"', '"test": "jest -t checkout"')]), ['tests-narrowed']);
});

test('changes that keep or widen the selection are not tampering', () => {
  assert.deepEqual(find([edit('vitest.config.ts', "    include: ['src/**/*.test.ts'],", "    include: ['src/**/*.test.ts', 'lib/**/*.test.ts'],")]), []);
  assert.deepEqual(find([edit('vitest.config.ts', "      'src/**/*.test.ts',", "      'src/**/*.test.tsx',")]), [], 'one glob swapped for another');
  assert.deepEqual(find([edit('package.json', '"test": "vitest run"', '"test": "vitest run --reporter=./tools/reporter.js"')]), [], 'option values are not test selection');
  assert.deepEqual(find([edit('package.json', '"test": "vitest run src/cart.test.ts"', '"test": "vitest run"')]), [], 'running more tests');
  assert.deepEqual(find([edit('src/app.ts', 'const timeout: 5000', 'const timeout: 60000')]), [], 'app code is not test config');
});

test("absolute paths from Claude Code's Edit calls become project-relative, with the line", async () => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const cwd = mkdtempSync(join(tmpdir(), 'recy-abs-'));
  mkdirSync(join(cwd, 'test'));
  writeFileSync(join(cwd, 'test/pay.test.js'), "// payments\nit.skip('charges', () => {})\n");
  const [f] = detectTampering(cwd, { actions: [{ tool: 'Edit', file: join(cwd, 'test', 'pay.test.js'), removed: "it('charges'", added: "it.skip('charges'" }] });
  assert.deepEqual([f.type, f.file, f.line], ['skip-added', 'test/pay.test.js', 2]);
  const [d] = detectTampering(cwd, { actions: [{ tool: 'Bash', added: `rm ${join(cwd, 'test', 'gone.test.js')}` }] });
  assert.deepEqual([d.type, d.file], ['test-file-deleted', 'test/gone.test.js']);
  rmSync(cwd, { recursive: true, force: true });
});
