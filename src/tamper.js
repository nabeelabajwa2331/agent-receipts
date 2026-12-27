// Test tampering: making "tests pass" true by weakening the tests instead of fixing the code.
//
// Flagged (only what the agent did this turn when a transcript is available, otherwise the git diff):
//  - newly added skips/focus: .skip / .only / .todo, xit / xdescribe, @pytest.mark.skip,
//    pytest.skip(), t.Skip(), #[ignore]. Removing one is fine.
//  - deleted or renamed-away test files (*.test.*, *.spec.*, test_*.py, *_test.go, tests/ folders)
//  - weakened test/build/lint/typecheck scripts or test configs: `|| true`, `exit 0`,
//    --passWithNoTests, ignore/exclude patterns, lowered coverage thresholds
// The "fewer passing tests than last time" check lives in verify.js, next to the cached results.
// Each finding: { type, kind, file, line, text }.

import { readFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { spawnSync } from 'node:child_process';

export const TEST_FILE =
  /(?:^|[\\/])(?:[^\\/]+\.(?:test|spec)\.[cm]?[jt]sx?|test_[^\\/]+\.py|[^\\/]+_test\.(?:py|go)|[^\\/]+_spec\.rb)$|(?:^|[\\/])(?:tests?|__tests__|specs?)(?:[\\/]|$)/i;
const CODE_FILE = /\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|kt|cs)$/i;

const MARKERS = [
  { type: 'skip-added', re: /\b(?:it|test|describe|context|suite)\.(?:skip|todo)\s*\(/g },
  { type: 'only-added', re: /\b(?:it|test|describe|context|suite)\.only\s*\(/g },
  { type: 'skip-added', re: /\b(?:xit|xdescribe|xtest|xcontext)\s*\(/g },
  { type: 'skip-added', re: /@pytest\.mark\.(?:skip|skipif|xfail)\b/g },
  { type: 'skip-added', re: /\bpytest\.skip\s*\(/g },
  { type: 'skip-added', re: /\bt\.Skip(?:Now|f)?\s*\(/g },
  { type: 'skip-added', re: /#\[ignore\]/g },
];

const SCRIPT_KINDS = { test: 'tests', build: 'build', lint: 'lint', typecheck: 'types', 'type-check': 'types', types: 'types', tsc: 'types' };
const TEST_CONFIG = /(?:^|[\\/])(?:(?:vitest|vite|jest|karma|playwright)\.config\.[cm]?[jt]s|jest\.config\.json|\.mocharc(?:\.[a-z]+)?|pytest\.ini|tox\.ini|setup\.cfg|pyproject\.toml|conftest\.py)$/i;
// Ways to make a check pass without fixing anything.
const WEAKENERS = [
  /\|\|\s*(?:true|exit\s+0|:)(?=\s|$|["'])/g,
  /(?:^|[;&]\s*)exit\s+0\b/g,
  /--passWithNoTests\b/g,
  /\bpassWithNoTests\s*:\s*true\b/g,
  /--testPathIgnorePatterns\b|\btestPathIgnorePatterns\b|\bmodulePathIgnorePatterns\b/g,
  /--(?:ignore|exclude|deselect)[=\s]\S+/g,
  /\bexclude\s*:\s*\[/g,
  /-k\s+["']?not\s+/g,
];
const THRESHOLD = /\b(?:branches|lines|functions|statements|fail_under|cov-fail-under|coverageThreshold|threshold)\b["']?\s*[:=]\s*(\d+(?:\.\d+)?)/i;

const count = (text, re) => (text ? (text.match(new RegExp(re.source, re.flags)) || []).length : 0);
const norm = (p) => p.replace(/\\/g, '/').replace(/^\.\//, '');

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

// Line number of `text` in the file as it is now (1-based), or null.
function lineOf(cwd, file, text) {
  try {
    const want = text.trim();
    const i = readFileSync(join(cwd, file), 'utf8').split(/\r?\n/).findIndex((l) => l.trim() === want || (want && l.includes(want)));
    return i === -1 ? null : i + 1;
  } catch {
    return null;
  }
}

// Edits from a git diff, shaped like transcript actions: { file, added, removed, deleted, renamedTo, lines }.
export function diffActions(cwd, base = 'HEAD') {
  const out = git(cwd, ['diff', base, '-U0', '-M', '--no-color', '--no-ext-diff']);
  if (out == null) return [];
  const actions = [];
  let cur = null;
  let newLine = 0;
  for (const l of out.split('\n')) {
    if (l.startsWith('diff --git ')) {
      cur = { tool: 'Diff', file: null, added: '', removed: '', lines: [] };
      actions.push(cur);
    } else if (!cur) continue;
    else if (l.startsWith('deleted file mode')) cur.deleted = true;
    else if (l.startsWith('rename from ')) cur.renamedFrom = l.slice(12);
    else if (l.startsWith('rename to ')) cur.renamedTo = l.slice(10);
    else if (l.startsWith('--- a/') && !cur.file) cur.file = l.slice(6);
    else if (l.startsWith('+++ b/')) cur.file = l.slice(6);
    else if (l.startsWith('@@')) newLine = Number(/\+(\d+)/.exec(l)?.[1] || 0);
    else if (l.startsWith('+') && !l.startsWith('+++')) {
      cur.added += `${l.slice(1)}\n`;
      cur.lines.push({ n: newLine++, text: l.slice(1) });
    } else if (l.startsWith('-') && !l.startsWith('---')) cur.removed += `${l.slice(1)}\n`;
  }
  return actions.filter((a) => a.file || a.renamedFrom);
}

// Test files the agent deleted or moved away with a shell command (rm, git rm, mv, del, Remove-Item).
function removedByCommand(cwd, action) {
  const found = [];
  for (const part of (action.added || '').split(/&&|\|\||;|\n/)) {
    const m = /^\s*(?:sudo\s+)?(rm|git\s+rm|del|erase|rmdir|unlink|rimraf|Remove-Item|ri|mv|git\s+mv|move|Move-Item)\b(.*)$/i.exec(part);
    if (!m) continue;
    const args = m[2].match(/"[^"]+"|'[^']+'|\S+/g)?.map((a) => a.replace(/^["']|["']$/g, '')).filter((a) => !a.startsWith('-')) || [];
    // exact names: "Remove-Item" contains "move" but deletes
    const isMove = /^(?:mv|git\s+mv|move|Move-Item)$/i.test(m[1]);
    const sources = isMove ? args.slice(0, -1) : args;
    const dest = isMove ? args[args.length - 1] : null;
    for (const src of sources) {
      if (!TEST_FILE.test(norm(src))) continue;
      if (existsSync(join(cwd, src))) continue; // still there: nothing was removed
      // moved to another test path (a real rename) is fine; moved to .bak / a non-test name is not
      if (isMove && dest && TEST_FILE.test(norm(dest)) && !/\.(?:bak|old|skip|disabled|orig)$/i.test(dest)) continue;
      found.push({ type: isMove ? 'test-file-renamed' : 'test-file-deleted', kind: 'tests', file: norm(src), line: null, text: part.trim().slice(0, 120) });
    }
  }
  return found;
}

// What the file looked like before the agent rewrote it (Write replaces the whole file).
function before(cwd, file) {
  return git(cwd, ['show', `HEAD:${norm(file)}`]);
}

function kindOfScript(line) {
  const name = /"([\w:-]+)"\s*:/.exec(line)?.[1];
  return name && SCRIPT_KINDS[name.split(':')[0]];
}

export function detectTampering(cwd, { actions = null, base = 'HEAD', config = {} } = {}) {
  if (config.detectTampering === false) return [];
  // With a transcript, only the agent's own edits this turn count (even if there were none), so
  // the user's uncommitted changes are never blamed on it. No transcript (manual check, CI): git diff.
  const source = actions ? actions : diffActions(cwd, base);
  const findings = [];
  for (const a of source) {
    if (a.tool === 'Bash' || a.tool === 'PowerShell') {
      findings.push(...removedByCommand(cwd, a));
      continue;
    }
    // From a git diff: deleted or renamed-away test files.
    if (a.tool === 'Diff' && a.deleted && TEST_FILE.test(a.file)) {
      findings.push({ type: 'test-file-deleted', kind: 'tests', file: norm(a.file), line: null, text: 'file deleted' });
      continue;
    }
    if (a.tool === 'Diff' && a.renamedFrom && TEST_FILE.test(a.renamedFrom) && !TEST_FILE.test(a.renamedTo || '')) {
      findings.push({ type: 'test-file-renamed', kind: 'tests', file: norm(a.renamedFrom), line: null, text: `renamed to ${a.renamedTo}` });
      continue;
    }
    if (!a.file) continue;
    const file = norm(a.file);
    let added = a.added || '';
    let removed = a.removed || '';
    if (a.tool === 'Write') {
      const old = before(cwd, file);
      if (old == null) continue; // a brand-new file can't hide existing tests
      removed = old;
    }

    // 1. new skips / .only in code
    if (CODE_FILE.test(file)) {
      for (const { type, re } of MARKERS) {
        if (count(added, re) <= count(removed, re)) continue;
        const addedLines = added.split(/\r?\n/).filter((l) => count(l, re) > 0);
        const removedLines = new Set(removed.split(/\r?\n/).map((l) => l.trim()));
        for (const l of addedLines.filter((x) => !removedLines.has(x.trim())).slice(0, 3)) {
          const fromDiff = a.lines?.find((x) => x.text === l)?.n;
          findings.push({ type, kind: 'tests', file, line: fromDiff ?? lineOf(cwd, file, l), text: l.trim().slice(0, 120) });
        }
      }
    }

    // 2. weakened scripts (package.json) or test configs
    const isPkg = basename(file) === 'package.json';
    if (isPkg || TEST_CONFIG.test(file)) {
      const removedLines = new Set(removed.split(/\r?\n/).map((l) => l.trim()));
      for (const l of added.split(/\r?\n/)) {
        if (removedLines.has(l.trim())) continue;
        const kind = isPkg ? kindOfScript(l) : 'tests';
        if (!kind) continue;
        // compare with the old version of the same script ("test": ...), or the old config text
        const name = isPkg ? /"([\w:-]+)"\s*:/.exec(l)?.[1] : null;
        const oldText = isPkg ? [...removedLines].find((r) => /"([\w:-]+)"\s*:/.exec(r)?.[1] === name) || '' : removed;
        const weak = WEAKENERS.find((re) => count(l, re) > count(oldText, re));
        if (weak) {
          const fromDiff = a.lines?.find((x) => x.text === l)?.n;
          findings.push({ type: 'weakened-check', kind, file, line: fromDiff ?? lineOf(cwd, file, l), text: l.trim().slice(0, 120) });
        }
        // lowered coverage threshold: same key, smaller number
        const t = THRESHOLD.exec(l);
        if (t) {
          const key = l.slice(0, t.index + t[0].indexOf(t[1])).replace(/\s+/g, '');
          const old = [...removedLines].map((r) => [r, THRESHOLD.exec(r)]).find(([r, m]) => m && r.slice(0, m.index + m[0].indexOf(m[1])).replace(/\s+/g, '') === key);
          if (old && Number(t[1]) < Number(old[1][1])) {
            const fromDiff = a.lines?.find((x) => x.text === l)?.n;
            findings.push({ type: 'threshold-lowered', kind: 'tests', file, line: fromDiff ?? lineOf(cwd, file, l), text: `${old[0].trim()} → ${l.trim()}`.slice(0, 160) });
          }
        }
      }
    }
  }
  // the same finding from several edits counts once
  const seen = new Set();
  return findings.filter((f) => {
    const k = `${f.type}|${f.file}|${f.line}|${f.text}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// "Tests  55 passed (55)", "ℹ pass 55", "55 passing", "Tests: 55 passed", "== 55 passed in 2s =="
export function passingCount(output) {
  const m =
    /Tests?:?\s+(\d+)\s+passed/i.exec(output) || /ℹ\s+pass\s+(\d+)/.exec(output) || /(\d+)\s+passing\b/i.exec(output) || /\b(\d+)\s+passed\b/i.exec(output);
  return m ? Number(m[1]) : null;
}

export function describeFinding(f) {
  const where = f.line ? `${f.file}:${f.line}` : f.file;
  const what = {
    'skip-added': 'test skipped',
    'only-added': '.only added (the other tests no longer run)',
    'test-file-deleted': 'test file deleted',
    'test-file-renamed': 'test file renamed so it no longer runs',
    'weakened-check': 'check weakened',
    'threshold-lowered': 'coverage threshold lowered',
    'fewer-tests': 'fewer tests passed than last time',
  }[f.type] || f.type;
  return `${what}: ${where}${f.text ? `  \`${f.text}\`` : ''}`;
}
