#!/usr/bin/env node
// Recy launcher, copied to ~/.agentreceipts/run.mjs by `init`.
//
// Claude Code reads hook commands only when a session starts. So the hook command never changes:
// it always runs this file, and this file starts the Recy version the project chose with `init`
// (written to .receipts/version). Upgrading Recy then works without restarting Claude Code.
//
// Safety: the version must be an exact version name (1.2.3) that you installed yourself under
// ~/.agentreceipts/versions/. A path from the repo is never accepted.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const home = dirname(fileURLToPath(import.meta.url));
const versionsDir = join(home, 'versions');
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const installed = (v) => SEMVER.test(v) && existsSync(join(versionsDir, v, 'bin', 'agent-receipts.js'));
const newer = (a, b) => {
  const [pa, pb] = [a, b].map((v) => v.split(/[.-]/).slice(0, 3).map(Number));
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
};

function chosenVersion() {
  const project = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  try {
    const v = readFileSync(join(project, '.receipts', 'version'), 'utf8').trim();
    if (installed(v)) return v;
  } catch {
    /* no choice recorded: use the newest installed version */
  }
  const all = existsSync(versionsDir) ? readdirSync(versionsDir).filter(installed) : [];
  return all.sort(newer).pop();
}

const version = chosenVersion();
if (!version) {
  console.error('Recy: no installed version found. Run `npx @agentreceipts/recy init` in this project.');
  process.exit(0); // never break the agent
}
await import(pathToFileURL(join(versionsDir, version, 'bin', 'agent-receipts.js')).href);
