// `recy export --json`: Recy's record in this project as a stable, versioned JSON file, for the
// Recy Cloud dashboard (or any other tool). Spec: docs/schema.md, docs/schema.v1.json.
//
// Private by design. Built only from Recy's own decision log and memory, never from file
// contents, command output or env values. Paths are made project-relative (or dropped), secrets
// and env assignments are masked, and the git remote is only ever stored as a hash.
// `redact: true` also drops the claim and command text.

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, basename, relative, isAbsolute, resolve, win32 } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readDecisions } from './state.js';
import { loadMemory } from './memory.js';
import { subprojects } from './verify.js';
import { projectPath } from './tamper.js';

export const SCHEMA_VERSION = 1;

const SOURCES = new Set(['hook', 'check', 'ci']);
const AGENTS = new Set(['claude-code', 'cursor', 'codex', 'unknown']);
const KINDS = new Set(['tests', 'build', 'lint', 'types', 'file']);
const STATUSES = new Set(['pass', 'fail', 'unverified', 'suspicious', 'admitted']);

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const git = (cwd, args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : '';
};

// https://user:token@GitHub.com/Org/Repo.git and git@github.com:org/repo all become github.com/org/repo,
// so every clone of a repo gets the same hash.
export function normalizeRemote(url) {
  return url
    .trim()
    .replace(/^[a-z+]+:\/\//i, '')
    .replace(/^[^@/]+@/, '')
    .replace(/^([^/:]+):\d+\//, '$1/') // ssh://host:22/org/repo
    .replace(/^([^/:]+):/, '$1/') // git@host:org/repo
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

// sha256 of the normalized remote URL; without a remote, of the repo's first commit. Never the URL.
export function repoHash(cwd) {
  const remote = git(cwd, ['config', '--get', 'remote.origin.url']) || (() => {
    const first = git(cwd, ['remote']).split('\n')[0];
    return first ? git(cwd, ['remote', 'get-url', first]) : '';
  })();
  if (remote) return sha256(normalizeRemote(remote));
  const root = git(cwd, ['rev-list', '--max-parents=0', 'HEAD']).split('\n')[0];
  return root ? sha256(`root:${root}`) : null;
}

const MARKERS = [
  ['javascript', ['package.json']],
  ['typescript', ['tsconfig.json']],
  ['python', ['pyproject.toml', 'requirements.txt', 'setup.py', 'Pipfile']],
  ['go', ['go.mod']],
  ['rust', ['Cargo.toml']],
  ['ruby', ['Gemfile']],
  ['java', ['pom.xml', 'build.gradle', 'build.gradle.kts']],
  ['php', ['composer.json']],
  ['elixir', ['mix.exs']],
  ['swift', ['Package.swift']],
  ['dart', ['pubspec.yaml']],
];

export function detectLanguages(cwd) {
  const found = new Set();
  for (const dir of ['', ...subprojects(cwd)]) {
    const here = join(cwd, dir);
    for (const [lang, files] of MARKERS) if (files.some((f) => existsSync(join(here, f)))) found.add(lang);
    try {
      if (readdirSync(here).some((f) => /\.(?:csproj|sln)$/i.test(f))) found.add('csharp');
    } catch {
      /* unreadable folder */
    }
  }
  return [...found].sort();
}

function projectName(cwd) {
  try {
    const name = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).name;
    if (typeof name === 'string' && name) return name;
  } catch {
    /* no package.json */
  }
  return basename(resolve(cwd));
}

// ---- privacy -----------------------------------------------------------------

const SECRETS = [
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/g, // GitHub tokens
  /\bsk-[A-Za-z0-9_-]{16,}/g, // OpenAI/Anthropic-style keys
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, // JWT
  /\bnpm_[A-Za-z0-9]{30,}/g, // npm
  /\b[A-Za-z0-9+/_-]*(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[A-Za-z])[A-Za-z0-9+/_-]{32,}={0,2}/g, // long random strings
];
// Windows folder names often contain spaces ("C:\Users\HT Computers\..."): allowed there, as long
// as a separator follows. Unix paths stop at a space, so prose after a path is never swallowed.
const WIN_SEG = String.raw`[^\\/\s"'\x60<>|:]+(?: [^\\/\s"'\x60<>|:]+)*[\\/]`;
const ABS_PATH = new RegExp(
  String.raw`(?:(?<![\w+.-])[A-Za-z]:[\\/](?!\/)|\\\\)(?:${WIN_SEG})*[^\s"'\x60<>|,;)]*|(?:~\/|(?<![\w.~-])\/(?=[\w.-]+\/))[^\s"'\x60<>|,;)]*`,
  'g'
);

// One text field (a claim or a command) made safe to leave the machine.
export function scrub(text, cwd) {
  if (typeof text !== 'string') return text;
  // a drive-letter folder is a Windows path on any OS (logs copied from Windows, WSL)
  const root = (/^[A-Za-z]:[\\/]/.test(cwd) ? win32.resolve(cwd) : resolve(cwd)).replace(/\\/g, '/').toLowerCase();
  let out = text
    .replace(/(\/\/)[^\s/@:]+:[^\s/@]+@/g, '$1<redacted>@') // credentials in URLs
    .replace(/\b(password|passwd|pwd|secret|token|api[_-]?key|auth)(\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s"',;]+)/gi, '$1$2<redacted>')
    .replace(/\b([A-Z_][A-Z0-9_]*)=("[^"]*"|'[^']*'|\S+)/g, '$1=<redacted>'); // FOO=bar env assignments
  out = out.replace(ABS_PATH, (p) => {
    const norm = p.replace(/\\/g, '/');
    if (norm.toLowerCase().startsWith(root + '/')) return norm.slice(root.length + 1);
    // the same folder through a link (macOS: /var is /private/var)
    const rel = projectPath(cwd, p);
    if (!isAbsolute(rel) && !/^(?:[A-Za-z]:|~|\/)/.test(rel)) return rel;
    return '<path>';
  });
  for (const re of SECRETS) out = out.replace(re, '<redacted>');
  return out;
}

// Tamper findings point at files: keep them project-relative, and never an absolute path.
function safeFile(file, cwd) {
  if (typeof file !== 'string') return null;
  if (!isAbsolute(file) && !/^[A-Za-z]:/.test(file)) return file.replace(/\\/g, '/');
  // projectPath compares real paths too (macOS: /var is /private/var; linked folders)
  const rel = projectPath(cwd, file);
  return isAbsolute(rel) || /^[A-Za-z]:/.test(rel) ? basename(file) : rel;
}

// ---- the export ------------------------------------------------------------------

function decisionOf(d, cwd, redact) {
  if (!d || typeof d.at !== 'string' || !KINDS.has(d.kind) || !STATUSES.has(d.status)) return null;
  const out = {
    at: d.at,
    source: SOURCES.has(d.source) ? d.source : 'check', // `recy mcp` is an on-demand check
    // older logs didn't record the agent; the hook only exists for Claude Code
    agent: AGENTS.has(d.agent) ? d.agent : d.source === 'hook' ? 'claude-code' : 'unknown',
    kind: d.kind,
    status: d.status,
  };
  if (!redact && typeof d.claim === 'string') out.claim = scrub(d.claim, cwd);
  if (!redact && typeof d.command === 'string') out.command = scrub(d.command, cwd);
  if (d.reused) out.reused = true;
  if (d.cached) out.cached = true;
  if (Number.isFinite(d.durationMs)) out.durationMs = Math.round(d.durationMs);
  if (Array.isArray(d.tamper) && d.tamper.length) {
    out.tamper = d.tamper
      .filter((t) => t && typeof t.type === 'string')
      .map((t) => ({ type: t.type, file: safeFile(t.file, cwd), line: Number.isInteger(t.line) ? t.line : null }));
  }
  return out;
}

export function buildExport(cwd, { redact = false, version = '0.0.0', now = new Date() } = {}) {
  const decisions = readDecisions(cwd, Infinity).map((d) => decisionOf(d, cwd, redact)).filter(Boolean);
  const { corrections: saved } = loadMemory(cwd);
  const count = (status) => decisions.filter((d) => d.status === status).length;
  const corrections = saved.map((c) => ({
    id: c.id,
    text: c.text,
    ...(typeof c.forbid === 'string' ? { forbid: c.forbid } : {}),
    ...(typeof c.prefer === 'string' ? { prefer: c.prefer } : {}),
    createdAt: typeof c.createdAt === 'string' ? c.createdAt : null,
    repeats: Number.isInteger(c.repeats) ? c.repeats : 0,
  }));
  return {
    schemaVersion: SCHEMA_VERSION,
    recyVersion: version,
    exportedAt: now.toISOString(),
    project: { name: projectName(cwd), repoHash: repoHash(cwd), languages: detectLanguages(cwd) },
    decisions,
    repeats: saved
      .filter((c) => c.repeats > 0)
      .map((c) => ({ correctionId: c.id, text: c.text, forbid: c.forbid ?? null, count: c.repeats, lastAt: c.lastRepeatAt ?? null })),
    corrections,
    stats: {
      verified: count('pass'),
      false: count('fail'),
      unverified: count('unverified'),
      suspicious: count('suspicious'),
      admitted: count('admitted'),
      repeatedMistakes: corrections.reduce((n, c) => n + c.repeats, 0),
    },
  };
}
