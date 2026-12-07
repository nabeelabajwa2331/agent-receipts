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
// Returns { cmds, parts }: the command per claim kind, and for npm scripts which script in which
// folder it runs ({ dir, script }), so an equivalent run by the agent can be recognized.
function folderCommands(cwd, dir) {
  const cmds = {};
  const parts = {};
  const abs = dir ? join(cwd, dir) : cwd;
  const pkg = readJson(join(abs, 'package.json'));
  const scripts = (pkg && pkg.scripts) || {};
  const run = (kind, name) => {
    cmds[kind] = dir ? `npm --prefix "${dir}" run --silent ${name}` : `npm run --silent ${name}`;
    parts[kind] = [{ dir, script: name }];
  };

  if (scripts.test && !/no test specified/.test(scripts.test)) run('tests', 'test');
  if (scripts.build) run('build', 'build');
  if (scripts.lint) run('lint', 'lint');
  const typeScript = TYPE_SCRIPTS.find((s) => scripts[s]);
  if (typeScript) run('types', typeScript);
  else if (existsSync(join(abs, 'tsconfig.json'))) {
    cmds.types = dir ? `npx --no-install tsc --noEmit -p "${dir}"` : 'npx --no-install tsc --noEmit';
  }
  const isPython = ['pyproject.toml', 'pytest.ini', 'setup.py', 'setup.cfg'].some((f) => existsSync(join(abs, f)));
  if (isPython && !cmds.tests) cmds.tests = dir ? `python -m pytest -q "${dir}"` : 'python -m pytest -q';
  return { cmds, parts };
}

// Paths with uncommitted changes (relative, forward slashes), or null if this isn't a git repo.
function changedPaths(cwd) {
  const r = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd, encoding: 'utf8' });
  if (r.status !== 0) return null;
  return r.stdout
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => l.slice(3).split(' -> ').pop().replace(/^"|"$/g, '').replace(/\\/g, '/'));
}

const normDir = (d) => d.replace(/\\/g, '/').replace(/^\.\/?/, '').replace(/\/+$/, '');
// "npm test", "npm run --silent test", "pnpm test", "cd server && npm test", "npm --prefix server run test".
// Extra arguments (e.g. `npm test -- -t login`) mean a partial run, so they don't match.
const SCRIPT_RUN =
  /^(?:cd\s+"?([^"&;|]+?)"?\s*&&\s*)?(?:npm|pnpm|yarn|bun)\s+(?:(?:--prefix|--dir|-C|--cwd)\s+"?([^"\s]+)"?\s+)?(?:run(?:-script)?\s+)?(?:--silent\s+|-s\s+)?([\w:.-]+)\s*$/i;

export function parseScriptRun(command) {
  const m = SCRIPT_RUN.exec(command.trim());
  return m ? { dir: normDir(m[1] || m[2] || ''), script: m[3] } : null;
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
// When only some sub-projects have changes, only those are checked (unrelated failures elsewhere
// shouldn't block the agent); `scope` records what was checked and skipped.
export function detectPlan(cwd, extra = {}) {
  const { cmds, parts } = folderCommands(cwd, '');
  const scope = { checked: [], skipped: [] };
  const missing = ['tests', 'build', 'lint', 'types'].filter((k) => !cmds[k] && !extra[k]);
  if (missing.length) {
    let dirs = subprojects(cwd);
    const changed = changedPaths(cwd);
    if (changed) {
      const touched = dirs.filter((d) => changed.some((p) => p === d || p.startsWith(`${d}/`)));
      if (touched.length) {
        scope.skipped = dirs.filter((d) => !touched.includes(d));
        dirs = touched;
      }
    }
    scope.checked = dirs;
    const subs = dirs.map((d) => folderCommands(cwd, d));
    for (const kind of missing) {
      const found = subs.filter((s) => s.cmds[kind]);
      if (!found.length) continue;
      cmds[kind] = found.map((s) => s.cmds[kind]).join(' && ');
      parts[kind] = found.every((s) => s.parts[kind]) ? found.flatMap((s) => s.parts[kind]) : undefined;
    }
  }
  for (const kind of Object.keys(extra)) delete parts[kind];
  return { cmds: { ...cmds, ...extra }, parts, scope };
}

export function detectCommands(cwd, extra = {}) {
  return detectPlan(cwd, extra).cmds;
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
// `runs` (from the transcript) are commands with their real outcome; `lastEditAt` is when the
// agent last changed files. A passing run after the last edit can be reused instead of re-run.
export function verifyClaims(claims, { cwd, commandsRun = null, runs = null, lastEditAt = -1, config = {}, now = Date.now }) {
  const custom = customCommands(config);
  const approved = custom && isTrusted(cwd, custom) ? custom : {};
  const plan = detectPlan(cwd, approved);
  const commands = plan.cmds;
  const fresh = (runs || []).filter((r) => r.ok && r.at > lastEditAt);
  const scopeNote = plan.scope.skipped.length
    ? `\n(Checked ${plan.scope.checked.join(', ')}, the only part${plan.scope.checked.length > 1 ? 's' : ''} with changes; skipped ${plan.scope.skipped.join(', ')}.)`
    : '';

  // A passing run by the agent, after its last edit, that covers this check.
  function reusable(kind, scoped) {
    if (!fresh.length) return null;
    if (scoped) return fresh.findLast((r) => RAN_HINTS[kind].test(r.command)) || null;
    const exact = fresh.findLast((r) => r.command.trim() === commands[kind]);
    if (exact) return exact;
    const parts = plan.parts[kind];
    if (!parts) return null;
    const parsed = fresh.map((r) => ({ r, p: parseScriptRun(r.command) })).filter((x) => x.p);
    const hits = parts.map((part) => parsed.findLast((x) => x.p.dir === part.dir && x.p.script === part.script));
    return hits.every(Boolean) ? hits[hits.length - 1].r : null;
  }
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
    const reused = reusable(claim.kind, claim.scoped);
    if (reused) {
      return {
        claim,
        command: reused.command,
        ranIt,
        reused: true,
        status: 'pass',
        detail: `The agent ran \`${reused.command}\` after its last edit and it passed, so Recy reused that result.`,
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
    if (!ok && claim.scoped) {
      // "The new parser tests pass" + a failing full suite: the failures may be unrelated.
      return {
        claim,
        command: cmd,
        ranIt,
        status: 'unverified',
        detail: `The claim is about specific tests, and the full run (\`${cmd}\`) has failures that may be unrelated, so Recy isn't calling it false:\n${output}${scopeNote}`,
      };
    }
    return {
      claim,
      command: cmd,
      ranIt,
      status: ok ? 'pass' : 'fail',
      detail: (ok ? `\`${cmd}\` succeeded.` : `\`${cmd}\` failed:\n${output}`) + scopeNote,
    };
  });
}
