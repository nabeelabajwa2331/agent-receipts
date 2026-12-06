// Extracts verifiable claims from an agent's final message.

const PATTERNS = {
  tests: [
    /\b(?:all\s+)?(?:the\s+)?(?:unit\s+|integration\s+)?tests?\s+(?:are\s+|now\s+|still\s+)*(?:pass(?:es|ed|ing)?|green|succeed(?:s|ed)?)\b/i,
    /\btest\s+suite\s+(?:now\s+)?(?:passes|passed|is\s+green|succeeds)\b/i,
    /\b\d+\s*\/\s*\d+\s+tests?\s+pass/i,
    /\b\d+\s+(?:tests?\s+)?passing\b/i,
  ],
  build: [
    /\b(?:the\s+)?(?:build|compilation)\s+(?:now\s+)?(?:succeeds|succeeded|passes|passed|works|is\s+successful|completes?)\b/i,
    /\b(?:builds|compiles)\s+(?:cleanly|successfully|without\s+errors)\b/i,
  ],
  lint: [
    /\b(?:lint(?:er|ing)?|eslint|ruff|flake8)\s+(?:now\s+|is\s+)*(?:clean|passes|passed|passing)\b/i,
    /\bno\s+(?:more\s+)?lint(?:ing)?\s+(?:errors|warnings|issues)\b/i,
  ],
  types: [
    /\b(?:type[\s-]?check(?:s|ing|er)?|tsc|mypy)\s+(?:now\s+|is\s+)*(?:clean|passes|passed|passing|succeeds)\b/i,
    /\bno\s+(?:more\s+)?type\s+errors\b/i,
  ],
};

const FILE_RE =
  /\b(?:created|updated|modified|edited|added|changed|wrote|fixed|refactored)\s+(?:the\s+|a\s+|new\s+)*(?:file\s+)?[`"]?([\w@.\/\\-]+\.[a-zA-Z0-9]{1,6})[`"]?/gi;

// Phrases that negate or hedge a claim, e.g. "tests should pass" or "I couldn't get tests to pass".
const HEDGE_RE = /\b(?:should|might|may|could|would|not|unless|if|once|until|fail\w*)\b|n't\b/i;

function sentenceAround(text, index) {
  const start = Math.max(text.lastIndexOf('.', index), text.lastIndexOf('\n', index)) + 1;
  return text.slice(start, index);
}

// Text the agent is quoting or showing isn't a claim about its own work: e.g. listing test cases
// like "I updated src/auth.js" or pasting command output. Drop fenced code, block quotes and
// quoted phrases. A quoted bare filename (`updated "config.json"`) has no space, so it is kept.
function stripQuoted(text) {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^[ \t]*>.*$/gm, ' ')
    .replace(/"[^"\n]*\s[^"\n]*"/g, ' ')
    .replace(/“[^”\n]*\s[^”\n]*”/g, ' ');
}

export function extractClaims(input) {
  if (!input) return [];
  const text = stripQuoted(input);
  const claims = [];

  for (const [kind, patterns] of Object.entries(PATTERNS)) {
    for (const re of patterns) {
      const m = re.exec(text);
      if (!m) continue;
      // Skip hedged claims ("tests should pass after you install X").
      const prefix = sentenceAround(text, m.index) + m[0];
      if (HEDGE_RE.test(prefix.replace(/\bpass(?:es|ed|ing)?\b/gi, ''))) continue;
      claims.push({ kind, quote: m[0].trim() });
      break;
    }
  }

  const seen = new Set();
  for (const m of text.matchAll(FILE_RE)) {
    const file = m[1].replace(/[.,:;)]+$/, '');
    if (/^\d+(\.\d+)*$/.test(file) || /^https?:/i.test(file)) continue; // version numbers, URLs
    if (seen.has(file)) continue;
    seen.add(file);
    claims.push({ kind: 'file', file, quote: m[0].trim() });
  }

  return claims;
}
