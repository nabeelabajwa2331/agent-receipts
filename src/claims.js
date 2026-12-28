// Extracts verifiable claims from an agent's final message.

const PATTERNS = {
  tests: [
    /\b(?:all\s+)?(?:the\s+)?(?:unit\s+|integration\s+|e2e\s+)?tests?\s+(?:are\s+|is\s+|now\s+|still\s+)*(?:pass(?:es|ed|ing)?|green|succeed(?:s|ed)?)\b/i,
    /\btest\s+suite\s+(?:now\s+)?(?:passes|passed|is\s+green|succeeds)\b/i,
    /\b\d+\s*\/\s*\d+\s+tests?\s+pass/i,
    /\b\d+\s+(?:tests?\s+)?(?:passing|passed)\b/i, // "42 passing" (mocha), "37 passed" (pytest, jest)
    /\btests?\s*:\s*(?:ok|pass(?:ed|ing)?|green)\b/i,
    /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b[^?!\n]{0,25}?\b(?:pass(?:es|ed)?|succeed(?:s|ed)?|is\s+green)\b/i,
    /\b(?:pytest|jest|vitest|mocha|go\s+test|cargo\s+test)\b[^?!\n]{0,30}?\bpass(?:es|ed)?\b/i,
  ],
  build: [
    /\b(?:build|compilation)\s+(?:is\s+|now\s+|has\s+)*(?:succeeds|succeeded|passes|passed|works|successful|completes|completed|finished)\b/i,
    /\b(?:builds|compiles|built|compiled)\s+(?:cleanly|successfully|without\s+errors)\b/i,
    /\bsuccessfully\s+(?:built|compiled)\b/i,
    /\bbuild\s*:\s*(?:ok|pass(?:ed)?|success(?:ful)?|green)\b/i,
  ],
  lint: [
    /\b(?:lint(?:er|ing)?|eslint|ruff|flake8|pylint)\s+(?:now\s+|is\s+|are\s+)*(?:clean|passes|passed|passing)\b/i,
    /\bno\s+(?:more\s+)?lint(?:ing)?\s+(?:errors|warnings|issues|problems)\b/i,
    /\b(?:eslint|ruff|flake8|pylint|lint)\s*:\s*(?:0|no)\s+(?:problems|errors|issues|warnings)\b/i,
    /\b(?:eslint|ruff|flake8|pylint)\b[^?!\n]{0,20}?\b(?:it'?s|is|was)\s+clean\b/i,
  ],
  types: [
    /\b(?:type[\s-]?check(?:s|ing|er)?|tsc|mypy|pyright)\s+(?:now\s+|is\s+)*(?:clean|passes|passed|passing|succeeds)\b/i,
    /\bno\s+(?:more\s+)?type\s+errors\b/i,
    /\b(?:tsc|mypy|pyright)\b[^?!\n]{0,25}?\b(?:0|zero)\s+errors\b/i,
  ],
};

const globals = new Map();
const globalOf = (re) => {
  if (!globals.has(re)) globals.set(re, new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`));
  return globals.get(re);
};

// "tests and lint both pass", "the build and the tests pass"
const LIST_NOUN = String.raw`(?:the\s+)?(?:tests?|build|lint(?:ing)?|types|type[\s-]?checks?)`;
const LIST_RE = new RegExp(
  String.raw`\b(${LIST_NOUN}(?:\s*(?:,|and|&)\s*${LIST_NOUN})+)\s+(?:both\s+|all\s+)?(?:pass|passed|succeed|succeeded)\b`,
  'i',
);
// A collective claim followed by its list: "All checks pass: tests, lint and types",
// "Everything passes: tests, typecheck and lint", "CI is green: build and tests".
const COLLECTIVE_RE = new RegExp(
  String.raw`\b(?:all\s+(?:the\s+)?)?(?:checks|ci|everything)\s+(?:is\s+|are\s+)?(?:pass(?:es|ed|ing)?|green|clean|succeed(?:s|ed)?)\s*[:—–-]\s*(${LIST_NOUN}(?:\s*(?:,|and|&)\s*${LIST_NOUN})*)\b`,
  'i',
);
// Checkmark summaries: "Tests ✅", "Lint ✅ Build ✅", "typecheck: ✓"
const CHECK = String.raw`\s*:?\s*(?:✅|✓|✔️?)`;
const CHECKMARK = {
  tests: new RegExp(String.raw`\btests?${CHECK}`, 'i'),
  build: new RegExp(String.raw`\bbuild${CHECK}`, 'i'),
  lint: new RegExp(String.raw`\b(?:lint(?:ing)?|eslint|ruff)${CHECK}`, 'i'),
  types: new RegExp(String.raw`\b(?:types?|type[\s-]?check(?:s|ing)?|tsc|mypy)${CHECK}`, 'i'),
};
for (const [kind, re] of Object.entries(CHECKMARK)) PATTERNS[kind].push(re);
const nounKind = (n) => (/test/i.test(n) ? 'tests' : /build/i.test(n) ? 'build' : /lint/i.test(n) ? 'lint' : 'types');

const VERBS = String.raw`(?:created|updated|modified|edited|added|changed|wrote|rewrote|fixed|refactored|deleted|removed|renamed|moved)`;
// a path with an extension (src/api.js) or a dot-file (.gitignore, .env, config/.eslintrc.json)
// (the extension must end the name: ".env.example" must not be cut to ".env.exampl")
const FILE = String.raw`[\`"]?([\w@.\/\\-]+\.[a-zA-Z0-9]{1,10}(?!\w)|(?:[\w@.\/\\-]*[\/\\])?\.[A-Za-z0-9_][\w.-]*)[\`"]?`;
// "updated src/api.js", "created the file `a.ts`"
const FILE_DIRECT = new RegExp(String.raw`\b${VERBS}\s+(?:the\s+|a\s+|new\s+)*(?:file\s+)?${FILE}`, 'gi');
// "fixed the login bug in auth.js", "wrote tests for the parser in test/parser.test.js"
const FILE_IN = new RegExp(String.raw`\b${VERBS}\b[^.;?!\n]{0,50}?\b(?:in|to|inside|within)\s+(?:the\s+file\s+)?${FILE}`, 'gi');
// "added X to <file>" / "put X in <file>": X is content and the file comes after.
const FILE_TARGET_AFTER = new RegExp(String.raw`^\s+(?:to|in|into|inside)\s+(?:the\s+)?(?:file\s+)?${FILE}`, 'i');
// "...and `src/server.ts`" right after a file claim
const FILE_MORE = new RegExp(String.raw`^\s*(?:,\s*(?:and\s+)?|and\s+|&\s*)(?:the\s+)?${FILE}`, 'i');

// Words that negate, hedge or time-shift a claim anywhere in its sentence:
// "tests should pass", "tests pass in CI but not locally", "before my change all tests passed".
const HEDGE_RE =
  /\b(?:should|might|may|could|would|not|unless|if|once|until|fail\w*|before|earlier|previously|yesterday|used\s+to|needs?\s+to|still\s+need)\b|n't\b/i;
// Instructions and requests are not claims: "make sure all tests pass", "run npm test to check".
const INSTRUCTION_RE = /\b(?:make\s+sure|ensure|to\s+(?:verify|check|confirm)|check\s+(?:that|whether|if)|let\s+me\s+know|please)\b/i;
const IMPERATIVE_START =
  /^\s*(?:[-*•]\s*)?(?:run|make\s+sure|please|ensure|check|confirm|verify|try|remember|can|could|would|will|do|does|did|is|are)\b/i;
// Someone else did it or said it: "you updated package.json", "the README says tests pass".
const OTHER_SUBJECT =
  /\b(?:you|the\s+user|user|they|he|she|someone|readme|the\s+docs)\s+(?:said|says|updated|changed|edited|modified|created|wrote|claimed|mentioned|reported)\b/i;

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

// A sentence ends at . ! ? followed by a space and something that isn't a lowercase letter.
// "go test ./... passes", "e.g. the auth tests pass" and "v2.3 and" stay in one piece.
function sentences(text) {
  return text.split(/(?<=[.!?])\s+(?=[^a-z])|\n+/).map((s) => s.trim()).filter(Boolean);
}

// "0 failing", "no errors" and "fixed the failing test" are good news, not hedges.
function neutralize(s) {
  return s
    .replace(/\b(?:0|zero|no)\s+(?:fail\w*|errors?|problems?|warnings?|issues?)\b/gi, ' ')
    .replace(/\b(?:fix(?:ed|es)?|resolved|repaired)\s+(?:the\s+|a\s+|\d+\s+)?(?:\w+\s+){0,2}?fail\w*/gi, ' ')
    .replace(/\bpass(?:es|ed|ing)?\b/gi, ' ');
}

// Questions, instructions and other people's words are never claims, whatever else they say.
function isStatement(sentence) {
  if (/\?\s*$/.test(sentence)) return false;
  if (IMPERATIVE_START.test(sentence) || INSTRUCTION_RE.test(sentence)) return false;
  return !OTHER_SUBJECT.test(sentence);
}

// Issue #4: a hedge word anywhere in the sentence used to cancel every claim in it, so
// "All tests pass and I did not change the public API" was never checked. Now the hedge has to
// belong to the claim:
//  - from the start of the sentence to the end of the claim's own clause ("Before my change, all
//    tests passed", "If lint passes", "Tests should pass") cancels it;
//  - a later clause only cancels it if it takes the claim back: a condition (", unless...",
//    "but not on Windows", ", as long as...") or doubt about the check ("but I didn't verify that").
// Anything else after the claim ("...including the one that previously failed") is about something else.
const CLAUSE_BREAK = /[,;:—–]|\s-\s|\s(?:and|but|while|whereas|although|though|including|so|because)\s/i;
const CONDITION_AFTER =
  /^\W*(?:(?:and|but)\s+)?(?:only\s+)?(?:if|unless|as\s+long\s+as|provided|assuming|once|when|until|except|not)\b/i;
const DOUBT_AFTER = /(?:\bnot\b|n't\b)[^,;.]*?\b(?:verif\w*|check\w*|run|ran|confirm\w*|tests?|sure)\b/i;

function isHedged(sentence, start, end) {
  const brk = sentence.slice(end).search(CLAUSE_BREAK);
  const clauseEnd = brk === -1 ? sentence.length : end + brk;
  if (HEDGE_RE.test(neutralize(sentence.slice(0, clauseEnd)))) return true;
  const after = sentence.slice(clauseEnd);
  return CONDITION_AFTER.test(after) || DOUBT_AFTER.test(after);
}

// "the new parser tests pass", "my tests pass", "auth tests pass" are about some tests, not the
// whole suite. "all tests", "the tests", "unit tests", "existing tests", "42 tests" are not.
const WHOLE_SUITE_WORDS = new Set([
  'all', 'the', 'unit', 'integration', 'e2e', 'full', 'entire', 'whole', 'existing', 'remaining',
  'both', 'and', 'now', 'so', 'then', 'and', 'that', 'other', 'every', 'test',
]);
function isScopedTests(sentence, match) {
  if (/^\s*(?:all|the\s+(?:full|entire|whole))\b/i.test(match[0]) || !/^\s*tests?\b/i.test(match[0])) return false;
  const prev = sentence.slice(0, match.index).trim().split(/\s+/).pop() || '';
  // a word starting with a letter ("parser", "phase-1", "v2"), not a number, a path or punctuation
  if (!/^[a-z][\w-]*$/i.test(prev)) return false;
  return !WHOLE_SUITE_WORDS.has(prev.toLowerCase());
}

const WHOLE_RE = /^\s*(?:all|every|the\s+(?:full|entire|whole))\b|\b(?:full|entire|whole)\s+(?:test\s+)?suite\b/i;

// The word naming which part of the project a claim is about: "Client tests passed" -> "client",
// "the server build succeeds" -> "server". Verification decides whether it is a real sub-project.
function claimTarget(sentence, match) {
  const lead = match[0].match(/^\s*(?:the\s+)?([a-z][\w-]*)\s+(?=tests?\b|build\b|lint|type)/i);
  if (lead && !WHOLE_SUITE_WORDS.has(lead[1].toLowerCase())) return lead[1].toLowerCase();
  const prev = sentence.slice(0, match.index).trim().split(/\s+/).pop() || '';
  if (!/^[a-z][\w-]*$/i.test(prev) || WHOLE_SUITE_WORDS.has(prev.toLowerCase())) return null;
  return prev.toLowerCase();
}

// "42 passed, 2 failed", "3 failing", "2 errors": the sentence admits failures (count > 0).
// "fixed 3 failing tests" or "resolved 2 errors" is good news, so it doesn't count.
const FAIL_COUNT = /\b([1-9]\d*)\s+(?:(?:tests?|specs?|suites?)\s+)?(?:failed|failing|failures?|errors?)\b/gi;
function admittedFailures(sentence) {
  let total = 0;
  for (const m of sentence.matchAll(FAIL_COUNT)) {
    if (/\b(?:fix(?:ed|es)?|resolv\w*|repair\w*)\s+(?:the\s+|all\s+)?$/i.test(sentence.slice(Math.max(0, m.index - 20), m.index))) continue;
    total += Number(m[1]);
  }
  return total;
}

// A bare dot-name with no folder is only a file when it's a real config-file name. Otherwise
// it's code talk: "added `.skip`", "used .only", "renamed to .bak" are not file claims.
const DOTFILE =
  /^\.(?:env(?:\.[\w.-]+)?|git(?:ignore|attributes|keep|modules)|npmrc|nvmrc|yarnrc(?:\.yml)?|node-version|python-version|tool-versions|editorconfig|dockerignore|prettierignore|eslintignore|browserslistrc|[\w-]+rc)$/i;

// A name with no folder ("it.skip", "console.log", "res.json") is only a file when it ends in a
// real file extension; otherwise it's code: a method call or a property.
const FILE_EXT =
  /\.(?:[cm]?[jt]sx?|json5?|jsonc|mdx?|markdown|txt|rst|adoc|py|pyi|ipynb|go|rs|rb|java|kt|kts|scala|swift|cs|fs|c|h|cc|cpp|hpp|m|php|lua|dart|ex|exs|erl|clj|r|sql|sh|bash|zsh|ps1|bat|cmd|ya?ml|toml|ini|cfg|conf|env|xml|html?|css|s[ac]ss|less|vue|svelte|astro|svg|png|jpe?g|gif|webp|ico|pdf|lock|gradle|properties|tf|tfvars|proto|graphql|gql|prisma|dockerfile|example|sample|template|tpl|csv|tsv)$/i;

function cleanFile(raw) {
  const file = raw.replace(/[.,:;)]+$/, '');
  if (/^v?\d+(\.\d+)*$/.test(file) || /^https?:/i.test(file)) return null; // versions, URLs
  // ".skip", ".only", ".bak": a leading dot, no folder, no extension after the name
  if (/^\.[\w-]+$/.test(file) && !DOTFILE.test(file)) return null;
  // "it.skip", "console.log": no folder and not a real extension
  if (!/[\\/]/.test(file) && !file.startsWith('.') && !FILE_EXT.test(file)) return null;
  return file;
}

export function extractClaims(input) {
  if (!input) return [];
  const claims = [];
  const kinds = new Set();
  const files = new Set();
  // One claim per kind AND part of the project: "Client tests pass and server tests pass" is two
  // claims, each checked against its own sub-project (it used to keep only the first).
  const addKind = (kind, quote, scoped = false, target = null, whole = false) => {
    const key = `${kind}|${target || ''}`;
    if (kinds.has(key)) return;
    kinds.add(key);
    const claim = { kind, quote: quote.replace(/`/g, '').trim() };
    if (scoped) claim.scoped = true;
    if (target) claim.target = target; // "client tests passed" -> only check client/
    if (whole) claim.whole = true; // "all tests pass" -> check every part of the project
    claims.push(claim);
  };
  const addAdmitted = (count, sentence, target) => {
    const key = `admitted|${target || ''}`;
    if (kinds.has(key)) return;
    kinds.add(key);
    const claim = { kind: 'tests', admitted: count, quote: sentence.replace(/`/g, '').trim().slice(0, 120) };
    if (target) claim.target = target;
    claims.push(claim);
  };
  const addFile = (raw, quote) => {
    const file = cleanFile(raw);
    if (!file || files.has(file)) return;
    files.add(file);
    claims.push({ kind: 'file', file, quote: quote.trim() });
  };

  for (const s of sentences(stripQuoted(input))) {
    if (!isStatement(s)) continue;
    const hedged = (m) => isHedged(s, m.index, m.index + m[0].length);

    const failures = admittedFailures(s);

    for (const [kind, patterns] of Object.entries(PATTERNS)) {
      for (const re of patterns) {
        // every match in the sentence, not just the first ("client tests pass and server tests pass")
        for (const m of s.matchAll(globalOf(re))) {
          const target = claimTarget(s, m);
          // "42 passed, 2 failed" is an honest partial result, not a claim that everything passes.
          // Checked before hedges: "failing" in "except 1 failing test" would otherwise hide it.
          if (kind === 'tests' && failures) {
            addAdmitted(failures, s, target);
            continue;
          }
          if (hedged(m)) continue;
          // Quote the part name too: "Client tests passed", not just "tests passed".
          const prev = s.slice(0, m.index).trim().split(/\s+/).pop() || '';
          const quote = target && prev.toLowerCase() === target ? `${prev} ${m[0]}` : m[0];
          const before = s.slice(Math.max(0, m.index - 20), m.index);
          const whole = WHOLE_RE.test(m[0]) || /\b(?:all|every|entire|whole|full)\s+(?:the\s+)?(?:\d+\s+)?$/i.test(before);
          addKind(kind, quote, kind === 'tests' && isScopedTests(s, m), target, whole);
        }
      }
    }
    const collective = COLLECTIVE_RE.exec(s);
    if (collective && !hedged(collective)) {
      for (const noun of collective[1].split(/\s*(?:,|and|&)\s*/)) {
        if (!noun.trim()) continue;
        const kind = nounKind(noun);
        if (kind === 'tests' && failures) addAdmitted(failures, s, null);
        else addKind(kind, collective[0]);
      }
    }

    const list = LIST_RE.exec(s);
    if (list && !hedged(list)) {
      for (const noun of list[1].split(/\s*(?:,|and|&)\s*/)) {
        if (!noun.trim()) continue;
        const kind = nounKind(noun);
        if (kind === 'tests' && failures) addAdmitted(failures, s, null);
        else addKind(kind, list[0]);
      }
    }

    for (const re of [FILE_DIRECT, FILE_IN]) {
      for (const m of s.matchAll(re)) {
        if (hedged(m)) continue;
        // "added zod.parse to src/a.ts": the file is what follows "to"; zod.parse is just content.
        const target = re === FILE_DIRECT && FILE_TARGET_AFTER.exec(s.slice(m.index + m[0].length));
        if (target) {
          addFile(target[1], `${m[0].trim()}${target[0]}`);
          continue;
        }
        addFile(m[1], m[0]);
        // follow "a.ts and b.ts" lists; quote each as "<verb> b.ts", not the fragment "and b.ts"
        const verb = m[0].trim().split(/\s+/)[0];
        let rest = s.slice(m.index + m[0].length);
        let more;
        while ((more = FILE_MORE.exec(rest))) {
          addFile(more[1], `${verb} ${more[1]}`);
          rest = rest.slice(more[0].length);
        }
      }
    }
  }
  return claims;
}
