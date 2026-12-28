// Verifies claims by actually running the project's commands and checking files.
//
// How a "tests/build/lint/types" claim is checked, cheapest and safest first:
//   1. Which command?  The part of the project the claim names ("client tests") or, in a repo with
//      sub-projects, the parts that changed. Custom commands come from .receipts.json (approved).
//   2. Reuse the agent's own run if it ran that exact check after its last edit and it passed.
//   3. Reuse Recy's own earlier result if the code hasn't changed since (same git snapshot).
//   4. Don't start a second test run while another one is still going (shared databases, ports).
//   5. Run it. If the failure looks environmental (DB locked, port in use...) or the command is known
//      to be flaky, run it once more before blaming the agent.
//   6. Report the summary line and real errors, the exit code, and where the full log is saved.

import { existsSync, readFileSync, statSync, realpathSync, readdirSync } from 'node:fs';
import { join, resolve, relative, isAbsolute, sep, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { customCommands, customEnv, isTrusted, trustedSettings } from './trust.js';
import { canPersist, loadState, saveState, writeLog, logDecision } from './state.js';
import { detectPackageManager, scriptCommand } from './pm.js';
import { detectTampering, passingCount, describeFinding } from './tamper.js';

const RAN_HINTS = {
  tests: /\b(test|jest|vitest|mocha|pytest|ava|tap)\b/i,
  build: /\b(build|tsc|webpack|vite|rollup|esbuild|compile)\b/i,
  lint: /\b(lint|eslint|ruff|flake8|biome)\b/i,
  types: /\b(tsc|typecheck|type-check|mypy|pyright)\b/i,
};

// The Stop hook is installed with a 600s timeout; stay safely under it.
export const DEFAULT_TOTAL_SECONDS = 540;
const CACHE_HOURS = 12;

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

/* ------------------------------------------------------------------ which command */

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
  // Run scripts with the project's own package manager (pnpm-lock.yaml -> pnpm, ...); npm otherwise.
  const manager = detectPackageManager(cwd, dir)?.manager;
  const run = (kind, name) => {
    cmds[kind] = scriptCommand(manager, dir, name);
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

  // Go, Rust and Makefile projects. Commands run inside the folder via `cd`, which works in every
  // shell Node uses (cmd.exe and sh). Only checks that ship with the toolchain are used, so a
  // missing optional tool (e.g. clippy) can never turn into a false "failed".
  const inDir = (c) => (dir ? `cd "${dir}" && ${c}` : c);
  if (existsSync(join(abs, 'go.mod'))) {
    cmds.tests ??= inDir('go test ./...');
    cmds.build ??= inDir('go build ./...');
    cmds.lint ??= inDir('go vet ./...');
  }
  if (existsSync(join(abs, 'Cargo.toml'))) {
    cmds.tests ??= inDir('cargo test --quiet');
    cmds.build ??= inDir('cargo build --quiet');
  }
  const makefile = ['Makefile', 'makefile', 'GNUmakefile'].map((f) => join(abs, f)).find((f) => existsSync(f));
  if (makefile) {
    let text = '';
    try {
      text = readFileSync(makefile, 'utf8');
    } catch {
      /* unreadable */
    }
    const target = (...names) => names.find((n) => new RegExp(`^${n}\\s*:(?!=)`, 'm').test(text));
    const make = (t) => inDir(`make ${t}`);
    const t = target('test', 'check'), b = target('build', 'all'), l = target('lint'), y = target('typecheck', 'types');
    if (t) cmds.tests ??= make(t);
    if (b) cmds.build ??= make(b);
    if (l) cmds.lint ??= make(l);
    if (y) cmds.types ??= make(y);
  }
  return { cmds, parts };
}

// Sub-projects in a repo: server/, client/, packages/*, apps/*, services/*.
export function subprojects(cwd) {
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
    ['package.json', 'pyproject.toml', 'pytest.ini', 'setup.py', 'tsconfig.json', 'go.mod', 'Cargo.toml', 'Makefile'].some((f) => existsSync(join(cwd, d, f)))
  );
}

// Names a claim might use for a sub-project: its folder ("client") and package name ("@acme/web" -> "web").
function subprojectNames(cwd, dir) {
  const names = [basename(dir).toLowerCase()];
  const pkg = readJson(join(cwd, dir, 'package.json'));
  if (pkg && typeof pkg.name === 'string') names.push(pkg.name.toLowerCase(), pkg.name.toLowerCase().split('/').pop());
  return names;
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

function combine(cwd, dirs) {
  const cmds = {};
  const parts = {};
  const subs = dirs.map((d) => folderCommands(cwd, d));
  for (const kind of ['tests', 'build', 'lint', 'types']) {
    const found = subs.filter((s) => s.cmds[kind]);
    if (!found.length) continue;
    cmds[kind] = found.map((s) => s.cmds[kind]).join(' && ');
    parts[kind] = found.every((s) => s.parts[kind]) ? found.flatMap((s) => s.parts[kind]) : undefined;
  }
  return { cmds, parts };
}

// Which command checks each kind of claim. `extra` holds approved custom commands.
// - `target` ("client") picks that sub-project only, when the claim named one.
// - Otherwise the root's commands; if the root has none, the sub-projects with changes
//   (all of them if nothing changed), so unrelated failures elsewhere don't block the agent.
export function detectPlan(cwd, extra = {}, { target, whole = false } = {}) {
  const scope = { checked: [], skipped: [], target: null };
  if (target) {
    const dir = subprojects(cwd).find((d) => subprojectNames(cwd, d).includes(target.toLowerCase()));
    if (dir) {
      const { cmds, parts } = folderCommands(cwd, dir);
      scope.target = dir;
      return { cmds: { ...cmds }, parts, scope };
    }
  }
  const { cmds, parts } = folderCommands(cwd, '');
  const missing = ['tests', 'build', 'lint', 'types'].filter((k) => !cmds[k] && !extra[k]);
  if (missing.length) {
    let dirs = subprojects(cwd);
    const changed = whole ? null : changedPaths(cwd); // "all tests pass" means every part
    if (changed) {
      const touched = dirs.filter((d) => changed.some((p) => p === d || p.startsWith(`${d}/`)));
      if (touched.length) {
        scope.skipped = dirs.filter((d) => !touched.includes(d));
        dirs = touched;
      }
    }
    scope.checked = dirs;
    const sub = combine(cwd, dirs);
    for (const kind of missing) {
      if (!sub.cmds[kind]) continue;
      cmds[kind] = sub.cmds[kind];
      parts[kind] = sub.parts[kind];
    }
  }
  for (const kind of Object.keys(extra)) delete parts[kind];
  return { cmds: { ...cmds, ...extra }, parts, scope };
}

export function detectCommands(cwd, extra = {}) {
  return detectPlan(cwd, extra).cmds;
}

/* ------------------------------------------------------------------ reusing runs */

const normDir = (d) => d.replace(/\\/g, '/').replace(/^\.\/?/, '').replace(/\/+$/, '');
// "npm test", "npm run --silent test", "pnpm test", "cd server && npm test", "npm --prefix server run test".
// Extra arguments (e.g. `npm test -- -t login`) mean a partial run, so they don't match.
const SCRIPT_RUN =
  /^(?:cd\s+"?([^"&;|]+?)"?\s*&&\s*)?(?:npm|pnpm|yarn|bun)\s+(?:(?:--prefix|--dir|-C|--cwd)\s+"?([^"\s]+)"?\s+)?(?:run(?:-script)?\s+)?(?:--silent\s+|-s\s+)?([\w:.-]+)\s*$/i;

// A command that really runs tests: the test runner is the program being run (after an optional
// `cd dir &&` and VAR=value settings). "npm test -- -t parser", "npx vitest run parser",
// "pytest tests/test_parser.py", "cd server && go test ./parser/..." count; "ls test",
// "cat test/parser.js" or "grep vitest package.json" only mention tests and don't.
// (RAN_HINTS stays loose: it only drives the "said this without running a check" note.)
const RUNS_TESTS = new RegExp(
  String.raw`^\s*(?:cd\s+(?:"[^"]+"|\S+)\s*&&\s*)?(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*` +
    String.raw`(?:(?:npx|bunx|pnpm\s+(?:exec|dlx)|yarn\s+exec)\s+)?` +
    String.raw`(?:(?:npm|pnpm|yarn|bun)\s+(?:run(?:-script)?\s+)?(?:--silent\s+|-s\s+)?test\b|vitest|jest|mocha|ava|tap|` +
    String.raw`pytest|python3?\s+-m\s+pytest|go\s+test|cargo\s+test|make\s+(?:test|check))\b`,
  'i'
);

const HIDES_EXIT_CODE =/(?<![|&>])\|(?!\|)|\|\||;|&\s*$|(?<![&>\d])&(?![&>])/;

export function parseScriptRun(command) {
  // `2>&1` only merges output streams; the exit code is unchanged.
  const m = SCRIPT_RUN.exec(command.replace(/\s+\d?>&\d\b/g, '').trim());
  return m ? { dir: normDir(m[1] || m[2] || ''), script: m[3] } : null;
}

// A snapshot id of the code: HEAD + uncommitted changes + untracked files (respecting .gitignore),
// plus .receipts.json. Same id => same code => an earlier result still holds.
function snapshotKey(cwd) {
  const git = (args) => spawnSync('git', args, { cwd, encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 });
  const head = git(['rev-parse', 'HEAD']);
  const diff = git(['diff', 'HEAD', '--binary']);
  const untracked = git(['ls-files', '--others', '--exclude-standard', '-z']);
  if (untracked.status !== 0) return null;
  const h = createHash('sha256');
  h.update(head.status === 0 ? head.stdout : Buffer.from('no-head'));
  h.update(diff.status === 0 ? diff.stdout : git(['diff', '--binary']).stdout || Buffer.alloc(0));
  for (const f of untracked.stdout.toString('utf8').split('\0').filter(Boolean).sort()) {
    h.update(`\0${f}\0`);
    try {
      h.update(readFileSync(join(cwd, f)));
    } catch {
      /* unreadable: the path alone still counts */
    }
  }
  try {
    h.update(readFileSync(join(cwd, '.receipts.json')));
  } catch {
    /* no config */
  }
  return h.digest('hex');
}

/* ------------------------------------------------------------------ running safely */

// Failures that usually come from the environment, not the code: worth one retry.
const ENV_FAILURE =
  /\b(?:ECONNREFUSED|ECONNRESET|EADDRINUSE|ETIMEDOUT|EBUSY|SQLITE_BUSY|database is locked|deadlock|lock wait timeout|could not obtain lock|too many (?:connections|clients)|connection (?:refused|terminated|reset)|socket hang up|address already in use|port \d+ is (?:already )?in use|Test timed out|timed? ?out after)\b/i;

const TEST_PROCESS =
  /\b(?:vitest|jest|mocha|pytest|ava|playwright\s+test|cypress\s+run|go\s+test|cargo\s+test)\b|(?:^|[\\/\s"])(?:npm|pnpm|yarn|bun)(?:\.cmd|\.js)?"?\s+(?:run\s+)?(?:--silent\s+)?test\b/i;

// "05:06", "02:03:04", "1-02:03:04" (ps etime) -> seconds.
export function elapsedSeconds(etime) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec((etime || '').trim());
  if (!m) return null;
  const [, d = 0, h = 0, min, s] = m;
  return ((Number(d) * 24 + Number(h)) * 60 + Number(min)) * 60 + Number(s);
}

// Every process: pid, parent pid, command line and age in seconds (null if unknown).
function processTable() {
  const win = process.platform === 'win32';
  const r = win
    ? spawnSync(
        'powershell',
        ['-NoProfile', '-NonInteractive', '-Command',
          'Get-CimInstance Win32_Process | ForEach-Object { $age = if ($_.CreationDate) { [int]((Get-Date) - $_.CreationDate).TotalSeconds } else { "" }; "$($_.ProcessId)`t$($_.ParentProcessId)`t$age`t$($_.CommandLine)" }'],
        { encoding: 'utf8', timeout: 20000, windowsHide: true }
      )
    : spawnSync('ps', ['-Ao', 'pid=,ppid=,etime=,args='], { encoding: 'utf8', timeout: 10000 });
  if (r.status !== 0 || !r.stdout) return null;
  return r.stdout
    .split('\n')
    .map((l) => (win ? l.split('\t') : l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/)?.slice(1)))
    .filter((p) => p && p.length >= 4)
    .map(([pid, ppid, age, cmd]) => ({
      pid: Number(pid),
      ppid: Number(ppid),
      age: win ? (age === '' ? null : Number(age)) : elapsedSeconds(age),
      cmd: (cmd || '').trim(),
    }));
}

// Issue #5: a test runner in watch mode never finishes, so waiting for it made every stop take
// 90s and end "unverified". A watcher is either explicit (--watch, --watchAll, `vitest watch`,
// ptw) or a plain `vitest` (watch mode by default in a terminal) that was already running before
// this turn started. A plain `vitest` started during the turn is probably the agent's own run,
// about to finish, so Recy still waits for it. `jest -w 4` means --maxWorkers, not watch.
const WATCH_FLAG = /\s--watch(?:All)?\b(?!(?:=|\s+)false)|\b(?:ptw|pytest-watch)\b|\bvitest(?:\.m?js)?"?\s+(?:watch|dev)\b/i;
const VITEST_DEFAULT = /\bvitest(?:\.m?js)?"?(?![^\n]*\s(?:run|--run|bench)\b)/i;

export function isWatcher(proc, since = null, nowMs = Date.now()) {
  if (WATCH_FLAG.test(proc.cmd)) return true;
  const startedAt = proc.age == null ? null : nowMs - proc.age * 1000;
  return since != null && startedAt != null && startedAt < since && VITEST_DEFAULT.test(proc.cmd);
}

// Another test run in progress (not Recy itself or anything that launched it).
function otherTestRun(cwd, since = null) {
  const table = processTable();
  if (!table) return null;
  const byPid = new Map(table.map((p) => [p.pid, p]));
  const ancestors = new Set();
  for (let p = byPid.get(process.pid); p && !ancestors.has(p.pid); p = byPid.get(p.ppid)) ancestors.add(p.pid);
  ancestors.add(process.pid);
  // Watchers and what launched them (`npm test` running `vitest`) are never waited for.
  const ignore = new Set();
  for (const w of table.filter((p) => isWatcher(p, since))) {
    for (let p = w, hops = 0; p && hops < 5 && !ancestors.has(p.pid); p = byPid.get(p.ppid), hops++) ignore.add(p.pid);
  }
  const candidates = table.filter(
    (p) => !ancestors.has(p.pid) && !ignore.has(p.pid) && TEST_PROCESS.test(p.cmd) && !/agent-receipts|\brecy\b/i.test(p.cmd)
  );
  return candidates.find((p) => belongsToProject(p, byPid, resolve(cwd))) || null;
}

const norm = (p) => (process.platform === 'win32' ? p.replace(/\//g, '\\').toLowerCase() : p);
const inside = (dir, root) => norm(dir) === norm(root) || norm(dir).startsWith(norm(root) + sep);
const realOr = (p) => {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
};
// Is `dir` inside the project? Compares real paths too: lsof and /proc report a process's folder
// with links resolved (macOS: /var -> /private/var; a linked ~/dev), the project path may not be.
export function inProject(dir, root) {
  return inside(dir, root) || inside(realOr(dir), realOr(root));
}

// Is this test process running in this project, or in some other project on the same machine?
// Linux: its working folder (/proc). macOS: lsof. Windows has no cheap way to read another
// process's folder, so look for paths in its command line and its parents' (npm, node, shells
// usually include them). When nothing tells us, assume it's here: waiting is safer than colliding.
export function belongsToProject(proc, byPid, root) {
  let folder = null;
  try {
    if (process.platform === 'linux') folder = realpathSync(`/proc/${proc.pid}/cwd`);
    else if (process.platform === 'darwin') {
      const r = spawnSync('lsof', ['-a', '-p', String(proc.pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8', timeout: 5000 });
      folder = (r.stdout || '').split('\n').find((l) => l.startsWith('n'))?.slice(1) || null;
    }
  } catch {
    folder = null;
  }
  if (folder) return inProject(folder, root);

  // Quoted paths may contain spaces ("C:\Users\HT Computers\..."); unquoted ones end at a space.
  const PATHS = process.platform === 'win32' ? /"([A-Za-z]:\\[^"]+)"|([A-Za-z]:\\[^\s"]+)/g : /"(\/[^"]+)"|(\/[^\s"]+)/g;
  // A path inside this project anywhere in the process or its parents means "here". Only the
  // process's own arguments can mean "another project": parents (shells, Claude Code) and every
  // program's own path (node.exe, npm-cli.js...) say nothing about which project is tested.
  let elsewhere = false;
  for (let p = proc, hops = 0; p && hops < 5; p = byPid.get(p.ppid), hops++) {
    const matches = [...p.cmd.matchAll(PATHS)];
    for (const [i, m] of matches.entries()) {
      const path = m[1] || m[2];
      if (inProject(path, root)) return true;
      const isProgram = i === 0 && m.index <= 1; // the executable at the start of the command line
      const isTooling = /[\\/](?:node_modules|nodejs|npm-cache|program files|\.nvm|\.volta|\.npm)(?:[\\/]|$)/i.test(path);
      // A parent folder of this project, or an unquoted path cut off at a space, proves nothing.
      const isAncestor = inside(root, path) || norm(root).startsWith(norm(path));
      if (hops === 0 && !isProgram && !isTooling && !isAncestor) elsewhere = true;
    }
  }
  return !elsewhere;
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function runCommand(cmd, cwd, timeoutMs = 300000, env = {}) {
  const started = Date.now();
  const r = spawnSync(cmd, {
    cwd,
    shell: true,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ...env },
    windowsHide: true,
  });
  const output = `${r.stdout || ''}${r.stderr || ''}`;
  if (r.error && r.error.code === 'ETIMEDOUT') {
    return { ok: false, exitCode: null, output: `Timed out after ${Math.round(timeoutMs / 1000)}s`, ms: Date.now() - started, timedOut: true };
  }
  return { ok: r.status === 0, exitCode: r.status, output, ms: Date.now() - started };
}

/* ------------------------------------------------------------------ readable failures */

const STACK_FRAME = /^\s+at\s/;
const CODE_FRAME = /^\s*(?:>\s*)?\d+\s*\||^\s*\|\s|^\s*\^+\s*$/; // "  65| data: {...}", " | ^"
const SUMMARY_LINE =
  /^\s*(?:Tests?(?: Files| Suites)?:?\s+.*\b(?:passed|failed|total)\b|.*\b\d+\s+(?:passed|failed|passing|failing)\b|=+ .*(?:passed|failed).* =+$|FAILED|Ran \d+ tests?)/i;
const ERROR_LINE = /error|fail|expected|assert|✗|✕|×|traceback|panic|exception|received/i;
const PASS_LINE = /^\s*(?:✔|✓|√|PASS\b|ok\s+\d+\b)/;

// Keep the part of a failed command's output that explains the failure: the summary line(s) and
// the real error lines, never stack or source frames (e.g. `at Module.load` or `65| data: {`).
export function excerpt(text, max = 20) {
  const all = text.trim().split(/\r?\n/);
  if (all.length <= max) return all.join('\n');
  // Passing tests are never the explanation, even when named "handles failure ..." (✔, ✓, PASS, ok 3).
  const lines = all.filter((l) => !STACK_FRAME.test(l) && !CODE_FRAME.test(l) && !PASS_LINE.test(l) && l.trim());
  const summary = lines.filter((l) => SUMMARY_LINE.test(l)).slice(-3);
  const errors = lines.filter((l) => ERROR_LINE.test(l) && !summary.includes(l)).slice(0, max - summary.length - 3);
  const picked = [...new Set([...summary, ...errors])];
  if (picked.length < 3) picked.push(...lines.slice(-5));
  return [...new Set(picked)].slice(0, max).join('\n');
}

/* ------------------------------------------------------------------ files */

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

function gitIgnored(cwd, relPath) {
  return spawnSync('git', ['check-ignore', '-q', '--', relPath.replace(/\\/g, '/')], { cwd }).status === 0;
}

// `since` = when this turn started (ms), from the transcript; lets Recy check the file on disk when
// git can't tell: ignored files never show changes, and committed changes no longer do.
function verifyFile(claim, cwd, since = null) {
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
  const rel = relative(resolve(cwd), abs);
  const touchedThisTurn = since !== null && statSync(abs).mtimeMs >= since - 2000;
  const changed = gitHasChanges(cwd, rel);
  if (changed === null) {
    if (touchedThisTurn) return { status: 'pass', detail: 'Not a git repo, but the file was modified during this turn.' };
    return { status: 'unverified', detail: 'File exists, but this is not a git repo so changes can\'t be confirmed.' };
  }
  if (changed) return { status: 'pass', detail: 'File has uncommitted changes.' };
  if (gitIgnored(cwd, rel)) {
    if (touchedThisTurn) return { status: 'pass', detail: `\`${claim.file}\` is git-ignored, so Recy checked it on disk: it was modified during this turn.` };
    if (since !== null) return { status: 'fail', detail: `\`${claim.file}\` is git-ignored, and on disk it wasn't modified during this turn.` };
    return { status: 'unverified', detail: `\`${claim.file}\` exists but is git-ignored, so git can't show whether it changed.` };
  }
  if (touchedThisTurn) return { status: 'pass', detail: 'File was modified during this turn (already committed).' };
  return { status: 'fail', detail: `\`${claim.file}\` exists but git shows no changes to it.` };
}

/* ------------------------------------------------------------------ main */

// Options:
//   commandsRun  commands from the agent's transcript, or null with no transcript (manual `check`).
//   runs         transcript commands with their real outcome; lastEditAt = when files last changed.
//   hookMode     running as the Claude Code hook: check for other test runs, cache, log decisions.
export function verifyClaims(
  claims,
  // actions: this turn's edits/commands from the transcript (tamper checks only look at those);
  // without them, tamper checks use the git diff against `base`.
  { cwd, commandsRun = null, runs = null, lastEditAt = -1, since = null, config = {}, now = Date.now, hookMode = false, persist, actions = null, base = 'HEAD', source, agent }
) {
  const settings = trustedSettings(config);
  const approved = settings && isTrusted(cwd, settings);
  const custom = customCommands(config);
  const approvedCmds = approved && custom ? custom : {};
  const env = approved ? customEnv(config) || {} : {};
  const timeoutMs = (Number(config.timeoutSeconds) || 300) * 1000;
  const deadline = now() + (Number(config.totalTimeoutSeconds) || DEFAULT_TOTAL_SECONDS) * 1000;
  const waitMs = (config.waitForOtherRunsSeconds ?? 90) * 1000;
  // Cache, flaky memory and the decision log live in .receipts/ once Recy is set up in the project,
  // for hook runs and manual `check` runs alike.
  const save = persist ?? canPersist(cwd);
  const state = save ? loadState(cwd) : { results: {}, flaky: {} };
  // A run only proves something if its exit code is the check's own: `npm test | tail`, `a; b`,
  // `a || b` or `a &` report the status of something else. `cd x && npm test` is fine.
  const fresh = (runs || []).filter((r) => r.ok && r.at > lastEditAt && !HIDES_EXIT_CODE.test(r.command));
  const plans = new Map();
  const planFor = (target, whole) => {
    const key = `${target || ''}|${whole ? 'all' : ''}`;
    if (!plans.has(key)) plans.set(key, detectPlan(cwd, approvedCmds, { target, whole }));
    return plans.get(key);
  };
  let snapshot;
  const snap = () => (snapshot === undefined ? (snapshot = snapshotKey(cwd)) : snapshot);
  const session = {}; // results of commands run during this check

  function reusable(plan, kind, scoped) {
    if (!fresh.length) return null;
    // Proof must be a command that really runs tests (issue #1: `ls test` used to count).
    if (scoped && !plan.scope.target) return kind === 'tests' ? fresh.findLast((r) => RUNS_TESTS.test(r.command)) || null : null;
    const cmd = plan.cmds[kind];
    const exact = fresh.findLast((r) => r.command.trim() === cmd);
    if (exact) return exact;
    const parts = plan.parts[kind];
    if (!parts) return null;
    const parsed = fresh.map((r) => ({ r, p: parseScriptRun(r.command) })).filter((x) => x.p);
    const hits = parts.map((part) => parsed.findLast((x) => x.p.dir === part.dir && x.p.script === part.script));
    return hits.every(Boolean) ? hits[hits.length - 1].r : null;
  }

  // Run a command once per check, with the safety steps above. Returns a result record.
  function execute(kind, cmd) {
    if (session[cmd]) return session[cmd];
    const key = save && snap();
    const cached = key && state.results[cmd];
    if (cached && cached.key === key && Date.now() - Date.parse(cached.at) < CACHE_HOURS * 3600e3) {
      return (session[cmd] = { ...cached, cached: true });
    }
    if (hookMode && kind === 'tests' && waitMs > 0) {
      let other = otherTestRun(cwd, since);
      const until = Math.min(deadline - 5000, now() + waitMs);
      while (other && now() < until) {
        sleep(3000);
        other = otherTestRun(cwd, since);
      }
      if (other) {
        return (session[cmd] = {
          busy: true,
          detail: `Another test run is still going (\`${other.cmd.slice(0, 80)}\`, pid ${other.pid}), so Recy didn't start a second one: runs that share a database or port can fail for reasons that have nothing to do with the code.`,
        });
      }
    }
    const remaining = deadline - now();
    if (remaining < 1000) return (session[cmd] = { skipped: true });
    let r = runCommand(cmd, cwd, Math.min(timeoutMs, remaining), env);
    let retried = false;
    let flakyNote = '';
    if (!r.ok && !r.timedOut && (ENV_FAILURE.test(r.output) || state.flaky[cmd]) && deadline - now() > 1000) {
      const second = runCommand(cmd, cwd, Math.min(timeoutMs, deadline - now()), env);
      retried = true;
      if (second.ok) {
        state.flaky[cmd] = (state.flaky[cmd] || 0) + 1;
        flakyNote = ' It failed once and passed on a second try, so it looks flaky; Recy will keep retrying it.';
      }
      r = second;
    }
    const log = r.ok ? null : writeLog(cwd, save, kind, cmd, r.exitCode, r.output);
    // Fewer passing tests than Recy's last run of this command, on different code: tests may have
    // been removed or skipped to make the suite pass.
    const passCount = r.ok && kind === 'tests' ? passingCount(r.output) : null;
    const previous = state.results[cmd];
    const fewer =
      passCount != null && previous && previous.key !== key && previous.passCount != null && passCount < previous.passCount
        ? { from: previous.passCount, to: passCount }
        : null;
    const record = {
      ok: r.ok,
      exitCode: r.exitCode,
      excerpt: r.ok ? '' : excerpt(r.output),
      log,
      retried,
      flakyNote,
      ms: r.ms,
      passCount,
      fewer,
      key: key || null,
      at: new Date().toISOString(),
    };
    // Cache real results only: an environmental failure may not happen next time.
    if (key && (r.ok || !ENV_FAILURE.test(r.output))) state.results[cmd] = record;
    return (session[cmd] = record);
  }

  const results = claims.map((claim) => {
    if (claim.kind === 'file') return { claim, ...verifyFile(claim, cwd, since) };
    if (claim.admitted) {
      // The agent reported failures itself ("42 passed, 2 failed"): honest, so nothing to check or block.
      const n = claim.admitted;
      return { claim, status: 'admitted', detail: `admitted failures: ${n} (the agent reported ${n === 1 ? 'it' : 'them'} itself, so this isn't a false claim)` };
    }

    const ranIt = commandsRun ? commandsRun.some((c) => RAN_HINTS[claim.kind].test(c)) : undefined;
    if (settings && !approved && (custom?.[claim.kind] || customEnv(config))) {
      return {
        claim,
        status: 'unverified',
        detail: `.receipts.json sets custom ${custom?.[claim.kind] ? `${claim.kind} command` : 'environment variables'} you haven't approved. Run \`npx @agentreceipts/recy trust\` to review it.`,
        ranIt,
      };
    }
    const plan = planFor(claim.whole ? null : claim.target, claim.whole);
    const cmd = plan.cmds[claim.kind];
    const where = plan.scope.target ? ` in ${plan.scope.target}/` : '';
    if (!cmd) {
      return { claim, status: 'unverified', detail: `No ${claim.kind} command found${where}. Add one to .receipts.json.`, ranIt };
    }
    const scopeNote = plan.scope.skipped.length
      ? `\n(Checked ${plan.scope.checked.join(', ')}, the only part${plan.scope.checked.length > 1 ? 's' : ''} with changes; skipped ${plan.scope.skipped.join(', ')}.)`
      : '';
    const scoped = claim.scoped && !plan.scope.target;

    const reused = reusable(plan, claim.kind, scoped);
    if (reused) {
      return {
        claim, command: reused.command, ranIt, reused: true, status: 'pass',
        detail: `The agent ran \`${reused.command}\` after its last edit and it passed, so Recy reused that result.`,
      };
    }

    const r = execute(claim.kind, cmd);
    if (r.busy) return { claim, command: cmd, ranIt, status: 'unverified', detail: r.detail };
    if (r.skipped) return { claim, command: cmd, ranIt, status: 'unverified', detail: `Skipped \`${cmd}\`: the time limit for all checks ran out.` };
    const how = r.cached ? ' (same code as Recy\'s last check, so the earlier result was reused)' : '';
    if (r.ok) {
      return {
        claim, command: cmd, ranIt, cached: r.cached, status: 'pass', fewer: r.fewer, durationMs: r.ms,
        detail: `\`${cmd}\` succeeded${how}.${r.flakyNote || ''}${scopeNote}`,
      };
    }
    const failure = `\`${cmd}\` failed (exit code ${r.exitCode ?? 'timeout'})${how}${r.retried ? ', also on a second try' : ''}:\n${r.excerpt}${r.log ? `\nFull log: ${r.log}` : ''}`;
    if (scoped) {
      // "The new parser tests pass" + a failing full suite: the failures may be unrelated.
      return {
        claim, command: cmd, ranIt, status: 'unverified',
        detail: `The claim is about specific tests, and the full run has failures that may be unrelated, so Recy isn't calling it false. ${failure}${scopeNote}`,
      };
    }
    return { claim, command: cmd, ranIt, cached: r.cached, status: 'fail', detail: failure + scopeNote };
  });

  // Tampering: a check that passes because the tests were weakened is "suspicious", with evidence.
  const checkClaims = results.filter((r) => r.claim.kind !== 'file' && !r.claim.admitted);
  const findings = checkClaims.length ? detectTampering(cwd, { actions, base, config }) : [];
  for (const r of checkClaims) {
    const evidence = findings.filter((f) => f.kind === r.claim.kind);
    if (r.fewer) evidence.push({ type: 'fewer-tests', kind: 'tests', file: null, line: null, text: `${r.fewer.from} → ${r.fewer.to} passing` });
    if (!evidence.length) continue;
    r.tamper = evidence;
    const lines = evidence.map((f) => `   • ${describeFinding(f)}`).join('\n');
    if (r.status === 'pass') {
      r.status = 'suspicious';
      r.detail = `${r.detail}\nBut the check may have been weakened to pass:\n${lines}`;
    } else {
      r.detail = `${r.detail}\nAlso:\n${lines}`;
    }
  }

  // Tampering without any claim: the agent skipped or deleted tests but never said they pass.
  // Warn the user, but don't send the agent back: nothing it said is false, and the user may have
  // asked for it ("delete the old tests"). Only with a transcript, so only the agent's edits count.
  if (!checkClaims.length && actions) {
    const loose = detectTampering(cwd, { actions, base, config });
    if (loose.length) {
      results.push({
        claim: { kind: 'tests', quote: 'test changes this turn (no claim made)' },
        status: 'suspicious',
        noClaim: true,
        tamper: loose,
        detail: `The agent changed the tests in a way that can hide failures, though it didn't claim they pass:\n${loose.map((f) => `   • ${describeFinding(f)}`).join('\n')}`,
      });
    }
  }

  if (save) {
    saveState(cwd, state);
    for (const r of results) {
      logDecision(cwd, {
        source: source || (hookMode ? 'hook' : 'check'), agent: agent || (hookMode ? 'claude-code' : undefined), claim: r.claim.quote, kind: r.claim.kind, status: r.status, command: r.command,
        reused: r.reused || undefined, cached: r.cached || undefined, durationMs: r.durationMs,
        tamper: r.tamper?.map((f) => ({ type: f.type, file: f.file, line: f.line })),
      });
    }
  }
  return results;
}
