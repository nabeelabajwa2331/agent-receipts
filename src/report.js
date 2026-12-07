const ICON = { pass: '✅', fail: '❌', unverified: '⚠️' };

export function summarize(results) {
  const count = (s) => results.filter((r) => r.status === s).length;
  return { pass: count('pass'), fail: count('fail'), unverified: count('unverified') };
}

function repeatLine(r) {
  const c = r.correction;
  const why = c.prefer ? `used \`${c.forbid}\` instead of \`${c.prefer}\`` : `used \`${c.forbid}\` again`;
  return `you were told "${c.text}", but your ${r.tool} call ${why}.`;
}

export function formatReport(results, repeats = []) {
  if (results.length === 0 && repeats.length === 0) return '🧾 Recy: no verifiable claims found.';
  const s = summarize(results);
  const lines = [`🧾 Recy: ${s.pass} verified, ${s.fail} false, ${s.unverified} unverified`];
  for (const r of results) {
    lines.push(`${ICON[r.status]} "${r.claim.quote}"`);
    lines.push('   ' + r.detail.split('\n').join('\n   '));
    // Only worth saying when the claim didn't hold up: "it said so without checking".
    if (r.ranIt === false && r.claim.kind !== 'file' && r.status !== 'pass') {
      lines.push('   (the agent said this without running a check first)');
    }
  }
  for (const r of repeats) lines.push(`🔁 Repeated mistake: ${repeatLine(r)}`);
  return lines.join('\n');
}

// Message sent back to the agent when a claim is false or a mistake was repeated.
export function formatAgentFeedback(results, repeats = []) {
  const failed = results.filter((r) => r.status === 'fail');
  const lines = ['🧾 Recy (agentreceipts) checked your work and found problems:'];
  for (const r of failed) lines.push(`- You said "${r.claim.quote}", but: ${r.detail}`);
  for (const r of repeats) lines.push(`- Repeated mistake: ${repeatLine(r)} Undo that and follow the instruction.`);
  lines.push('Fix these issues, then re-run the relevant commands and show their output before saying the work is done.');
  return lines.join('\n');
}
