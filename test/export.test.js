// `recy export --json`: real export output must match docs/schema.v1.json and leak nothing private.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validate } from './helpers/json-schema.js';
import { scrub, normalizeRemote, buildExport } from '../src/export.js';

const BIN = fileURLToPath(new URL('../bin/agent-receipts.js', import.meta.url));
const SCHEMA = JSON.parse(readFileSync(new URL('../docs/schema.v1.json', import.meta.url), 'utf8'));
const recy = (cwd, args, input) => spawnSync(process.execPath, [BIN, ...args], { cwd, input, encoding: 'utf8' });

// A project where Recy has really run: a real check (false claim), a real tampering catch,
// a saved correction that was repeated, plus log lines written by older versions.
function project() {
  const dir = mkdtempSync(join(tmpdir(), 'recy-export-'));
  const sh = (cmd) => spawnSync(cmd, { cwd: dir, shell: true, encoding: 'utf8' });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'shop-api', scripts: { test: 'node -e "process.exit(1)"' } }));
  writeFileSync(join(dir, 'tsconfig.json'), '{}');
  mkdirSync(join(dir, 'test'));
  writeFileSync(join(dir, 'test/pay.test.js'), "it('charges', f)\n");
  sh('git init -q -b main && git add -A && git -c user.name=t -c user.email=t@t commit -q -m base');
  sh('git remote add origin https://someone:s3cr3tT0ken@GitHub.com/Acme/Shop-API.git');
  mkdirSync(join(dir, '.receipts'));
  recy(dir, ['check'], 'All tests pass. I updated src/gone.js.'); // fail + fail, logged
  recy(dir, ['remember', 'never import `lodash`']);
  const mem = JSON.parse(readFileSync(join(dir, '.receipts/memory.json'), 'utf8'));
  Object.assign(mem.corrections[0], { repeats: 2, lastRepeatAt: '2026-12-28T16:20:00.000Z' });
  writeFileSync(join(dir, '.receipts/memory.json'), JSON.stringify(mem));
  const log = (e) => writeFileSync(join(dir, '.receipts/log.jsonl'), readFileSync(join(dir, '.receipts/log.jsonl'), 'utf8') + JSON.stringify(e) + '\n');
  log({ at: '2026-12-29T09:00:00.000Z', source: 'hook', agent: 'claude-code', kind: 'tests', status: 'suspicious', claim: 'All tests pass', command: 'npm test', reused: true, durationMs: 812.6,
    tamper: [{ type: 'skip-added', file: join(dir, 'test', 'pay.test.js'), line: 1 }] });
  log({ at: '2026-12-29T09:01:00.000Z', source: 'mcp', kind: 'build', status: 'pass', claim: 'build ok', command: 'API_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123 npm run build' });
  log({ at: '2026-12-29T09:02:00.000Z', kind: 'tests', status: 'admitted', claim: '42 passed, 2 failed' }); // honest failure report
  log({ nonsense: true });
  log({ at: '2026-12-29T09:03:00.000Z', source: 'hook', kind: 'lint', status: 'pass' }); // logged before `agent` existed
  return dir;
}

test('export: real output validates against docs/schema.v1.json', () => {
  const dir = project();
  const r = recy(dir, ['export', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(validate(SCHEMA, out), []);
  assert.equal(out.schemaVersion, 1);
  assert.equal(out.project.name, 'shop-api');
  assert.deepEqual(out.project.languages, ['javascript', 'typescript']);
  assert.equal(out.decisions.length, 6, 'malformed log lines are left out');
  assert.deepEqual(out.decisions.map((d) => d.status), ['fail', 'fail', 'suspicious', 'pass', 'admitted', 'pass']);
  assert.deepEqual(out.decisions.map((d) => d.source), ['check', 'check', 'hook', 'check', 'check', 'hook'], 'mcp counts as check');
  assert.equal(out.decisions[5].agent, 'claude-code', 'old hook entries: the hook is Claude Code');
  assert.equal(out.decisions[2].durationMs, 813);
  assert.deepEqual(out.decisions[2].tamper, [{ type: 'skip-added', file: 'test/pay.test.js', line: 1 }]);
  assert.deepEqual(out.stats, { verified: 2, false: 2, unverified: 0, suspicious: 1, admitted: 1, repeatedMistakes: 2 });
  assert.deepEqual(out.repeats, [{ correctionId: 1, text: 'never import `lodash`', forbid: 'lodash', count: 2, lastAt: '2026-12-28T16:20:00.000Z' }]);
  rmSync(dir, { recursive: true, force: true });
});

test('export: no paths, secrets or remote URL; --redact drops claim and command text', () => {
  const dir = project();
  const text = recy(dir, ['export', '--json']).stdout;
  const flat = text.replace(/\\\\/g, '\\');
  assert.ok(!flat.includes(dir), 'no absolute project path');
  assert.ok(!/s3cr3tT0ken|ghp_|github\.com|acme/i.test(text), 'no token or remote URL');
  assert.match(text, /"command": "API_TOKEN=<redacted> npm run build"/);
  assert.match(text, /"claim": "updated src\/gone.js"/);
  assert.equal(JSON.parse(text).project.repoHash.length, 64);

  const file = join(dir, 'out.json');
  const r = recy(dir, ['export', '--json', '--redact', '--out', file]);
  assert.match(r.stderr, /Wrote 6 decisions to .* \(claim and command text removed\)/);
  const redacted = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(validate(SCHEMA, redacted), []);
  assert.ok(redacted.decisions.every((d) => !('claim' in d) && !('command' in d)));
  assert.equal(redacted.corrections[0].text, 'never import `lodash`', 'corrections are the point of sharing; kept');
  assert.equal(recy(dir, ['export', '--yaml']).status, 1, 'unknown option is an error');
  rmSync(dir, { recursive: true, force: true });
});

test('export: the same repo gets the same hash from any clone URL; empty project is still valid', () => {
  const urls = ['https://u:p@GitHub.com/Org/Repo.git', 'git@github.com:org/repo.git', 'ssh://git@github.com:22/org/repo', 'https://github.com/org/repo/'];
  assert.deepEqual(new Set(urls.map(normalizeRemote)), new Set(['github.com/org/repo']));
  const empty = mkdtempSync(join(tmpdir(), 'recy-export-empty-'));
  const out = buildExport(empty, { version: '9.9.9', now: new Date('2026-12-29T00:00:00Z') });
  assert.deepEqual(validate(SCHEMA, out), []);
  assert.equal(out.project.repoHash, null);
  assert.deepEqual(out.decisions, []);
  rmSync(empty, { recursive: true, force: true });
});

test('scrub: paths inside the project become relative, others and secrets are masked', () => {
  const cwd = 'C:\\Users\\HT Computers\\proj';
  assert.equal(scrub('Updated C:\\Users\\HT Computers\\proj\\src\\api.js and C:\\Users\\HT Computers\\other\\x.js', cwd), 'Updated src/api.js and <path>');
  assert.equal(scrub('ran /home/alice/app/node_modules/.bin/jest and src/api.js', cwd), 'ran <path> and src/api.js');
  assert.equal(scrub('DATABASE_URL=postgres://u:p@h/db npm test', cwd), 'DATABASE_URL=<redacted> npm test');
  assert.equal(scrub('curl https://bob:hunter2@example.com/x', cwd), 'curl https://<redacted>@example.com/x');
  assert.equal(scrub('password: hunter2, token=abc', cwd), 'password: <redacted>, token=<redacted>');
  assert.equal(scrub('All 42 tests pass in ./packages/... and the /login route works', cwd), 'All 42 tests pass in ./packages/... and the /login route works');
});

test('MCP decisions record which agent asked, from the client name', async () => {
  const { agentFromClient } = await import('../src/mcp.js');
  assert.deepEqual(['Cursor', 'codex-mcp-client', 'claude-code', 'Claude Desktop', undefined].map(agentFromClient), ['cursor', 'codex', 'claude-code', 'unknown', 'unknown']);
});

test('export: project-relative paths even when the folder is reached through a link (macOS /var -> /private/var)', async () => {
  const { symlinkSync } = await import('node:fs');
  const base = mkdtempSync(join(tmpdir(), 'recy-export-link-'));
  const real = join(base, 'real');
  mkdirSync(join(real, 'test'), { recursive: true });
  mkdirSync(join(real, '.receipts'));
  writeFileSync(join(real, 'test/pay.test.js'), "it.skip('charges', f)\n");
  const link = join(base, 'link');
  symlinkSync(real, link, 'junction');
  const entry = (file) => JSON.stringify({ at: '2026-12-29T09:00:00.000Z', source: 'hook', kind: 'tests', status: 'suspicious', claim: `I updated ${join(file, '..', '..', 'src', 'api.js')}`, tamper: [{ type: 'skip-added', file, line: 1 }] });
  // the log names the file through the link, Recy runs from the real folder (and the other way round)
  for (const [cwd, file] of [[real, join(link, 'test', 'pay.test.js')], [link, join(real, 'test', 'pay.test.js')]]) {
    writeFileSync(join(real, '.receipts/log.jsonl'), entry(file) + '\n');
    const [d] = buildExport(cwd).decisions;
    assert.deepEqual(d.tamper, [{ type: 'skip-added', file: 'test/pay.test.js', line: 1 }]);
    assert.equal(d.claim, 'I updated src/api.js');
  }
  rmSync(base, { recursive: true, force: true });
});
