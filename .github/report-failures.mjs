// CI helper: turn failing tests in `node --test` output into GitHub annotations, which anyone can
// read on the run page (job logs need a GitHub login). Handles the spec reporter (Node 20+) and
// TAP (Node 18's default).   node .github/report-failures.mjs test-output.txt
import { readFileSync } from 'node:fs';

const lines = readFileSync(process.argv[2], 'utf8').replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/);
const failures = [];

// spec reporter: after "✖ failing tests:", each "✖ name (12ms)" is followed by its indented error
const start = lines.findIndex((l) => /^✖ failing tests:/.test(l));
if (start !== -1) {
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^\s*✖ (.+?)(?: \([\d.]+m?s\))?$/.exec(lines[i]);
    if (!m) continue;
    const body = [];
    for (let j = i + 1; j < lines.length && !/^\s*✖ /.test(lines[j]) && body.length < 25; j++) body.push(lines[j]);
    failures.push({ name: m[1], body });
  }
}

// TAP: "not ok 3 - name" followed by an indented YAML block (--- ... ...)
if (!failures.length) {
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)not ok \d+ - (.+)$/.exec(lines[i]);
    if (!m) continue;
    const body = [];
    for (let j = i + 1; j < lines.length && body.length < 25; j++) {
      if (/^\s*(?:not )?ok \d+ - /.test(lines[j]) || /^\s*\.\.\.\s*$/.test(lines[j])) break;
      body.push(lines[j]);
    }
    // a failing subtest makes its parent fail too; keep the innermost (most indented) ones
    failures.push({ name: m[2], body, depth: m[1].length });
  }
  const isParent = (f) => /failed subtests?|subtestsFailed/i.test(f.body.join('\n'));
  failures.splice(0, failures.length, ...failures.filter((f) => !isParent(f)));
}

const esc = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escProp = (s) => esc(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
for (const f of failures.slice(0, 10)) {
  console.log(`::error title=${escProp(`Test failed: ${f.name}`.slice(0, 200))}::${esc(f.body.join('\n').trim() || '(no details)')}`);
}
if (!failures.length) console.log('::error title=Tests failed::No failing test found in the output; see the job log.');
console.log(`${failures.length} failing test(s) reported as annotations.`);
