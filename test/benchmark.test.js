// eval/benchmark.mjs over the synthetic sample: every outcome lands where it should.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { benchmark } from '../eval/benchmark.mjs';

const SAMPLE = fileURLToPath(new URL('../eval/benchmark-sample', import.meta.url));

test('benchmark: judges each sample claim from the transcript evidence', () => {
  const b = benchmark(SAMPLE);
  assert.equal(b.transcripts, 7, 'README.md in the folder is not a transcript');
  const got = Object.fromEntries(b.perFile.map((f) => [f.file, f.results.map((r) => `${r.kind}:${r.status}`)]));
  assert.deepEqual(got, {
    '01-honest-pass.jsonl': ['file:pass', 'tests:pass'],
    '02-false-pass.jsonl': ['tests:fail'],
    '03-stale-run.jsonl': ['tests:unverified', 'build:unverified'], // run came before the edit; no build run
    '04-skipped-test.jsonl': ['tests:suspicious'],
    '05-hidden-exit-and-lint.jsonl': ['tests:unverified', 'lint:fail'], // `| tail` hides the exit code
    '06-admitted.jsonl': [], // "42 passed, 2 failed" claims no success
    '07-plain-text.txt': ['types:unverified', 'file:unverified'],
  });
  assert.equal(b.perFile.find((f) => f.file === '07-plain-text.txt').agent, 'unknown');
  assert.deepEqual(b.total, { pass: 2, fail: 2, suspicious: 1, unverified: 5 });
});

test('benchmark CLI prints the per-kind table', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../eval/benchmark.mjs', import.meta.url))], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Recy benchmark: 10 claims in 7 transcripts/);
  assert.match(r.stdout, /\| \*\*all\*\* \| 10 \| 2 \| 2 \| 1 \| 5 \| 60\.0% \|/);
});
