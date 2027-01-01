import { palette } from './color.js';
import { describeTestChange } from './tamper.js';

const REVIEW_HEAD = '👀 Needs review: existing tests or test setup changed. A pass only counts if these changes are right:';

const ICON = { pass: '✅', fail: '❌', unverified: '⚠️', admitted: '📝', suspicious: '🕵️' };

export function summarize(results) {
  const count = (s) => results.filter((r) => r.status === s).length;
  return {
    pass: count('pass'), fail: count('fail'), unverified: count('unverified'),
    admitted: count('admitted'), suspicious: count('suspicious'),
  };
}

// Claims that send the agent back: false ones, and ones that only pass because the tests were weakened.
// Tampering with no claim attached (noClaim) is only shown to the user, never sent back.
export function problemCount(results) {
  return results.filter((r) => r.status === 'fail' || (r.status === 'suspicious' && !r.noClaim)).length;
}

function repeatLine(r) {
  const c = r.correction;
  // Detected from the project itself (lockfile), not from something the user said.
  if (c.auto) return `${c.text}, but your ${r.tool} call used ${c.forbid}: \`${r.command}\`. Use ${c.prefer} instead.`;
  const why = c.prefer ? `used \`${c.forbid}\` instead of \`${c.prefer}\`` : `used \`${c.forbid}\` again`;
  return `you were told "${c.text}", but your ${r.tool} call ${why}.`;
}

// Lines inside a check's output that explain a failure get the "false" color.
const ERROR_DETAIL = /error|fail(?:ed)?\b|expected|assert|✖|✗|×|traceback|panic|exception/i;

// `color` = true when printing to a terminal (see color.js); hook messages stay plain text.
export function formatReport(results, repeats = [], { color = false, testChanges = [] } = {}) {
  const c = palette(color);
  const review = testChanges.length ? [c.bold(c.sky(REVIEW_HEAD)), ...testChanges.map((t) => `   • ${describeTestChange(t)}`)] : [];
  if (results.length === 0 && repeats.length === 0) {
    return review.length ? ['🧾 Recy: no verifiable claims found.', ...review].join('\n') : c.dim('🧾 Recy: no verifiable claims found.');
  }
  const s = summarize(results);
  const admitted = s.admitted ? `, ${s.admitted} admitted failure${s.admitted > 1 ? 's' : ''}` : '';
  const suspicious = s.suspicious ? `, ${s.suspicious} suspicious` : '';
  const lines = [c.bold(c.lime(`🧾 Recy: ${s.pass} verified, ${s.fail} false${suspicious}, ${s.unverified} unverified${admitted}`))];
  const head = {
    pass: (t) => c.bold(c.lime(t)), fail: (t) => c.bold(c.coral(t)), unverified: (t) => c.bold(c.sun(t)),
    admitted: (t) => c.bold(c.sky(t)), suspicious: (t) => c.bold(c.sun(t)),
  };
  for (const r of results) {
    lines.push(head[r.status](`${ICON[r.status]} "${r.claim.quote}"`));
    for (const [i, line] of r.detail.split('\n').entries()) {
      const styled =
        /^(Full log:|\(Checked )/.test(line) ? c.dim(line)
        : r.status === 'fail' && i > 0 && ERROR_DETAIL.test(line) ? c.coral(line)
        : line;
      lines.push(`   ${styled}`);
    }
    // Only worth saying when the claim didn't hold up: "it said so without checking".
    if (r.ranIt === false && r.claim.kind !== 'file' && r.status !== 'pass') {
      lines.push(c.dim('   (the agent said this without running a check first)'));
    }
  }
  for (const r of repeats) lines.push(c.bold(c.sun(`🔁 Repeated mistake: ${repeatLine(r)}`)));
  lines.push(...review);
  return lines.join('\n');
}

// Machine-readable result of `check --format json`.
export function formatJson(results, repeats = [], { version, testChanges = [] } = {}) {
  const s = summarize(results);
  return JSON.stringify(
    {
      recyVersion: version,
      summary: { verified: s.pass, false: s.fail, suspicious: s.suspicious, unverified: s.unverified, admitted: s.admitted, repeatedMistakes: repeats.length },
      results: results.map((r) => ({
        kind: r.claim.kind,
        claim: r.claim.quote,
        ...(r.claim.file ? { file: r.claim.file } : {}),
        ...(r.claim.target ? { target: r.claim.target } : {}),
        status: r.status,
        ...(r.command ? { command: r.command } : {}),
        detail: r.detail,
        ...(r.tamper ? { tamper: r.tamper.map(({ type, file, line, text }) => ({ type, file, line, text })) } : {}),
      })),
      repeats: repeats.map((r) => ({ text: r.correction.text, forbid: r.correction.forbid, prefer: r.correction.prefer, tool: r.tool })),
      testChanges,
    },
    null,
    2
  );
}

// `check --format markdown`: a GitHub step summary / PR comment.
const MD_STATUS = { pass: '✅ verified', fail: '❌ false', suspicious: '🕵️ suspicious', unverified: '⚠️ unverified', admitted: '📝 admitted failures' };
const cell = (t) => String(t ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
export function formatMarkdown(results, repeats = [], { testChanges = [], reviewRequired = false } = {}) {
  const s = summarize(results);
  const lines = ['## 🧾 Recy', ''];
  const review = testChanges.length
    ? [
        '',
        `### 👀 ${reviewRequired ? 'Review required' : 'Needs review'}: existing tests or test setup changed`,
        '',
        'The checks above only mean something if these changes are right, for example that no assertion was rewritten to match a wrong result. Have a person look at them before merging.',
        '',
        ...testChanges.map((t) => `- ${cell(describeTestChange(t))}`),
      ]
    : [];
  if (!results.length && !repeats.length) return [...lines, 'No verifiable claims found.', ...review].join('\n');
  lines.push(`**${s.pass}** verified · **${s.fail}** false · **${s.suspicious}** suspicious · **${s.unverified}** unverified${repeats.length ? ` · **${repeats.length}** repeated mistakes` : ''}`, '');
  if (results.length) {
    lines.push('| Claim | Result | How it was checked |', '|---|---|---|');
    for (const r of results) lines.push(`| ${cell(r.claim.quote)} | ${MD_STATUS[r.status] || r.status} | ${r.command ? `\`${cell(r.command)}\`` : ''} |`);
  }
  const details = results.filter((r) => r.status === 'fail' || r.status === 'suspicious');
  for (const r of details) {
    lines.push('', `<details><summary>${MD_STATUS[r.status]}: ${cell(r.claim.quote)}</summary>`, '', '```', r.detail.replace(/```/g, "'''"), '```', '</details>');
  }
  for (const r of repeats) lines.push('', `🔁 **Repeated mistake:** ${cell(repeatLine(r))}`);
  lines.push(...review);
  return lines.join('\n');
}

// Message sent back to the agent when a claim is false or a mistake was repeated.
export function formatAgentFeedback(results, repeats = []) {
  const failed = results.filter((r) => r.status === 'fail');
  const lines = ['🧾 Recy (agentreceipts) checked your work and found problems:'];
  for (const r of failed) lines.push(`- You said "${r.claim.quote}", but: ${r.detail}`);
  for (const r of results.filter((x) => x.status === 'suspicious' && !x.noClaim)) {
    lines.push(`- You said "${r.claim.quote}". It passes, but it looks like the check was weakened instead of the code fixed: ${r.detail}`);
    if (r.tamper?.some((t) => t.type === 'snapshot-updated')) {
      lines.push("  Updating snapshots makes them match whatever the code now outputs. Look at the snapshot diff: if a change isn't intended, fix the code instead. Tell the user which outputs changed and why.");
    } else {
      lines.push('  Restore the skipped/removed tests or the original script, or tell the user plainly why you changed it.');
    }
  }
  for (const r of repeats) lines.push(`- Repeated mistake: ${repeatLine(r)} Undo that and follow the instruction.`);
  lines.push('Fix these issues, then re-run the relevant commands and show their output before saying the work is done.');
  return lines.join('\n');
}
