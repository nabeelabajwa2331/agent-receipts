// Colors in the terminal, never in messages sent to Claude Code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { formatReport } from '../src/report.js';

const BIN = fileURLToPath(new URL('../bin/agent-receipts.js', import.meta.url));
const ESC = '\x1b[';
const fail = { claim: { kind: 'tests', quote: 'all tests pass' }, status: 'fail', detail: '`npm test` failed (exit code 1):\nAssertionError: expected 120\nFull log: x.log' };
const pass = { claim: { kind: 'build', quote: 'build succeeds' }, status: 'pass', detail: '`npm run build` succeeded.' };

test('colored report uses the website colors; plain report has no codes', () => {
  const colored = formatReport([fail, pass], [], { color: true });
  assert.ok(colored.includes('\x1b[38;2;255;107;90m❌ "all tests pass"'), 'false claims in red');
  assert.ok(colored.includes('\x1b[38;2;185;245;74m✅ "build succeeds"'), 'verified claims in green');
  assert.ok(colored.includes('\x1b[38;2;255;107;90mAssertionError'), 'the real error in red');
  assert.ok(!formatReport([fail, pass]).includes(ESC), 'no color codes by default');
});

test('hook messages for Claude Code never contain color codes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'recy-color-'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(1)"' } }));
  writeFileSync(join(dir, '.receipts.json'), JSON.stringify({ waitForOtherRunsSeconds: 0 })); // test files run in parallel
  const tr = join(dir, 't.jsonl');
  writeFileSync(tr, [JSON.stringify({ type: 'user', message: { content: 'go' } }), JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'All tests pass.' }] } })].join('\n'));
  const input = JSON.stringify({ hook_event_name: 'Stop', transcript_path: tr, cwd: dir, stop_hook_active: true });
  const out = spawnSync(process.execPath, [BIN, 'hook'], { input, encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '1' } }).stdout;
  assert.match(out, /systemMessage/);
  assert.ok(!out.includes('\\u001b') && !out.includes(ESC));
  rmSync(dir, { recursive: true, force: true });
});

test('NO_COLOR turns colors off even when forced', () => {
  const out = spawnSync(process.execPath, [BIN, 'check', 'Tests should pass later.'], {
    encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '1', NO_COLOR: '1' },
  }).stdout;
  assert.ok(!out.includes(ESC));
});
