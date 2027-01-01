// Test tampering: making "tests pass" true by weakening the tests instead of fixing the code.
//
// Flagged (only what the agent did this turn when a transcript is available, otherwise the git diff):
//  - newly added skips/focus: .skip / .only / .todo, xit / xdescribe, @pytest.mark.skip,
//    pytest.skip(), t.Skip(), #[ignore]. Removing one is fine.
//  - deleted or renamed-away test files (*.test.*, *.spec.*, test_*.py, *_test.go, tests/ folders)
//  - weakened test/build/lint/typecheck scripts or test configs: `|| true`, `exit 0`,
//    --passWithNoTests, ignore/exclude patterns, lowered coverage thresholds, raised test
//    timeouts, and narrowed test globs or a test script cut down to some files/test names
// The "fewer passing tests than last time" check lives in verify.js, next to the cached results.
// Each finding: { type, kind, file, line, text }.

import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { join, basename, dirname, relative, resolve, isAbsolute } from 'node:path';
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
// Snapshot files: the "expected output" of snapshot tests (Jest/Vitest .snap, syrupy .ambr, Go/other
// golden files, insta snapshots, Playwright screenshot folders). Updating them can hide a behaviour change.
export const SNAPSHOT_FILE = /(?:^|[\\/])__snapshots__[\\/]|\.(?:snap|ambr|golden)$|(?:^|[\\/])snapshots[\\/][^\\/]+\.snap\.new$|-snapshots[\\/]/i;
// Commands that rewrite snapshots so they match whatever the code now produces.
const RUNNER = String.raw`(?:jest|vitest|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?::\S+)?|npx\s+(?:jest|vitest)|playwright\s+test)`;
const SNAPSHOT_UPDATE = [
  new RegExp(String.raw`\b${RUNNER}\b[^\n;&|]*\s(?:-u|--update(?:Snapshots?|-snapshots)?|--updateSnapshot)\b`, 'i'),
  /\bpytest\b[^\n;&|]*\s--snapshot-update\b/i, // syrupy
  /\bcargo\s+insta\s+(?:accept|review)\b|\bcargo\s+insta\s+test\b[^\n;&|]*--accept\b/i,
  /\b(?:UPDATE_SNAPSHOTS?|UPDATE_GOLDEN|GOLDEN_UPDATE|INSTA_UPDATE)=(?:1|true|always|yes)\b/i,
  /\bgo\s+test\b[^\n;&|]*\s-(?:update|golden)\b/i,
];
export const isSnapshotUpdate = (command) => SNAPSHOT_UPDATE.some((re) => re.test(command || ''));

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

// Raising a test timeout makes slow or hanging tests pass.
const TIMEOUT = /\b(?:testTimeout|hookTimeout|teardownTimeout|timeout|slowTestThreshold)\b["']?\s*(?:[:=]|\s(?=\d))\s*(\d+)/i;
// Which tests run: narrowing these hides the rest.
const GLOB_KEY = /\b(?:include|testMatch|testRegex|testpaths|python_files|roots|spec|testDir|testFiles)\b["']?\s*[:=]\s*(.+)/i;
// A lone glob entry in a list: `'src/**/*.test.ts',`
const GLOB_ENTRY = /^["'][^"']*(?:\*|\.test\.|\.spec\.|test_)[^"']*["'],?$/;
// Arguments that pick out some tests: a test file, a folder, or a name filter.
const NARROWING_ARGS = /(?:^|\s)(?:-t|--testNamePattern|--grep|-g|--testPathPattern|--filter|-k)\b|(?:^|\s)(?!-)\S*(?:\.(?:test|spec)\.|test_|_test\.|[\\/])\S*/;

// The old line with the same key as `line`, and both values (e.g. testTimeout: 5000 -> 60000).
function sameKey(line, removedLines, re) {
  const m = re.exec(line);
  if (!m) return null;
  const key = line.slice(0, m.index + m[0].length - m[1].length).replace(/[\s"']+/g, '');
  for (const r of removedLines) {
    const o = re.exec(r);
    if (o && r.slice(0, o.index + o[0].length - o[1].length).replace(/[\s"']+/g, '') === key && o[1] !== m[1]) return { line: r, before: o[1], now: m[1] };
  }
  return null;
}
const stars = (s) => (s.match(/\*/g) || []).length;
// list entries, comma- or space-separated: ['a', 'b'] / testpaths = tests integration
const entries = (s) => (GLOB_KEY.exec(s)?.[1] || '').replace(/[[\](){}"'`]/g, ' ').split(/[,\s]+/).filter(Boolean).length;
const scriptValue = (s) => /"[\w:-]+"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(s || '')?.[1] ?? null;

const count = (text, re) => (text ? (text.match(new RegExp(re.source, re.flags)) || []).length : 0);
const norm = (p) => p.replace(/\\/g, '/').replace(/^\.\//, '');

// Claude Code sends absolute paths ("C:\proj\test\pay.test.js"); findings, git and line lookups
// need them relative to the project. Paths outside the project are left as they are.
const real = (p) => {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
};
export function projectPath(cwd, file) {
  if (!isAbsolute(file)) return norm(file);
  const root = real(resolve(cwd));
  // the file (or its folders) may not exist: resolve the nearest folder that does, keep the rest
  let abs = file;
  for (let dir = file, rest = ''; ; ) {
    if (existsSync(dir)) {
      abs = rest ? join(real(dir), rest) : real(dir);
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    rest = rest ? join(basename(dir), rest) : basename(dir);
    dir = parent;
  }
  let rel = relative(root, abs);
  if (process.platform === 'win32' && (rel.startsWith('..') || isAbsolute(rel))) {
    const r = relative(root.toLowerCase(), abs.toLowerCase()); // drive letters and case can differ
    if (!r.startsWith('..') && !isAbsolute(r)) rel = abs.slice(abs.length - r.length);
  }
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? norm(rel) : norm(file);
}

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
    else if (l.startsWith('new file mode')) cur.created = true;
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
      if (existsSync(resolve(cwd, src))) continue; // still there: nothing was removed
      // moved to another test path (a real rename) is fine; moved to .bak / a non-test name is not
      if (isMove && dest && TEST_FILE.test(norm(dest)) && !/\.(?:bak|old|skip|disabled|orig)$/i.test(dest)) continue;
      found.push({ type: isMove ? 'test-file-renamed' : 'test-file-deleted', kind: 'tests', file: projectPath(cwd, src), line: null, text: part.trim().slice(0, 120) });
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
      // `jest -u` etc.: the tests pass because their expected output was overwritten
      for (const part of (a.added || '').split('\n').filter(isSnapshotUpdate)) {
        findings.push({ type: 'snapshot-updated', kind: 'tests', file: null, line: null, text: part.trim().slice(0, 120) });
      }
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
    const file = projectPath(cwd, a.file);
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
        if (kind !== 'tests') continue;
        const at = () => a.lines?.find((x) => x.text === l)?.n ?? lineOf(cwd, file, l);
        // raised test timeout: same key, bigger number (slow or hanging tests now "pass")
        const old = sameKey(l, removedLines, TIMEOUT);
        if (old && Number(old.now) > Number(old.before)) {
          findings.push({ type: 'timeout-raised', kind, file, line: at(), text: `${old.line.trim()} → ${l.trim()}`.slice(0, 160) });
        }
        // narrowed test globs: fewer wildcards or entries for the same key ("**/*.test.ts" -> "src/cart.test.ts")
        const g = sameKey(l, removedLines, GLOB_KEY);
        if (g && (stars(l) < stars(g.line) || entries(l) < entries(g.line))) {
          findings.push({ type: 'tests-narrowed', kind, file, line: at(), text: `${g.line.trim()} → ${l.trim()}`.slice(0, 160) });
        }
        // a test script cut down to some files or test names: "vitest run" -> "vitest run src/cart.test.ts"
        if (isPkg) {
          const now = scriptValue(l);
          const before = scriptValue(oldText);
          if (now != null && before != null && now !== before && now.startsWith(before) && NARROWING_ARGS.test(now.slice(before.length))) {
            findings.push({ type: 'tests-narrowed', kind, file, line: at(), text: `${oldText.trim()} → ${l.trim()}`.slice(0, 160) });
          }
        }
      }
      // a test glob removed from a list (a line of its own, not added back)
      if (!isPkg) {
        const addedSet = new Set(added.split(/\r?\n/).map((l) => l.trim()));
        const globs = (set) => [...set].filter((x) => GLOB_ENTRY.test(x)).length;
        // one glob swapped for another isn't narrowing; ending up with fewer is
        for (const r of globs(addedSet) < globs(removedLines) ? removedLines : []) {
          if (addedSet.has(r) || !GLOB_ENTRY.test(r)) continue;
          findings.push({ type: 'tests-narrowed', kind: 'tests', file, line: null, text: `removed ${r}`.slice(0, 160) });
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

// Every change to EXISTING tests or test setup, for a human to review. Tampering detection above
// only catches known tricks (.skip, || true...); a rewritten assertion (toBe(125) -> toBe(120))
// gets past it. So any edit to a test file, a test config or the test script is listed, and the
// GitHub Action can require a review. New test files aren't listed: adding tests is good.
// Each entry: { file, what: 'test'|'config'|'script', change: 'modified'|'deleted'|'renamed', onlyAdded?, renamedTo? }
const isTestScriptLine = (l) => kindOfScript(l) === 'tests';

// ---- what an edit did inside a test file (notes for the reviewer, not accusations) ----
// Assertions: JS (expect, assert, t.is...), Python (assert, self.assertX), Go (t.Error/Fatal, assert./require.), Rust (assert!).
const ASSERTION = /\bexpect\s*\(|\bassert(?:\.\w+)?\s*\(|^\s*assert\s+\S|\bself\.assert\w*\s*\(|\bt\.(?:is|not|deepEqual|true|false|equal|notEqual|assert|throws)\s*\(|\b(?:assert|require)\.\w+\s*\(|\bt\.(?:Errorf?|Fatalf?)\s*\(|\bassert(?:_eq|_ne)?!\s*\(/gm;
// Exact checks, and the loose ones they get swapped for.
// (the name must be followed by "(": `toBe` is not `toBeDefined`; `toThrow()` with nothing to match is loose)
const STRONG = /\.(?:toBe|toEqual|toStrictEqual|toMatchObject|toHaveBeenCalledWith|toHaveBeenCalledTimes|toHaveLength|toContainEqual)\s*\(|\.toThrow(?:Error)?\s*\(\s*[^)\s]|\bassert(?:Equal|Equals|DictEqual|ListEqual|CountEqual|Raises)\b|\bassert\.(?:equal|strictEqual|deepEqual|deepStrictEqual|throws)\b|\bassert_eq!/;
const WEAK = /\.(?:toBeDefined|toBeTruthy|toBeFalsy|toBeInstanceOf)\s*\(|\.not\.(?:toBeNull|toBeUndefined|toThrow)\s*\(|\bexpect\.any(?:thing)?\s*\(|\bassert(?:True|False|IsNotNone|IsNone|Is)\b|\bassert\.(?:ok|notEqual)\b|^\s*assert\s+\w+\s*$/m;
// Mocks that replace real code (the test may no longer run what it claims to test).
const MOCK = /\b(?:jest|vi)\.(?:mock|doMock|unstable_mockModule|stubGlobal)\s*\(|\.mock(?:Implementation|ReturnValue|ResolvedValue|RejectedValue)(?:Once)?\s*\(|\bsinon\.(?:stub|mock|fake|replace)\b|\b(?:mock\.patch|mocker\.patch|monkeypatch\.setattr)\b|@(?:mock\.)?patch\s*\(|\bnock\s*\(/;
const countOf = (text, re) => (text.match(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')) || []).length;

// The call an expectation is about, without its value: `expect(total).toBe(` for `expect(total).toBe(125)`.
const checkTarget = (line) => /^(.*?\.(?:toBe|toEqual|toStrictEqual|toHaveLength|toHaveBeenCalledTimes)\s*\()(.*)\)\s*;?\s*$/.exec(line.trim()) || /^(\s*self\.assertEqual\s*\([^,]+,)(.*)\)\s*$/.exec(line.trim()) || /^(\s*assert\s+.+?==)(.+)$/.exec(line.trim());

// Test blocks in a piece of code: JS it()/test(), Python def test_*, Go func Test*. Approximate by
// design (no parser, no dependencies): a block runs until the next block starts.
const BLOCK_START = /^[ \t]*(?:(?:it|test)(?:\.(?:only|concurrent|each\([^)]*\)))?\s*\(\s*(['"`])(.+?)\1|(?:async\s+)?def\s+(test_\w+)\s*\(|func\s+(Test\w+)\s*\()/gm;
const NEXT_BLOCK = /^[ \t]*(?:(?:it|test|describe)(?:\.\w+)?\s*\(|(?:async\s+)?def\s+\w+\s*\(|func\s+\w+|class\s+\w+)/m;
function testBlocks(code) {
  const blocks = [];
  for (const m of code.matchAll(BLOCK_START)) {
    const rest = code.slice(m.index + m[0].length);
    const end = rest.search(NEXT_BLOCK);
    blocks.push({ name: m[2] || m[3] || m[4], text: m[0] + (end === -1 ? rest : rest.slice(0, end)) });
  }
  return blocks;
}
// Assertions inside a test block (ASSERTION above, plus snapshot matchers, pytest.raises, Go subtests that do the checking).
const BLOCK_ASSERTS = /\bexpect\s*[(.]|\bassert\w*[\s(!.]|\bself\.assert\w*|\bpytest\.raises\b|\bt\.(?:Errorf?|Fatalf?|Fail\w*|Run)\s*\(|\b(?:assert|require)\.\w+|\bshould\b|\.to\.|\bt\.(?:is|not|deepEqual|true|false|throws|snapshot)\s*\(/;
// Errors that can no longer fail the test.
const SWALLOW = [
  { re: /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/g, label: 'catch {}' },
  { re: /\.catch\s*\(\s*(?:\(\s*\w*\s*\)|\w+)\s*=>\s*(?:\{\s*\}|null|undefined|void 0)\s*\)/g, label: '.catch(() => {})' },
  { re: /^\s*except\b[^:\n]*:\s*\n?\s*pass\b/gm, label: 'except: pass' },
];
// A `catch` with a body that neither rethrows nor checks anything: the error just disappears.
const CATCH_BODY = /\bcatch\s*(?:\([^)]*\))?\s*\{([^{}]*)\}/g;
// An assertion that only runs when a condition holds: `if (result) { expect(...) }`.
const CONDITIONAL = /^\s*if\s*\(.*\)\s*\{?\s*(?:\n\s*)?(?:expect|assert)\w*\s*\(/gm;

// `current`: the whole file as it is now, when known. An edit or a diff often holds only part of a
// test block (just its first line), so each changed block is checked in full in the current file.
export function reviewNotes(added, removed, current = null) {
  const notes = [];
  const full = current ? testBlocks(current) : [];
  // tests that check nothing: new or changed blocks with no assertion in them
  for (const b of testBlocks(added)) {
    if (removed.includes(b.text.trim())) continue; // already there before this change
    // `it('charges', chargeTest)`: the body is defined elsewhere, so we can't tell
    if (/^[^\n]*?,\s*[\w$.]+\s*\)\s*;?\s*$/.test(b.text.split('\n')[0]) && !/=>|function/.test(b.text.split('\n')[0])) continue;
    const whole = full.find((x) => x.name === b.name) || b;
    if (!BLOCK_ASSERTS.test(whole.text)) notes.push({ type: 'no-assertions', text: b.name });
  }
  for (const { re, label } of SWALLOW) {
    if (countOf(added, re) > countOf(removed, re)) notes.push({ type: 'error-swallowed', text: label });
  }
  const silentCatches = (t) => [...t.matchAll(CATCH_BODY)].filter((m) => m[1].trim() && !/\bthrow\b|expect|assert|\bfail\s*\(|\breject\s*\(/.test(m[1])).length;
  if (silentCatches(added) > silentCatches(removed)) {
    const m = [...added.matchAll(CATCH_BODY)].find((x) => x[1].trim() && !/\bthrow\b|expect|assert|\bfail\s*\(|\breject\s*\(/.test(x[1]));
    notes.push({ type: 'error-swallowed', text: m[0].replace(/\s+/g, ' ').slice(0, 80) });
  }
  if (countOf(added, CONDITIONAL) > countOf(removed, CONDITIONAL)) {
    notes.push({ type: 'conditional-assertion', text: added.match(new RegExp(CONDITIONAL.source, 'm'))[0].trim().replace(/\s+/g, ' ').slice(0, 80) });
  }
  const before = removed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const after = added.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const afterSet = new Set(after);
  const gone = before.filter((l) => !afterSet.has(l));
  const beforeSet = new Set(before);
  const fresh = after.filter((l) => !beforeSet.has(l));
  // expected value changed: same check, different value (toBe(125) -> toBe(120))
  for (const old of gone) {
    const o = checkTarget(old);
    if (!o) continue;
    const now = fresh.find((l) => checkTarget(l)?.[1] === o[1] && checkTarget(l)[2] !== o[2]);
    if (now) notes.push({ type: 'expected-value-changed', text: `${old} → ${now}` });
  }
  // a strict check replaced by a loose one (toBe(125) -> toBeDefined())
  const weakened = gone.filter((l) => STRONG.test(l)).length > fresh.filter((l) => STRONG.test(l)).length;
  const loosened = fresh.filter((l) => WEAK.test(l)).length > gone.filter((l) => WEAK.test(l)).length;
  if (weakened && loosened) notes.push({ type: 'weaker-assertion', text: `${gone.find((l) => STRONG.test(l))} → ${fresh.find((l) => WEAK.test(l))}` });
  for (const l of fresh.filter((x) => MOCK.test(x)).slice(0, 2)) if (!gone.some((g) => g === l)) notes.push({ type: 'mock-added', text: l });
  return { notes, assertionsBefore: countOf(removed, ASSERTION), assertionsAfter: countOf(added, ASSERTION) };
}

function describeNote(n) {
  if (n.type === 'fewer-assertions') return `${n.before - n.after} fewer assertion${n.before - n.after === 1 ? '' : 's'} (${n.before} → ${n.after})`;
  if (n.type === 'no-assertions') return `test "${n.text}" has no assertion, so it can't fail`;
  const label = {
    'expected-value-changed': 'expected value changed',
    'weaker-assertion': 'weaker check',
    'mock-added': 'mock added (real code may no longer run)',
    'error-swallowed': "errors swallowed (the test can't fail on them)",
    'conditional-assertion': 'assertion only runs sometimes',
  }[n.type] || n.type;
  return `${label}: \`${String(n.text).slice(0, 110)}\``;
}

export function testChanges(cwd, { actions = null, base = 'HEAD', config = {} } = {}) {
  if (config.reviewTestChanges === false) return [];
  const source = actions ? actions : diffActions(cwd, base);
  const byFile = new Map();
  const asserts = new Map(); // file -> { before, after } summed over every edit of it
  const add = (entry, edit) => {
    const prev = byFile.get(entry.file);
    // a later delete/rename outranks a modification of the same file; onlyAdded holds only if every edit only added
    if (!prev) byFile.set(entry.file, { ...entry, notes: [] });
    else byFile.set(entry.file, { ...prev, ...(entry.change !== 'modified' ? { change: entry.change, renamedTo: entry.renamedTo } : {}), onlyAdded: !!(prev.onlyAdded && entry.onlyAdded) || undefined });
    // what the edit did inside a test file: weaker or changed checks, new mocks, fewer assertions
    if (edit && entry.what === 'test' && entry.change === 'modified') {
      let current = null;
      try {
        current = readFileSync(join(cwd, entry.file), 'utf8');
      } catch {
        /* not on disk: judge the edit alone */
      }
      const r = reviewNotes(edit.added, edit.removed, current);
      byFile.get(entry.file).notes.push(...r.notes);
      const a = asserts.get(entry.file) || { before: 0, after: 0 };
      asserts.set(entry.file, { before: a.before + r.assertionsBefore, after: a.after + r.assertionsAfter });
    }
  };
  // A new test file is only listed when it has tests that can't fail (no assertion, swallowed errors).
  const CANT_FAIL = new Set(['no-assertions', 'error-swallowed', 'conditional-assertion']);
  const newTestFile = (file, content) => {
    if (!TEST_FILE.test(file) || SNAPSHOT_FILE.test(file) || TEST_CONFIG.test(file)) return;
    const notes = reviewNotes(content, '').notes.filter((n) => CANT_FAIL.has(n.type));
    if (notes.length) byFile.set(file, { file, what: 'test', change: 'added', notes });
  };
  const kindOf = (file, added, removed) => {
    if (basename(file) === 'package.json') {
      const lines = `${added}\n${removed}`.split(/\r?\n/);
      return lines.some(isTestScriptLine) ? 'script' : null;
    }
    if (TEST_CONFIG.test(file)) return 'config';
    if (SNAPSHOT_FILE.test(file)) return 'snapshot';
    if (TEST_FILE.test(file)) return 'test';
    return null;
  };
  for (const a of source) {
    if (a.tool === 'Bash' || a.tool === 'PowerShell') {
      for (const f of removedByCommand(cwd, a)) add({ file: f.file, what: 'test', change: f.type === 'test-file-renamed' ? 'renamed' : 'deleted' });
      for (const part of (a.added || '').split('\n').filter(isSnapshotUpdate)) {
        add({ file: `\`${part.trim().slice(0, 100)}\``, what: 'snapshot', change: 'updated' });
      }
      continue;
    }
    if (a.tool === 'Diff') {
      if (a.created) {
        newTestFile(norm(a.file), a.added || ''); // new tests are good, unless they can't fail
        continue;
      }
      const file = norm(a.renamedFrom || a.file);
      const what = kindOf(file, a.added || '', a.removed || '');
      if (!what) continue;
      if (a.deleted) add({ file, what, change: 'deleted' });
      else if (a.renamedFrom && norm(a.renamedFrom) !== norm(a.renamedTo || '')) add({ file, what, change: 'renamed', renamedTo: norm(a.renamedTo || '') });
      else add({ file, what, change: 'modified', ...(a.removed ? {} : { onlyAdded: true }) }, { added: a.added || '', removed: a.removed || '' });
      continue;
    }
    if (!a.file) continue;
    const file = projectPath(cwd, a.file);
    let removed = a.removed || '';
    if (a.tool === 'Write') {
      const old = before(cwd, file);
      if (old == null) {
        newTestFile(file, a.added || ''); // the agent created it
        continue;
      }
      removed = old;
    }
    const what = kindOf(file, a.added || '', removed);
    if (!what) continue;
    // package.json: only the test script counts, and only if that line really changed
    if (what === 'script') {
      const oldLines = new Set(removed.split(/\r?\n/).filter(isTestScriptLine).map((l) => l.trim()));
      const newLines = (a.added || '').split(/\r?\n/).filter(isTestScriptLine).map((l) => l.trim());
      if (newLines.every((l) => oldLines.has(l)) && oldLines.size <= newLines.length) continue;
    }
    add({ file, what, change: 'modified', ...(removed.trim() ? {} : { onlyAdded: true }) }, { added: a.added || '', removed });
  }
  for (const [file, { before: b, after: n }] of asserts) {
    const e = byFile.get(file);
    if (n < b && e.change === 'modified') e.notes.unshift({ type: 'fewer-assertions', before: b, after: n });
  }
  return [...byFile.values()].map((e) => {
    const seen = new Set();
    const notes = e.notes.filter((x) => !seen.has(`${x.type}|${x.text}`) && seen.add(`${x.type}|${x.text}`));
    return Object.fromEntries(Object.entries({ ...e, notes: notes.length ? notes : undefined }).filter(([, v]) => v !== undefined));
  });
}

export function describeTestChange(c) {
  if (c.what === 'snapshot' && c.change === 'updated') return `snapshots rewritten by ${c.file}: check that every changed output is intended`;
  const what = { test: 'test file', config: 'test config', script: 'test script in', snapshot: 'snapshot' }[c.what];
  const how = c.change === 'renamed' ? `renamed to ${c.renamedTo}` : c.change === 'deleted' ? 'deleted' : c.change === 'added' ? 'new' : c.onlyAdded ? 'lines added' : 'changed';
  return `${what} ${c.file}: ${how}${c.notes?.length ? `; ${c.notes.map(describeNote).join('; ')}` : ''}`;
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
    'timeout-raised': 'test timeout raised',
    'tests-narrowed': 'fewer tests selected to run',
    'fewer-tests': 'fewer tests passed than last time',
    'snapshot-updated': 'snapshots rewritten to match the new output',
  }[f.type] || f.type;
  return `${what}: ${where}${f.text ? `  \`${f.text}\`` : ''}`;
}
