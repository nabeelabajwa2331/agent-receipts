const ICON = { pass: '✅', fail: '❌', unverified: '⚠️' };

export function summarize(results) {
  const count = (s) => results.filter((r) => r.status === s).length;
  return { pass: count('pass'), fail: count('fail'), unverified: count('unverified') };
}

export function formatReport(results) {
  if (results.length === 0) return 'agent-receipts: no verifiable claims found.';
  const s = summarize(results);
  const lines = [`agent-receipts: ${s.pass} verified, ${s.fail} false, ${s.unverified} unverified`];
  for (const r of results) {
    lines.push(`${ICON[r.status]} "${r.claim.quote}"`);
    lines.push('   ' + r.detail.split('\n').join('\n   '));
    if (r.ranIt === false && r.claim.kind !== 'file') {
      lines.push('   (the agent never ran a command for this before claiming it)');
    }
  }
  return lines.join('\n');
}

// Message sent back to the agent when a claim turns out to be false.
export function formatAgentFeedback(results) {
  const failed = results.filter((r) => r.status === 'fail');
  return [
    'agent-receipts checked your final message and found claims that are not true:',
    ...failed.map((r) => `- You said "${r.claim.quote}", but: ${r.detail}`),
    'Fix these issues, then re-run the commands and show their output before saying the work is done.',
  ].join('\n');
}
