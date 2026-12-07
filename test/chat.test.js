// `*recy` typed in the Claude Code chat: Recy answers from its own records and the message
// never reaches the AI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { computeStats, formatStats } from '../src/stats.js';

const BIN = fileURLToPath(new URL('../bin/agent-receipts.js', import.meta.url));

function projectWithLog(entries) {
  const dir = mkdtempSync(join(tmpdir(), 'recy-chat-'));
  mkdirSync(join(dir, '.receipts'));
  writeFileSync(join(dir, '.receipts', 'log.jsonl'), entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return dir;
}

function prompt(dir, text) {
  const input = JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: text, cwd: dir });
  const out = spawnSync(process.execPath, [BIN, 'hook'], { input, encoding: 'utf8' }).stdout.trim();
  return out ? JSON.parse(out) : null;
}

const now = new Date().toISOString();
const LOG = [
  { at: now, claim: 'All tests pass', kind: 'tests', status: 'fail', command: 'npm run --silent test' },
  { at: now, claim: 'build succeeds', kind: 'build', status: 'pass', command: 'npm run --silent build', cached: true },
  { at: now, claim: 'updated src/a.js', kind: 'file', status: 'pass' },
  { at: now, claim: 'lint is clean', kind: 'lint', status: 'unverified' },
];

test('*recy answers with Recy\'s record and keeps the message from the AI', () => {
  const dir = projectWithLog(LOG);
  const r = prompt(dir, '*recy');
  assert.equal(r.decision, 'block');
  assert.match(r.reason, /4 claims checked/);
  assert.match(r.reason, /✅ 2 verified \(50%\)/);
  assert.match(r.reason, /❌ 1 caught as false/);
  assert.match(r.reason, /Most recent false claims:[\s\S]*All tests pass/);
  rmSync(dir, { recursive: true, force: true });
});

test('*recy log, *recy memory and *recy help', () => {
  const dir = projectWithLog(LOG);
  assert.match(prompt(dir, '*recy log').reason, /❌ "All tests pass"  via npm run --silent test/);
  assert.match(prompt(dir, '*RECY memory').reason, /No corrections saved yet/);
  assert.match(prompt(dir, '*recy whatever').reason, /\*recy log/);
  rmSync(dir, { recursive: true, force: true });
});

test('normal prompts still go to the AI, and *recy is never saved as a correction', () => {
  const dir = projectWithLog(LOG);
  assert.equal(prompt(dir, 'please fix the login bug'), null);
  prompt(dir, "*recy don't use npm");
  const out = spawnSync(process.execPath, [BIN, 'memory'], { cwd: dir, encoding: 'utf8' }).stdout;
  assert.match(out, /No corrections saved yet/);
  rmSync(dir, { recursive: true, force: true });
});

test('stats with no history explain when Recy starts', () => {
  assert.match(formatStats(computeStats([])), /has not checked any claims/);
});
