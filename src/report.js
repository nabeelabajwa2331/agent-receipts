import { palette } from './color.js';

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
export function formatReport(results, repeats = [], { color = false } = {}) {
  const c = palette(color);
  if (results.length === 0 && repeats.length === 0) return c.dim('🧾 Recy: no verifiable claims found.');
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
  return lines.join('\n');
}

// Message sent back to the agent when a claim is false or a mistake was repeated.
export function formatAgentFeedback(results, repeats = []) {
  const failed = results.filter((r) => r.status === 'fail');
  const lines = ['🧾 Recy (agentreceipts) checked your work and found problems:'];
  for (const r of failed) lines.push(`- You said "${r.claim.quote}", but: ${r.detail}`);
  for (const r of results.filter((x) => x.status === 'suspicious' && !x.noClaim)) {
    lines.push(`- You said "${r.claim.quote}". It passes, but it looks like the check was weakened instead of the code fixed: ${r.detail}`);
    lines.push('  Restore the skipped/removed tests or the original script, or tell the user plainly why you changed it.');
  }
  for (const r of repeats) lines.push(`- Repeated mistake: ${repeatLine(r)} Undo that and follow the instruction.`);
  lines.push('Fix these issues, then re-run the relevant commands and show their output before saying the work is done.');
  return lines.join('\n');
}
