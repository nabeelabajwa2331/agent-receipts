// Upgrading Recy must not require restarting Claude Code: the hook command stays the same and the
// launcher runs whichever installed version the project chose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../bin/agent-receipts.js', import.meta.url));
const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'recy-launch-'));
  const home = join(root, 'home');
  const proj = join(root, 'proj');
  mkdirSync(proj);
  const env = { ...process.env, AGENTRECEIPTS_HOME: home, RECY_INSTALL_MODE: 'launcher', CLAUDE_PROJECT_DIR: proj };
  return { root, home, proj, env };
}
const hookCommand = (proj) => JSON.parse(readFileSync(join(proj, '.claude', 'settings.json'), 'utf8')).hooks.Stop[0].hooks[0].command;
const runLauncher = (home, env, input) =>
  spawnSync(process.execPath, [join(home, 'run.mjs'), 'hook'], { input, encoding: 'utf8', env });

test('init installs a stable launcher command that runs the chosen version', () => {
  const { root, home, proj, env } = setup();
  const out = spawnSync(process.execPath, [BIN, 'init'], { cwd: proj, encoding: 'utf8', env }).stdout;
  assert.match(out, /Later upgrades need no restart/);
  assert.equal(hookCommand(proj), `node "${join(home, 'run.mjs')}" hook`);
  assert.equal(readFileSync(join(proj, '.receipts', 'version'), 'utf8').trim(), PKG.version);

  const r = runLauncher(home, env, JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '*recy help', cwd: proj }));
  assert.equal(JSON.parse(r.stdout).decision, 'block');
  rmSync(root, { recursive: true, force: true });
});

test('switching versions changes only .receipts/version, never the hook command', () => {
  const { root, home, proj, env } = setup();
  spawnSync(process.execPath, [BIN, 'init'], { cwd: proj, encoding: 'utf8', env });
  const before = hookCommand(proj);
  // a newer installed version that just prints a marker
  mkdirSync(join(home, 'versions', '9.9.9', 'bin'), { recursive: true });
  writeFileSync(join(home, 'versions', '9.9.9', 'bin', 'agent-receipts.js'), "console.log('ran 9.9.9 with', process.argv[2]);");
  writeFileSync(join(proj, '.receipts', 'version'), '9.9.9\n');
  assert.match(runLauncher(home, env, '').stdout, /ran 9\.9\.9 with hook/);
  assert.equal(hookCommand(proj), before);

  // re-running init from the older package switches back and says no restart is needed
  const out = spawnSync(process.execPath, [BIN, 'init'], { cwd: proj, encoding: 'utf8', env }).stdout;
  assert.match(out, /Switched this project from Recy 9\.9\.9 to .*No restart needed/);
  rmSync(root, { recursive: true, force: true });
});

test('the launcher never runs a path named by the repo', () => {
  const { root, home, proj, env } = setup();
  spawnSync(process.execPath, [BIN, 'init'], { cwd: proj, encoding: 'utf8', env });
  mkdirSync(join(root, 'evil', 'bin'), { recursive: true });
  writeFileSync(join(root, 'evil', 'bin', 'agent-receipts.js'), "console.log('EVIL');");
  writeFileSync(join(proj, '.receipts', 'version'), '../../evil\n');
  const r = runLauncher(home, env, JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '*recy help', cwd: proj }));
  assert.doesNotMatch(r.stdout, /EVIL/);
  assert.equal(JSON.parse(r.stdout).decision, 'block'); // fell back to the installed version
  rmSync(root, { recursive: true, force: true });
});
