import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { extractRule, isCorrection, addCorrection, loadMemory, findRepeats, removeCorrection } from '../src/memory.js';

const BIN = fileURLToPath(new URL('../bin/agent-receipts.js', import.meta.url));
let dir;
before(() => (dir = mkdtempSync(join(tmpdir(), 'receipts-mem-'))));
after(() => rmSync(dir, { recursive: true, force: true }));

test('extracts forbidden terms from corrections', () => {
  assert.deepEqual(extractRule('use pnpm instead of npm'), { prefer: 'pnpm', forbid: 'npm' });
  assert.deepEqual(extractRule('Instead of axios, use fetch.'), { forbid: 'axios', prefer: 'fetch' });
  assert.deepEqual(extractRule("Don't use the `any` type please"), { forbid: 'any' });
  assert.deepEqual(extractRule('never import lodash'), { forbid: 'lodash' });
  assert.deepEqual(extractRule('stop using console.log!'), { forbid: 'console.log' });
  assert.equal(extractRule("don't forget to add tests"), null);
});

test('recognises corrections but not ordinary prompts', () => {
  assert.ok(isCorrection('I told you to keep the API stable'));
  assert.ok(isCorrection('use pnpm instead of npm'));
  assert.ok(!isCorrection('add a login page'));
  assert.ok(!isCorrection('run the tests again'));
});

test('flags actions that reintroduce a forbidden term', () => {
  const memory = { corrections: [{ id: 1, text: 'use pnpm instead of npm', forbid: 'npm', prefer: 'pnpm' }] };
  assert.equal(findRepeats(memory, [{ tool: 'Bash', added: 'pnpm install', removed: '' }]).length, 0);
  assert.equal(findRepeats(memory, [{ tool: 'Bash', added: 'npm install', removed: '' }]).length, 1);
  // Replacing an existing occurrence is not a repeat.
  assert.equal(findRepeats(memory, [{ tool: 'Edit', added: 'pnpm run x', removed: 'npm run x' }]).length, 0);
});

test('stores, dedupes and removes corrections', () => {
  const c = addCorrection(dir, 'never import lodash');
  assert.equal(addCorrection(dir, 'never import lodash'), null);
  assert.equal(loadMemory(dir).corrections.length, 1);
  assert.ok(removeCorrection(dir, c.id));
  assert.equal(loadMemory(dir).corrections.length, 0);
});

test('hook end to end: remembers a correction, then blocks a repeat', () => {
  const runHook = (input) =>
    spawnSync(process.execPath, [BIN, 'hook'], { input: JSON.stringify({ cwd: dir, ...input }), encoding: 'utf8' });

  const prompt = runHook({ hook_event_name: 'UserPromptSubmit', prompt: 'use pnpm instead of npm' });
  assert.match(JSON.parse(prompt.stdout).hookSpecificOutput.additionalContext, /pnpm instead of npm/);

  const transcript = join(dir, 't.jsonl');
  writeFileSync(
    transcript,
    [
      { type: 'user', message: { content: 'add the dotenv package' } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm install dotenv' } }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Added dotenv.' }] } },
    ]
      .map((l) => JSON.stringify(l))
      .join('\n')
  );
  const stop = JSON.parse(runHook({ hook_event_name: 'Stop', transcript_path: transcript }).stdout);
  assert.equal(stop.decision, 'block');
  assert.match(stop.reason, /Repeated mistake/);
  assert.equal(loadMemory(dir).corrections[0].repeats, 1);
});

test('pasted or long prompts are never saved as corrections', async () => {
  const { isCorrection } = await import('../src/memory.js');
  assert.equal(isCorrection('use pnpm instead of npm'), true);
  assert.equal(isCorrection('<pasted_content id="1">Review: it saved "use pnpm instead of npm"</pasted_content>'), false);
  assert.equal(isCorrection('Here is the log:\nline1\nline2\nline3\nwe use pnpm instead of npm here'), false);
  assert.equal(isCorrection('x'.repeat(400) + ' use pnpm instead of npm'), false);
});
