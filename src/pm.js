// Which package manager a project uses (npm, pnpm, yarn or bun), so Recy can:
//  1. run its own checks with it (`pnpm test`, not `npm run test`), and
//  2. flag the agent for installing with a different one (`npm install` in a pnpm project),
//     without the user having to type a correction first.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const LOCKFILES = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'],
  ['npm-shrinkwrap.json', 'npm'],
];
const MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);

// { manager, source } for one folder, or null when nothing says which one it uses.
function detectIn(dir) {
  try {
    const field = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).packageManager;
    const name = typeof field === 'string' ? field.split('@')[0] : null;
    if (MANAGERS.has(name)) return { manager: name, source: `"packageManager": "${field}" in package.json` };
  } catch {
    /* no or unreadable package.json */
  }
  const found = LOCKFILES.filter(([file]) => existsSync(join(dir, file)));
  // Two different lockfiles: the project is already mixed, so don't guess.
  if (new Set(found.map(([, m]) => m)).size !== 1) return null;
  return { manager: found[0][1], source: found[0][0] };
}

// A sub-project (server/, packages/api) uses its own lockfile if it has one, else the root's.
export function detectPackageManager(root, dir = '') {
  return (dir && detectIn(join(root, dir))) || detectIn(root);
}

const available = new Map();
function installed(manager) {
  if (manager === 'npm') return true;
  if (!available.has(manager)) {
    const r = spawnSync(manager, ['--version'], { shell: true, encoding: 'utf8', timeout: 10000, windowsHide: true });
    available.set(manager, r.status === 0);
  }
  return available.get(manager);
}

// The command that runs `script` in `dir` with the project's manager. Falls back to npm when the
// manager isn't installed here: a missing tool must never turn into a false "failed".
export function scriptCommand(manager, dir, script) {
  const m = manager && installed(manager) ? manager : 'npm';
  const q = dir ? `"${dir}"` : '';
  switch (m) {
    case 'pnpm':
      return dir ? `pnpm --silent --dir ${q} run ${script}` : `pnpm --silent run ${script}`;
    case 'yarn':
      return dir ? `yarn --cwd ${q} run ${script}` : `yarn run ${script}`;
    case 'bun':
      return dir ? `bun --cwd ${q} run ${script}` : `bun run ${script}`;
    default:
      return dir ? `npm --prefix ${q} run --silent ${script}` : `npm run --silent ${script}`;
  }
}

// Installing with another manager than the project's writes a second lockfile and can break the
// project. Only install-type commands count; `npx tool` or `npm run x` don't.
const INSTALLS = {
  npm: /(?:^|[;&|(]\s*)npm\s+(?:install|i|ci|add|uninstall|remove|rm|un|update|up|upgrade)\b/,
  pnpm: /(?:^|[;&|(]\s*)pnpm\s+(?:install|i|add|remove|rm|uninstall|update|up|upgrade)\b/,
  // `yarn add x`, `yarn install`, or a bare `yarn` (which installs)
  yarn: /(?:^|[;&|(]\s*)yarn(?:\s+(?:install|add|remove|upgrade|up)\b|\s*(?:$|[;&|)]))/,
  bun: /(?:^|[;&|(]\s*)bun\s+(?:install|i|add|a|remove|rm|update|upgrade)\b/,
};
// Text that only prints or records words (echo, printf, commit messages) isn't running anything.
const SAYS_ONLY = /(?:^|&&|\|\||[;|\n])\s*(?:echo|printf)\b[^\n;&|]*|\s(?:-m|--message)(?:=|\s+)(?:"(?:[^"\\]|\\.)*"|'[^']*'|\S+)/g;

// Returns repeat-style entries ({ correction, tool, command }) for the report, one per wrong manager.
export function findWrongManager(root, actions, config = {}) {
  if (config.enforcePackageManager === false) return [];
  const hits = [];
  const seen = new Set();
  for (const a of actions) {
    if ((a.tool !== 'Bash' && a.tool !== 'PowerShell') || !a.added) continue;
    for (const part of a.added.replace(SAYS_ONLY, ' ').split(/\n/)) {
      const cd = /^\s*cd\s+(?:"([^"]+)"|(\S+))\s*&&/.exec(part);
      const project = detectPackageManager(root, cd ? (cd[1] || cd[2]).replace(/\\/g, '/').replace(/^\.\//, '') : '');
      if (!project) continue;
      for (const [other, re] of Object.entries(INSTALLS)) {
        if (other === project.manager || seen.has(other) || !re.test(part)) continue;
        seen.add(other);
        hits.push({
          tool: 'Bash',
          command: part.trim().slice(0, 80),
          correction: {
            id: 0,
            auto: true,
            text: `this project uses ${project.manager} (${project.source})`,
            prefer: project.manager,
            forbid: other,
          },
        });
      }
    }
  }
  return hits;
}
