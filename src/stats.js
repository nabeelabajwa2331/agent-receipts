// Recy's track record in this project, from its own decision log (.receipts/log.jsonl).
// Shown by `recy stats` and by typing `*recy` in the Claude Code chat.

import { palette } from './color.js';

const ICON = { pass: '✅', fail: '❌', unverified: '⚠️', admitted: '📝', suspicious: '🕵️' };
const KIND_NAMES = { tests: 'tests', build: 'build', lint: 'lint', types: 'types', file: 'files' };

export function computeStats(decisions, corrections = []) {
  const count = (list, status) => list.filter((d) => d.status === status).length;
  const byKind = {};
  for (const d of decisions) {
    byKind[d.kind] ??= { pass: 0, fail: 0, unverified: 0, suspicious: 0 };
    if (byKind[d.kind][d.status] !== undefined) byKind[d.kind][d.status]++;
  }
  const today = new Date().toDateString();
  const todays = decisions.filter((d) => new Date(d.at).toDateString() === today);
  return {
    total: decisions.length,
    pass: count(decisions, 'pass'),
    fail: count(decisions, 'fail'),
    unverified: count(decisions, 'unverified'),
    suspicious: count(decisions, 'suspicious'),
    reused: decisions.filter((d) => d.reused || d.cached).length,
    today: { total: todays.length, fail: count(todays, 'fail') },
    byKind,
    repeats: corrections.reduce((n, c) => n + (c.repeats || 0), 0),
    since: decisions.length ? decisions[0].at : null,
    lastCaught: decisions.filter((d) => d.status === 'fail').slice(-3).reverse(),
  };
}

const pct = (n, total) => (total ? `${Math.round((n / total) * 100)}%` : '0%');

export function formatStats(s, { color = false } = {}) {
  const c = palette(color);
  if (s.total === 0 && s.repeats === 0) {
    return c.dim('🧾 Recy has not checked any claims in this project yet. It starts once the agent says something like "tests pass" or "I updated a file".');
  }
  const since = s.since ? new Date(s.since).toLocaleDateString() : 'the start';
  const lines = [
    c.bold(c.lime(`🧾 Recy's record in this project (since ${since})`)),
    `   ${s.total} claims checked: ${c.lime(`${ICON.pass} ${s.pass} verified (${pct(s.pass, s.total)})`)} · ${c.coral(`${ICON.fail} ${s.fail} caught as false (${pct(s.fail, s.total)})`)} · ${c.sun(`${ICON.unverified} ${s.unverified} unverified`)}`,
    c.dim(`   Today: ${s.today.total} checked, ${s.today.fail} caught as false.`),
  ];
  const kinds = Object.entries(s.byKind)
    .map(([k, v]) => `${KIND_NAMES[k] || k} ${v.pass}✅ ${v.fail}❌${v.unverified ? ` ${v.unverified}⚠️` : ''}`)
    .join(' · ');
  if (kinds) lines.push(`   By type: ${kinds}`);
  if (s.suspicious) lines.push(c.sun(`   ${ICON.suspicious} Tampering caught: ${s.suspicious} (tests skipped, removed or weakened to pass)`));
  if (s.repeats) lines.push(c.sun(`   🔁 Repeated mistakes caught: ${s.repeats}`));
  if (s.reused) lines.push(c.sky(`   ⚡ ${s.reused} checks answered without re-running (agent's own run, or unchanged code).`));
  if (s.lastCaught.length) {
    lines.push('   Most recent false claims:');
    for (const d of s.lastCaught) lines.push(`     ${c.coral(`${ICON.fail} ${JSON.stringify(d.claim)}`)}  ${c.dim(`(${new Date(d.at).toLocaleString()})`)}`);
  }
  return lines.join('\n');
}

export function formatDecisions(decisions, { color = false } = {}) {
  const c = palette(color);
  const tint = { pass: c.lime, fail: c.coral, unverified: c.sun };
  if (!decisions.length) return 'No decisions logged yet.';
  return decisions
    .map((e) => {
      const d = new Date(e.at);
      const when = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${d.toTimeString().slice(0, 8)}`;
      const how = e.reused ? ' (reused agent run)' : e.cached ? ' (cached)' : '';
      const src = e.source === 'check' ? ' [manual check]' : '';
      const verdict = (tint[e.status] || ((x) => x))(`${ICON[e.status] || '?'} ${JSON.stringify(e.claim)}`);
      return `${c.dim(when)}  ${verdict}${c.dim(`${e.command ? `  via ${e.command}` : ''}${how}${src}`)}`;
    })
    .join('\n');
}
