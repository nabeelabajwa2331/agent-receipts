// `recy mcp`, driven over stdin/stdout like a real MCP client would.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../bin/agent-receipts.js', import.meta.url));

// Starts `recy mcp`, sends each message, and collects one response per request (by id).
async function session(cwd, messages) {
  const child = spawn(process.execPath, [BIN, 'mcp'], { cwd });
  const responses = new Map();
  let buffer = '';
  const expected = messages.filter((m) => typeof m === 'string' || m.id !== undefined).length;
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('MCP server timed out')), 60_000);
    child.stdout.on('data', (d) => {
      buffer += d;
      let i;
      while ((i = buffer.indexOf('\n')) !== -1) {
        const msg = JSON.parse(buffer.slice(0, i));
        buffer = buffer.slice(i + 1);
        responses.set(msg.id, msg);
        if (responses.size === expected) {
          clearTimeout(timer);
          resolve();
        }
      }
    });
  });
  for (const m of messages) child.stdin.write((typeof m === 'string' ? m : JSON.stringify(m)) + '\n');
  await done;
  const exited = new Promise((r) => child.once('exit', r));
  child.kill();
  await exited; // Windows keeps the folder locked until the process is gone
  return responses;
}

const req = (id, method, params) => ({ jsonrpc: '2.0', id, method, params });

test('MCP: initialize, list tools, and verify a false claim over stdio', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'recy-mcp-'));
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(1)"' } }));
  const r = await session(cwd, [
    req(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }),
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    req(2, 'tools/list', {}),
    req(3, 'tools/call', { name: 'verify_claims', arguments: { message: 'Done! All tests pass.' } }),
  ]);
  assert.equal(r.get(1).result.protocolVersion, '2025-06-18');
  assert.equal(r.get(1).result.serverInfo.name, 'recy');
  assert.deepEqual(r.get(2).result.tools.map((t) => t.name), ['verify_claims', 'get_stats', 'list_memory', 'add_memory']);
  const verify = r.get(3).result;
  assert.match(verify.content[0].text, /❌ "All tests pass"/);
  assert.equal(JSON.parse(verify.content[1].text).summary.false, 1);
  rmSync(cwd, { recursive: true, force: true });
});

test('MCP: a BOM before the first message (Windows PowerShell pipes) is ignored, and the client is recorded', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'recy-mcp-'));
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(1)"' } }));
  mkdirSync(join(cwd, '.receipts'));
  const r = await session(cwd, [
    '﻿' + JSON.stringify(req(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'cursor-vscode', version: '1' } })),
    req(2, 'tools/call', { name: 'verify_claims', arguments: { message: 'All tests pass.' } }),
  ]);
  assert.equal(r.get(1).result.serverInfo.name, 'recy');
  const logged = JSON.parse(readFileSync(join(cwd, '.receipts/log.jsonl'), 'utf8').trim());
  assert.deepEqual([logged.source, logged.agent, logged.status], ['mcp', 'cursor', 'fail']);
  rmSync(cwd, { recursive: true, force: true });
});

test('MCP: memory tools, stats, and errors', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'recy-mcp-'));
  const r = await session(cwd, [
    req(1, 'tools/call', { name: 'add_memory', arguments: { text: 'never import lodash' } }),
    req(2, 'tools/call', { name: 'list_memory', arguments: {} }),
    req(3, 'tools/call', { name: 'get_stats', arguments: {} }),
    req(4, 'tools/call', { name: 'nope', arguments: {} }),
    req(5, 'no/such/method', {}),
    req(6, 'tools/call', { name: 'verify_claims', arguments: {} }),
    'this is not json',
  ]);
  assert.match(r.get(1).result.content[0].text, /Saved correction #1 \(will flag `lodash`\)/);
  assert.match(r.get(2).result.content[0].text, /#1 "never import lodash"/);
  assert.match(r.get(3).result.content[0].text, /has not checked any claims/);
  assert.equal(r.get(4).error.code, -32602);
  assert.equal(r.get(5).error.code, -32601);
  assert.equal(r.get(6).result.isError, true);
  assert.equal(r.get(null).error.code, -32700);
  rmSync(cwd, { recursive: true, force: true });
});
