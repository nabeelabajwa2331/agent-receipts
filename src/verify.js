// Verifies claims by actually running the project's commands and checking files.

import { existsSync, readFileSync, statSync, realpathSync, readdirSync } from 'node:fs';
import { join, resolve, relative, isAbsolute, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { customCommands, isTrusted } from './trust.js';

const RAN_HINTS = {
  tests: /\b(test|jest|vitest|mocha|pytest|ava|tap)\b/i,
  build: /\b(build|tsc|webpack|vite|rollup|esbuild|compile)\b/i,
  lint: /\b(lint|eslint|ruff|flake8|biome)\b/i,
  types: /\b(tsc|typecheck|type-check|mypy|pyright)\b/i,
};

// The Stop hook is installed with a 600s timeout; stay safely under it.
export const DEFAULT_TOTAL_SECONDS = 540;

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

export function loadConfig(cwd) {
  const config = readJson(join(cwd, '.receipts.json'));
  return config && typeof config === 'object' && !Array.isArray(config) ? config : {};
}

const TYPE_SCRIPTS = ['typecheck', 'type-check', 'types', 'tsc'];

// Commands for one folder's package.json (or Python/TS config). `dir` is relative to the project
// root ('' for the root itself); subfolders run through `npm --prefix` so it works on every OS.
function folderCommands(cwd, dir) {
  const cmds = {};
  const abs = dir ? join(cwd, dir) : cwd;
  const pkg = readJson(join(abs, 'package.json'));
  const scripts = (pkg && pkg.scripts) || {};
  const run = (name) => (dir ? `npm --prefix "${dir}" run --silent ${name}` : `npm run --silent ${name}`);

  if (scripts.test && !/no test specified/.test(scripts.test)) cmds.tests = run('test');
  if (scripts.build) cmds.build = run('build');
  if (scripts.lint) cmds.lint = run('lint');
  const typeScript = TYPE_SCRIPTS.find((s) => scripts[s]);
  if (typeScript) cmds.types = run(typeScript);
  else if (existsSync(join(abs, 'tsconfig.json'))) {
    cmds.types = dir ? `npx --no-install tsc --noEmit -p "${dir}"` : 'npx --no-install tsc --noEmit';
  }
  const isPython = ['pyproject.toml', 'pytest.ini', 'setup.py', 'setup.cfg'].some((f) => existsSync(join(abs, f)));
  if (isPython && !cmds.tests) cmds.tests = dir ? `python -m pytest -q "${dir}"` : 'python -m pytest -q';
  return cmds;
}

// Sub-projects in a repo without a root package.json: server/, client/, packages/*, apps/*.
function subprojects(cwd) {
  const list = (dir) => {
    try {
      return readdirSync(join(cwd, dir), { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.') && d.name !== 'node_modules')
        .map((d) => (dir ? `${dir}/${d.name}` : d.name));
    } catch {
      return [];
    }
  };
  const top = list('');
  const nested = ['packages', 'apps', 'services'].filter((d) => top.includes(d)).flatMap(list);
  return [...top, ...nested].filter((d) =>
    ['package.json', 'pyproject.toml', 'pytest.ini', 'setup.py', 'tsconfig.json'].some((f) => existsSync(join(cwd, d, f)))
  );
}

// Figure out which command verifies each kind of claim in this project.
// `extra` holds approved custom commands from .receipts.json.
// If the root has no command for a kind, run that kind in every sub-project that has one
// (all must pass), so monorepos with server/ and client/ folders are checked too.
export function detectCommands(cwd, extra = {}) {
  const cmds = folderCommands(cwd, '');
  const missing = ['tests', 'build', 'lint', 'types'].filter((k) => !cmds[k] && !extra[k]);
  if (missing.length) {
    const subs = subprojects(cwd).map((d) => folderCommands(cwd, d));
    for (const kind of missing) {
      const found = subs.map((c) => c[kind]).filter(Boolean);
      if (found.length) cmds[kind] = found.join(' && ');
    }
  }
  return { ...cmds, ...extra };
}

const STACK_FRAME = /^\s+at\s/;
const ERROR_LINE = /error|fail|expected|assert|✗|✕|×|traceback|panic|exception/i;

// Keep the part of a failed command's output that explains the failure. A plain tail is often
// nothing but stack frames (e.g. Node's `at Module.load ...`), which tells the agent nothing.
export function excerpt(text, max = 15) {
  const all = text.trim().split(/\r?\n/);
  if (all.length <= max) return all.join('\n');
  const lines = all.filter((l) => !STACK_FRAME.test(l));
  const errors = lines.filter((l) => ERROR_LINE.test(l)).slice(0, max - 5);
  return [...new Set([...errors, ...lines.slice(-5)])].join('\n');
}

export function runCommand(cmd, cwd, timeoutMs = 300000) {
  const r = spawnSync(cmd, { cwd, shell: true, encoding: 'utf8', timeout: timeoutMs });
  const output = `${r.stdout || ''}${r.stderr || ''}`;
  if (r.error && r.error.code === 'ETIMEDOUT') {
    return { ok: false, output: `Timed out after ${Math.round(timeoutMs / 1000)}s` };
  }
  return { ok: r.status === 0, output: excerpt(output) };
}

function isInside(parent, child) {
  const rel = relative(parent, child);
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

// null = not a git repo; true/false = whether git reports changes for exactly this path.
function gitHasChanges(cwd, relPath) {
  const r = spawnSync(
    'git',
    ['status', '--porcelain', '--untracked-files=all', '--', `:(literal)${relPath.replace(/\\/g, '/')}`],
    { cwd, encoding: 'utf8' }
  );
  if (r.status !== 0) return null;
  return r.stdout.trim().length > 0;
}

function verifyFile(claim, cwd) {
  const abs = resolve(cwd, claim.file);
  // Never look outside the project, not even to check whether a file exists.
  if (!isInside(resolve(cwd), abs)) {
    return { status: 'unverified', detail: `\`${claim.file}\` is outside the project, so it wasn't checked.` };
  }
  if (!existsSync(abs)) {
    return { status: 'fail', detail: `File \`${claim.file}\` does not exist.` };
  }
  // Symlinks could still point outside the project.
  if (!isInside(realpathSync.native(cwd), realpathSync.native(abs))) {
    return { status: 'unverified', detail: `\`${claim.file}\` links outside the project, so it wasn't checked.` };
  }
  if (!statSync(abs).isFile()) {
    return { status: 'unverified', detail: `\`${claim.file}\` is not a file.` };
  }
  const changed = gitHasChanges(cwd, relative(resolve(cwd), abs));
  if (changed === null) {
    return { status: 'unverified', detail: 'File exists, but this is not a git repo so changes can\'t be confirmed.' };
  }
  return changed
    ? { status: 'pass', detail: 'File has uncommitted changes.' }
    : { status: 'fail', detail: `\`${claim.file}\` exists but git shows no changes to it.` };
}

// `commandsRun` is the list of commands from the agent's transcript, or null when there is no
// transcript (a manual `check`); then we can't say whether the agent ran anything.
export function verifyClaims(claims, { cwd, commandsRun = null, config = {}, now = Date.now }) {
  const custom = customCommands(config);
  const approved = custom && isTrusted(cwd, custom) ? custom : {};
  const commands = detectCommands(cwd, approved);
  const timeoutMs = (Number(config.timeoutSeconds) || 300) * 1000;
  const deadline = now() + (Number(config.totalTimeoutSeconds) || DEFAULT_TOTAL_SECONDS) * 1000;
  const cache = {};

  return claims.map((claim) => {
    if (claim.kind === 'file') return { claim, ...verifyFile(claim, cwd) };

    const ranIt = commandsRun ? commandsRun.some((c) => RAN_HINTS[claim.kind].test(c)) : undefined;
    if (custom && custom[claim.kind] && !approved[claim.kind]) {
      return {
        claim,
        status: 'unverified',
        detail: `.receipts.json sets a custom ${claim.kind} command you haven't approved. Run \`npx @agentreceipts/recy trust\` to review it.`,
        ranIt,
      };
    }
    const cmd = commands[claim.kind];
    if (!cmd) {
      return {
        claim,
        status: 'unverified',
        detail: `No ${claim.kind} command found. Add one to .receipts.json.`,
        ranIt,
      };
    }
    if (!cache[cmd]) {
      const remaining = deadline - now();
      if (remaining < 1000) {
        return {
          claim,
          command: cmd,
          status: 'unverified',
          detail: `Skipped \`${cmd}\`: the time limit for all checks ran out.`,
          ranIt,
        };
      }
      cache[cmd] = runCommand(cmd, cwd, Math.min(timeoutMs, remaining));
    }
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
