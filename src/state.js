// Recy's private, local state in .receipts/ (git-ignored by `init`):
//   state.json  cached check results (by code snapshot) and commands known to be flaky
//   log.jsonl   one line per decision, so you can see what Recy did and why (`recy log`)
//   logs/       full output of failed checks
// Nothing here ever leaves the machine.

import { readFileSync, writeFileSync, mkdirSync, appendFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const MAX_LOG_FILES = 30;
const MAX_DECISIONS = 500;

const receiptsDir = (cwd) => join(cwd, '.receipts');

// Only write into the project once Recy is set up there (`init` creates/ignores .receipts/),
// so a one-off `check` in some repo doesn't leave files behind.
export function canPersist(cwd) {
  return existsSync(receiptsDir(cwd));
}

export function loadState(cwd) {
  try {
    const s = JSON.parse(readFileSync(join(receiptsDir(cwd), 'state.json'), 'utf8'));
    if (s && typeof s === 'object') {
      return { results: s.results && typeof s.results === 'object' ? s.results : {}, flaky: s.flaky && typeof s.flaky === 'object' ? s.flaky : {} };
    }
  } catch {
    /* no state yet */
  }
  return { results: {}, flaky: {} };
}

export function saveState(cwd, state) {
  try {
    mkdirSync(receiptsDir(cwd), { recursive: true });
    writeFileSync(join(receiptsDir(cwd), 'state.json'), JSON.stringify(state, null, 2) + '\n');
  } catch {
    /* state is an optimization; never fail a check over it */
  }
}

// Saves the full output of a check and returns a path to show the user.
export function writeLog(cwd, persist, kind, command, exitCode, output) {
  try {
    const dir = persist ? join(receiptsDir(cwd), 'logs') : join(tmpdir(), 'recy-logs');
    mkdirSync(dir, { recursive: true });
    const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${kind}.log`;
    writeFileSync(join(dir, name), `$ ${command}\n(exit code ${exitCode})\n\n${output}`);
    const old = readdirSync(dir).filter((f) => f.endsWith('.log')).sort();
    for (const f of old.slice(0, Math.max(0, old.length - MAX_LOG_FILES))) rmSync(join(dir, f), { force: true });
    return persist ? `.receipts/logs/${name}` : join(dir, name);
  } catch {
    return null;
  }
}

export function logDecision(cwd, entry) {
  try {
    const path = join(receiptsDir(cwd), 'log.jsonl');
    appendFileSync(path, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
    const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
    if (lines.length > MAX_DECISIONS) writeFileSync(path, lines.slice(-MAX_DECISIONS).join('\n') + '\n');
  } catch {
    /* logging is best effort */
  }
}

export function readDecisions(cwd, n = 20) {
  try {
    return readFileSync(join(receiptsDir(cwd), 'log.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .slice(-n)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}
