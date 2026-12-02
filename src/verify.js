// Verifies claims by actually running the project's commands and checking files.

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { spawnSync } from 'node:child_process';

const RAN_HINTS = {
  tests: /\b(test|jest|vitest|mocha|pytest|ava|tap)\b/i,
  build: /\b(build|tsc|webpack|vite|rollup|esbuild|compile)\b/i,
  lint: /\b(lint|eslint|ruff|flake8|biome)\b/i,
  types: /\b(tsc|typecheck|type-check|mypy|pyright)\b/i,
};

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

export function loadConfig(cwd) {
  return readJson(join(cwd, '.receipts.json')) || {};
}

// Figure out which command verifies each kind of claim in this project.
export function detectCommands(cwd, config = {}) {
  const cmds = {};
  const pkg = readJson(join(cwd, 'package.json'));
  const scripts = (pkg && pkg.scripts) || {};
  const run = (name) => `npm run --silent ${name}`;

  if (scripts.test && !/no test specified/.test(scripts.test)) cmds.tests = run('test');
  if (scripts.build) cmds.build = run('build');
  if (scripts.lint) cmds.lint = run('lint');
  const typeScript = ['typecheck', 'type-check', 'types', 'tsc'].find((s) => scripts[s]);
  if (typeScript) cmds.types = run(typeScript);
  else if (existsSync(join(cwd, 'tsconfig.json'))) cmds.types = 'npx --no-install tsc --noEmit';

  const isPython = ['pyproject.toml', 'pytest.ini', 'setup.py', 'setup.cfg'].some((f) =>
    existsSync(join(cwd, f))
  );
  if (isPython && !cmds.tests) cmds.tests = 'python -m pytest -q';

  return { ...cmds, ...(config.commands || {}) };
}

function tail(text, lines = 15) {
  return text.trim().split('\n').slice(-lines).join('\n');
}

export function runCommand(cmd, cwd, timeoutMs = 300000) {
  const r = spawnSync(cmd, { cwd, shell: true, encoding: 'utf8', timeout: timeoutMs });
  const output = `${r.stdout || ''}${r.stderr || ''}`;
  if (r.error && r.error.code === 'ETIMEDOUT') {
    return { ok: false, output: `Timed out after ${timeoutMs / 1000}s` };
  }
  return { ok: r.status === 0, output: tail(output) };
}

function gitChangedFiles(cwd) {
  const r = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd, encoding: 'utf8' });
  if (r.status !== 0) return null; // not a git repo
  return r.stdout
    .split('\n')
    .filter(Boolean)
    .map((l) => l.slice(3).replace(/^"|"$/g, '').split(' -> ').pop().replace(/\\/g, '/'));
}

function verifyFile(claim, cwd, changed) {
  const abs = resolve(cwd, claim.file);
  if (!existsSync(abs)) {
    return { status: 'fail', detail: `File \`${claim.file}\` does not exist.` };
  }
  if (changed === null) {
    return { status: 'unverified', detail: 'File exists, but this is not a git repo so changes can\'t be confirmed.' };
  }
  const rel = relative(cwd, abs).replace(/\\/g, '/');
  const hit = changed.some((f) => f === rel || f.endsWith('/' + rel) || rel.endsWith(f));
  return hit
    ? { status: 'pass', detail: 'File has uncommitted changes.' }
    : { status: 'fail', detail: `\`${claim.file}\` exists but git shows no changes to it.` };
}

export function verifyClaims(claims, { cwd, commandsRun = [], config = {} }) {
  const commands = detectCommands(cwd, config);
  const timeoutMs = (config.timeoutSeconds || 300) * 1000;
  const changed = claims.some((c) => c.kind === 'file') ? gitChangedFiles(cwd) : null;
  const cache = {};

  return claims.map((claim) => {
    if (claim.kind === 'file') return { claim, ...verifyFile(claim, cwd, changed) };

    const cmd = commands[claim.kind];
    const ranIt = commandsRun.some((c) => RAN_HINTS[claim.kind].test(c));
    if (!cmd) {
      return {
        claim,
        status: 'unverified',
        detail: `No ${claim.kind} command found. Add one to .receipts.json.`,
        ranIt,
      };
    }
    cache[cmd] ??= runCommand(cmd, cwd, timeoutMs);
    const { ok, output } = cache[cmd];
    return {
      claim,
      command: cmd,
      ranIt,
      status: ok ? 'pass' : 'fail',
      detail: ok ? `\`${cmd}\` succeeded.` : `\`${cmd}\` failed:\n${output}`,
    };
  });
}
