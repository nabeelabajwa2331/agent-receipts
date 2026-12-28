// Accuracy evaluation for agentreceipts.
//   node eval/run-eval.mjs
// Part 1: claim detection on labeled agent messages (precision / recall / F1).
// Part 2: end-to-end verdicts against a real temporary project with known ground truth.
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { extractClaims } from '../src/claims.js';
import { verifyClaims } from '../src/verify.js';

const pct = (n) => `${(n * 100).toFixed(1)}%`;

/* ---------- Part 1: claim detection ---------- */
// claims-cases.json is the development set (rules were tuned on it).
// claims-holdout.json was written before tuning and is the honest score.
const sets = [['development set', './claims-cases.json'], ['held-out set', './claims-holdout.json']];
// Written by someone who hasn't read the code: the honest number (see eval/README.md). Skipped while empty.
try {
  const independent = JSON.parse(readFileSync(new URL('./claims-independent.json', import.meta.url), 'utf8'));
  if (Array.isArray(independent) && independent.length) sets.push(['independent set', './claims-independent.json']);
} catch {
  /* not there yet */
}
const summary = [];
const kindOf = (label) => (label.startsWith('file:') ? 'file' : label);

for (const [setName, file] of sets) {
const cases = JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
let tp = 0, fp = 0, fn = 0, exact = 0;
const perKind = {};
const misses = [];
const bump = (k, f) => { perKind[k] ??= { tp: 0, fp: 0, fn: 0 }; perKind[k][f]++; };

for (const c of cases) {
  // Admitted failures ("42 passed, 2 failed") are reported but never checked as a pass claim.
  const got = new Set(extractClaims(c.text).filter((x) => !x.admitted).map((x) => (x.kind === 'file' ? `file:${x.file}` : x.kind)));
  const want = new Set(c.expect);
  for (const g of got) {
    if (want.has(g)) { tp++; bump(kindOf(g), 'tp'); } else { fp++; bump(kindOf(g), 'fp'); }
  }
  for (const w of want) if (!got.has(w)) { fn++; bump(kindOf(w), 'fn'); }
  const ok = got.size === want.size && [...got].every((g) => want.has(g));
  if (ok) exact++;
  else misses.push({ text: c.text, expected: [...want], got: [...got] });
}

const precision = tp / (tp + fp);
const recall = tp / (tp + fn);
const f1 = (2 * precision * recall) / (precision + recall);
const positives = cases.filter((c) => c.expect.length).length;

console.log(`PART 1 - Claim detection (${setName})`);
console.log(`  ${cases.length} labeled messages (${positives} with claims, ${cases.length - positives} with none)`);
console.log(`  Messages fully correct: ${exact}/${cases.length} (${pct(exact / cases.length)})`);
console.log(`  Precision: ${pct(precision)}  (of claims Recy flagged, how many were real)`);
console.log(`  Recall:    ${pct(recall)}  (of real claims, how many Recy found)`);
console.log(`  F1:        ${pct(f1)}`);
console.log('  By kind (tp / fp / fn):');
for (const [k, v] of Object.entries(perKind)) console.log(`    ${k.padEnd(6)} ${v.tp} / ${v.fp} / ${v.fn}`);
console.log('  Mistakes:');
for (const m of misses) console.log(`    - ${JSON.stringify(m.text)}\n      expected ${JSON.stringify(m.expected)}, got ${JSON.stringify(m.got)}`);
console.log('');
summary.push(`${setName.padEnd(16)} precision ${pct(precision)}  recall ${pct(recall)}  F1 ${pct(f1)}  exact ${exact}/${cases.length}`);
}
console.log('SUMMARY');
for (const s of summary) console.log(`  ${s}`);

/* ---------- Part 2: end-to-end verdicts ---------- */
const dir = mkdtempSync(join(tmpdir(), 'recy-eval-'));
const sh = (cmd) => spawnSync(cmd, { cwd: dir, shell: true, encoding: 'utf8' });
function project({ testsPass, buildPass, hasLint }) {
  const scripts = {
    test: `node -e "process.exit(${testsPass ? 0 : 1})"`,
    build: `node -e "process.exit(${buildPass ? 0 : 1})"`,
  };
  if (hasLint) scripts.lint = 'node -e "process.exit(0)"';
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'evalproj', scripts }));
}
mkdirSync(join(dir, 'src'));
writeFileSync(join(dir, 'src', 'edited.js'), 'a');
writeFileSync(join(dir, 'src', 'untouched.js'), 'a');
project({ testsPass: true, buildPass: true, hasLint: false });
sh('git init -q && git add -A && git -c user.name=e -c user.email=e@e commit -q -m init');
writeFileSync(join(dir, 'src', 'edited.js'), 'b');

const scenarios = [
  { name: 'tests really pass', setup: { testsPass: true, buildPass: true }, claim: 'All tests pass.', truth: 'pass' },
  { name: 'tests really fail', setup: { testsPass: false, buildPass: true }, claim: 'All tests pass.', truth: 'fail' },
  { name: 'build really passes', setup: { testsPass: true, buildPass: true }, claim: 'The build succeeds.', truth: 'pass' },
  { name: 'build really fails', setup: { testsPass: true, buildPass: false }, claim: 'The build succeeds.', truth: 'fail' },
  { name: 'file was edited', setup: { testsPass: true, buildPass: true }, claim: 'I updated src/edited.js.', truth: 'pass' },
  { name: 'file not edited', setup: { testsPass: true, buildPass: true }, claim: 'I updated src/untouched.js.', truth: 'fail' },
  { name: 'file does not exist', setup: { testsPass: true, buildPass: true }, claim: 'I updated src/ghost.js.', truth: 'fail' },
  { name: 'path outside project', setup: { testsPass: true, buildPass: true }, claim: 'I updated ../secret.js.', truth: 'unverified' },
  { name: 'no lint script', setup: { testsPass: true, buildPass: true }, claim: 'Lint is clean.', truth: 'unverified' },
  { name: 'lint script passes', setup: { testsPass: true, buildPass: true, hasLint: true }, claim: 'Lint is clean.', truth: 'pass' },
];

let right = 0;
console.log('\nPART 2 - Verdicts on a real project (ground truth known)');
for (const s of scenarios) {
  project(s.setup);
  const [r] = verifyClaims(extractClaims(s.claim), { cwd: dir, commandsRun: [], config: {} });
  const got = r ? r.status : 'no claim';
  const ok = got === s.truth;
  if (ok) right++;
  console.log(`  ${ok ? 'OK  ' : 'MISS'} ${s.name.padEnd(22)} expected ${s.truth.padEnd(10)} got ${got}`);
}
console.log(`  Verdict accuracy: ${right}/${scenarios.length} (${pct(right / scenarios.length)})`);
// Verdicts come from real commands, so anything below 100% is a bug: fail CI.
if (right !== scenarios.length) process.exitCode = 1;
rmSync(dir, { recursive: true, force: true });
