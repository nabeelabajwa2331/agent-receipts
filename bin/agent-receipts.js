#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, existsSync, cpSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { extractClaims } from '../src/claims.js';
import { readTranscript } from '../src/transcript.js';
import { verifyClaims, loadConfig, subprojects } from '../src/verify.js';
import { formatReport, formatAgentFeedback, formatJson, formatMarkdown, summarize, problemCount } from '../src/report.js';
import {
  isCorrection,
  addCorrection,
  removeCorrection,
  importCorrections,
  loadMemory,
  memoryContext,
  isMemoryShared,
  findRepeats,
  recordRepeats,
} from '../src/memory.js';
import { customCommands, customEnv, trustedSettings, isTrusted, trust } from '../src/trust.js';
import { readDecisions } from '../src/state.js';
import { findWrongManager } from '../src/pm.js';
import { diffActions, testChanges } from '../src/tamper.js';
import { spawnSync } from 'node:child_process';
import { computeStats, formatStats, formatDecisions } from '../src/stats.js';
import { useColor } from '../src/color.js';

const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const HELP = `Recy (agentreceipts) - verify what your AI agent claims, and stop it repeating mistakes

Usage:
  npx @agentreceipts/recy init [--force]            Install the hooks into ./.claude/settings.json
  npx @agentreceipts/recy uninstall                 Remove the hooks from ./.claude/settings.json
  npx @agentreceipts/recy check "<agent message>"   Verify claims in a message (or pipe it via stdin)
  npx @agentreceipts/recy check --transcript <file> Verify the last turn of a Claude Code transcript
  npx @agentreceipts/recy stats                     Recy's record here: claims verified, caught as false, unverified
  npx @agentreceipts/recy log                       Show Recy's recent decisions in this project
  npx @agentreceipts/recy export --json [--out f]   Recy's record as JSON for dashboards (--redact drops claim text)
  npx @agentreceipts/recy remember "<correction>"   Save a correction, e.g. "use pnpm instead of npm"
  npx @agentreceipts/recy memory                    List saved corrections
  npx @agentreceipts/recy forget <id>               Delete a saved correction
  npx @agentreceipts/recy import-memory <file>      Add team corrections from a file (marked as shared)
  npx @agentreceipts/recy trust [--yes]             Review and approve .receipts.json commands and env
  npx @agentreceipts/recy hook                      Run as a Claude Code hook (reads JSON on stdin)
  npx @agentreceipts/recy mcp                       Run as an MCP server for Cursor, Codex, Claude Desktop (stdio)

In Claude Code, type *recy (or *recy log, *recy memory, *recy help) to ask Recy directly.
`;

// Messages typed in the chat that Recy answers itself, instantly and without the AI:
// the answer comes straight from Recy's own records, so it can't be made up.
const CHAT_COMMAND = /^\s*\*recy\b\s*(\w*)/i;
const CHAT_HELP = `🧾 Ask Recy in the chat:
   *recy          Recy's record: claims verified, caught as false, unverified
   *recy log      the last 10 decisions
   *recy memory   your saved corrections
   *recy help     this list
These are answered by Recy from its own records, not by the AI, and aren't sent to the AI.`;

function chatAnswer(sub, cwd) {
  const memory = loadMemory(cwd);
  switch (sub.toLowerCase()) {
    case '':
    case 'stats':
    case 'status':
      return formatStats(computeStats(readDecisions(cwd, 500), memory.corrections));
    case 'log':
      return `🧾 Recy's last decisions:\n${formatDecisions(readDecisions(cwd, 10))}`;
    case 'memory':
      return memory.corrections.length
        ? `🧾 Saved corrections:\n${memory.corrections.map((c) => `   #${c.id} "${c.text}"${c.forbid ? `  [flags \`${c.forbid}\`]` : ''}${c.repeats ? `  (repeated ${c.repeats}x)` : ''}`).join('\n')}`
        : '🧾 No corrections saved yet.';
    default:
      return CHAT_HELP;
  }
}

function readStdin() {
  try {
    return readFileSync(0, 'utf8').replace(/^﻿/, ''); // Windows shells may prepend a BOM
  } catch {
    return '';
  }
}

function check(text, cwd, commandsRun = null, transcript = {}, hookMode = false, source) {
  const claims = extractClaims(text);
  const { runs = null, lastEditAt = -1, turnStartedAt = null, actions = null, agent } = transcript;
  return verifyClaims(claims, { cwd, commandsRun, runs, lastEditAt, since: turnStartedAt, config: loadConfig(cwd), hookMode, actions, source, agent });
}

// Mistakes the user corrected, plus installing with another package manager than the project's
// (detected from its lockfile). One line per mistake: a typed "use pnpm instead of npm" wins.
function allRepeats(cwd, known) {
  const actions = known || []; // a plain-text transcript knows no actions
  const typed = findRepeats(loadMemory(cwd), actions);
  const auto = findWrongManager(cwd, actions, loadConfig(cwd)).filter(
    (a) => !typed.some((u) => u.correction.forbid?.toLowerCase() === a.correction.forbid)
  );
  return [...typed, ...auto];
}
// Pull a `--name value` option out of args.
function option(args, name) {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const [, value] = args.splice(i, 2);
  return value;
}

// check [message] [--transcript file] [--format text|json|markdown] [--base ref] [--fail-on false|suspicious|both]
// --base: check tampering against the changes since that git ref (a pull request's base). In CI
// all of those changes belong to the PR, so they count as the agent's work.
function cmdCheck(argv) {
  const args = [...argv];
  const cwd = process.cwd();
  const format = option(args, '--format') || 'text';
  const base = option(args, '--base');
  const failOn = option(args, '--fail-on') || 'both';
  const transcriptFile = option(args, '--transcript');
  const jsonOut = option(args, '--json-out'); // also write the JSON result here (one run, two outputs)
  // off | warn | fail: list (or fail on) any change to existing tests or test setup, for a person to review
  const review = option(args, '--review-test-changes') || 'warn';
  if (!['off', 'warn', 'fail'].includes(review)) {
    console.error(`--review-test-changes must be off, warn or fail (got "${review}")`);
    process.exit(2);
  }
  let text;
  let commands = null; // no transcript: we cannot know which commands the agent ran
  let actions = [];
  let transcript = {};
  if (transcriptFile) {
    transcript = readTranscript(transcriptFile);
    ({ finalText: text, commands, actions } = transcript);
  } else {
    text = args.join(' ') || readStdin();
  }
  if (base) {
    const mergeBase = spawnSync('git', ['merge-base', base, 'HEAD'], { cwd, encoding: 'utf8' }).stdout?.trim() || base;
    actions = diffActions(cwd, mergeBase); // base...head: only what the PR changed
    transcript = { ...transcript, actions };
  }
  const results = check(text, cwd, commands, transcript, false, base ? 'ci' : 'check');
  const repeats = allRepeats(cwd, actions);
  // only when we know what changed: a transcript's edits, or the PR's diff
  const knowsChanges = base || (transcriptFile && Array.isArray(actions));
  const changes = review !== 'off' && knowsChanges ? testChanges(cwd, { actions, config: loadConfig(cwd) }) : [];
  const out =
    format === 'json' ? formatJson(results, repeats, { version: PKG.version, testChanges: changes })
    : format === 'markdown' ? formatMarkdown(results, repeats, { testChanges: changes, reviewRequired: review === 'fail' })
    : formatReport(results, repeats, { color: useColor(), testChanges: changes });
  console.log(out);
  if (jsonOut) writeFileSync(jsonOut, formatJson(results, repeats, { version: PKG.version, testChanges: changes }) + '\n');

  const s = summarize(results);
  const suspicious = results.filter((r) => r.status === 'suspicious' && !r.noClaim).length + (base ? results.filter((r) => r.noClaim).length : 0);
  const failing =
    (failOn !== 'suspicious' && s.fail + repeats.length > 0) || (failOn !== 'false' && suspicious > 0) || (review === 'fail' && changes.length > 0);
  process.exit(failing ? 1 : 0);
}

// UserPromptSubmit: save corrections and remind the agent of past ones. Kept tiny: it runs on
// every message, so it never runs checks or touches the network.
function onPrompt(input, cwd) {
  const prompt = input.prompt || '';
  const chat = CHAT_COMMAND.exec(prompt);
  if (chat) {
    // "block" stops the message from reaching the AI and shows Recy's answer to the user instead.
    console.log(JSON.stringify({ decision: 'block', reason: chatAnswer(chat[1], cwd) }));
    return;
  }
  const out = {};
  const saved = isCorrection(prompt) ? addCorrection(cwd, prompt) : null;
  // Always say what was saved, so a wrong rule is noticed (and undone) right away.
  if (saved) {
    out.systemMessage = saved.forbid
      ? `🧾 Recy saved correction #${saved.id} and will flag \`${saved.forbid}\` if the agent adds it again. Wrong? Run: npx @agentreceipts/recy forget ${saved.id}`
      : `🧾 Recy saved correction #${saved.id} as a reminder for the agent (no term to check automatically). Tip: put the exact word in \`backticks\` to have it flagged.`;
  }
  const memory = loadMemory(cwd);
  const context = memory.corrections.length ? memoryContext(memory, { shared: isMemoryShared(cwd, memory) }) : null;
  if (context) out.hookSpecificOutput = { hookEventName: 'UserPromptSubmit', additionalContext: context };
  if (Object.keys(out).length) console.log(JSON.stringify(out));
}

// Stop: verify claims and check for repeated mistakes.
function onStop(input, cwd) {
  if (!input.transcript_path || !existsSync(input.transcript_path)) return;
  const transcript = readTranscript(input.transcript_path);
  const { finalText, commands, actions } = transcript;
  const results = check(finalText, cwd, commands, transcript, true);
  const repeats = allRepeats(cwd, actions);
  // Edits to existing tests are shown to the user for review. The agent isn't sent back for them:
  // the point is that a person, not the agent, decides whether the change was right.
  const changes = Array.isArray(actions) ? testChanges(cwd, { actions, config: loadConfig(cwd) }) : [];
  if (results.length === 0 && repeats.length === 0 && changes.length === 0) return;
  recordRepeats(cwd, repeats);

  const problems = problemCount(results) + repeats.length;
  // stop_hook_active means we already sent the agent back once; don't loop forever.
  if (problems > 0 && !input.stop_hook_active) {
    const reviewNote = changes.length ? { systemMessage: formatReport([], [], { testChanges: changes }).split('\n').slice(1).join('\n') } : {};
    console.log(JSON.stringify({ decision: 'block', reason: formatAgentFeedback(results, repeats), ...reviewNote }));
  } else {
    console.log(JSON.stringify({ systemMessage: formatReport(results, repeats, { testChanges: changes }) }));
  }
}

function cmdHook() {
  let input;
  try {
    input = JSON.parse(readStdin() || '{}');
  } catch {
    process.exit(0); // never break the agent on bad input
  }
  const cwd = input.cwd || process.cwd();
  try {
    if (input.hook_event_name === 'UserPromptSubmit') onPrompt(input, cwd);
    else onStop(input, cwd);
  } catch (err) {
    console.error(`Recy: ${err.message}`); // report, but never block the agent on our own bug
  }
  process.exit(0);
}

/* ------------------------------------------------------------------ init / uninstall */

function recyHome() {
  return process.env.AGENTRECEIPTS_HOME || join(homedir(), '.agentreceipts');
}

// The hook runs on every prompt and every stop, so it must start fast and work offline.
// When run through npx, the package lives in a temporary cache: copy this exact version to
// ~/.agentreceipts/versions/<version>/ and run it from there with node (no npm lookup per message).
// No `|| npx` fallback: `||` isn't valid in Windows PowerShell 5.1. If the copy is ever deleted,
// running `init` again restores it. Pinned to the exact version either way.
//
// The command always points at a launcher (~/.agentreceipts/run.mjs) that runs the version named in
// this project's .receipts/version. Upgrading only rewrites that file, never the hook command, so
// Claude Code (which reads hook commands only at session start) needs no restart to pick it up.
// Returns { command, previous } where previous is the version the project used before, if any.
function installHook(cwd) {
  const script = join(PACKAGE_ROOT, 'bin', 'agent-receipts.js');
  const fromNpx = /[\\/]_npx[\\/]/.test(script) || process.env.RECY_INSTALL_MODE === 'launcher';
  // A git checkout or global install: run it in place (edits to it apply immediately anyway).
  if (!fromNpx) return { command: `node "${script}" hook`, previous: null };

  const home = recyHome();
  const dest = join(home, 'versions', PKG.version);
  for (const part of ['bin', 'src', 'package.json', 'LICENSE']) {
    if (existsSync(join(PACKAGE_ROOT, part))) cpSync(join(PACKAGE_ROOT, part), join(dest, part), { recursive: true });
  }
  cpSync(join(PACKAGE_ROOT, 'bin', 'launcher.mjs'), join(home, 'run.mjs'));
  const versionFile = join(cwd, '.receipts', 'version');
  let previous = null;
  try {
    previous = readFileSync(versionFile, 'utf8').trim();
  } catch {
    /* first install */
  }
  mkdirSync(dirname(versionFile), { recursive: true });
  writeFileSync(versionFile, `${PKG.version}\n`);
  return { command: `node "${join(home, 'run.mjs')}" hook`, previous };
}

const isOurs = (h) => /agent-?receipts|\brecy\b/.test(h.command || '');

function readSettings(settingsPath) {
  if (!existsSync(settingsPath)) return {};
  try {
    return JSON.parse(readFileSync(settingsPath, 'utf8'));
  } catch {
    console.error(`Couldn't parse ${settingsPath}. Fix the JSON and run this again.`);
    process.exit(1);
  }
}

// Keep mistake memory personal by default; a committed memory file can be written by anyone with push access.
function ignoreMemoryFile(cwd) {
  const path = join(cwd, '.gitignore');
  const current = existsSync(path) ? readFileSync(path, 'utf8') : '';
  if (/^\/?\.receipts\/?\s*$/m.test(current)) return false;
  const sep = current && !current.endsWith('\n') ? '\n' : '';
  writeFileSync(path, `${current}${sep}.receipts/\n`);
  return true;
}

// Tests that share one database (or run one worker on purpose) collide with a second run.
const SHARED_DB_HINT =
  /DATABASE_URL|prisma|typeorm|sequelize|knex|drizzle|mongoose|testcontainers|--runInBand|-i\b|maxWorkers[:=\s]+1\b|singleFork|singleThread|fileParallelism:\s*false|poolOptions/i;

function sharedDatabaseHints(cwd) {
  const dirs = ['', ...subprojects(cwd)];
  const hits = [];
  for (const d of dirs) {
    const files = ['package.json', 'vitest.config.ts', 'vitest.config.js', 'vitest.config.mts', 'jest.config.js', 'jest.config.ts', '.env.test'];
    for (const f of files) {
      const p = join(cwd, d, f);
      if (!existsSync(p)) continue;
      let text = readFileSync(p, 'utf8');
      if (f === 'package.json') {
        try {
          text = JSON.stringify((JSON.parse(text).scripts || {}).test || '');
        } catch {
          continue;
        }
      }
      if (SHARED_DB_HINT.test(text)) hits.push(join(d, f).replace(/\\/g, '/'));
    }
  }
  return hits;
}

// The database variable the tests actually read (TEST_DATABASE_URL, DATABASE_URL, DB_URL...),
// so the tip names the right one. Prefers names with TEST in them.
function databaseVarName(cwd) {
  const names = new Set();
  const files = ['.env.test', '.env.test.local', '.env', '.env.example', 'vitest.config.ts', 'vitest.config.js', 'vitest.config.mts',
    'vitest.setup.ts', 'jest.config.js', 'jest.config.ts', 'jest.setup.js', 'test/setup.ts', 'tests/setup.ts', 'src/test/setup.ts', 'prisma/schema.prisma'];
  for (const d of ['', ...subprojects(cwd)]) {
    for (const f of files) {
      try {
        for (const m of readFileSync(join(cwd, d, f), 'utf8').matchAll(/\b([A-Z][A-Z0-9_]*(?:DATABASE|DB)[A-Z0-9_]*_URL|DATABASE_URL)\b/g)) names.add(m[1]);
      } catch {
        /* file not there */
      }
    }
  }
  const list = [...names];
  return list.find((n) => /TEST/.test(n)) || list[0] || 'DATABASE_URL';
}

function cmdInit(args) {
  const cwd = process.cwd();
  const force = args.includes('--force');
  const settingsPath = join(cwd, '.claude', 'settings.json');
  mkdirSync(dirname(settingsPath), { recursive: true });
  const settings = readSettings(settingsPath);
  const { command, previous } = installHook(cwd);
  settings.hooks ??= {};

  const changed = [];
  for (const [event, timeout] of [['Stop', 600], ['UserPromptSubmit', 30]]) {
    settings.hooks[event] ??= [];
    const ours = settings.hooks[event].flatMap((g) => g.hooks || []).filter(isOurs);
    if (ours.length === 0) {
      settings.hooks[event].push({ hooks: [{ type: 'command', command, timeout }] });
      changed.push(`${event} (added)`);
      continue;
    }
    // Upgrade older installs (e.g. an unpinned `npx -y agentreceipts hook`), or rewrite with --force.
    for (const h of ours) {
      if (h.command !== command || force) {
        h.command = command;
        h.timeout = timeout;
        changed.push(`${event} (${force ? 'reinstalled' : 'updated'})`);
      }
    }
  }

  mkdirSync(join(cwd, '.receipts'), { recursive: true });
  if (ignoreMemoryFile(cwd)) console.log('Added .receipts/ to .gitignore so Recy\'s memory, logs and cache stay local.');
  if (changed.length) {
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
    console.log(`Recy ${PKG.version}: ${changed.join(', ')} in ${settingsPath}`);
    console.log('Restart Claude Code in this project once to activate them. Later upgrades need no restart.');
  } else if (previous && previous !== PKG.version) {
    console.log(`Switched this project from Recy ${previous} to ${PKG.version}. No restart needed: the next message uses it.`);
  } else {
    console.log(`Recy ${PKG.version} hooks are already installed in ${settingsPath} (use --force to reinstall).`);
  }
  console.log(`  Stop and UserPromptSubmit run: ${command}`);

  const subs = subprojects(cwd);
  if (!existsSync(join(cwd, 'package.json')) && subs.length) {
    console.log(`  Sub-projects found: ${subs.join(', ')}. Claims like "client tests pass" check only that part.`);
  }
  const db = sharedDatabaseHints(cwd);
  // Already set up? Then say so instead of warning again.
  const config = loadConfig(cwd);
  const dbVars = Object.keys(customEnv(config) || {}).filter((k) => /DATABASE|DB/i.test(k));
  const recySettings = trustedSettings(config);
  if (db.length && dbVars.length) {
    if (recySettings && isTrusted(cwd, recySettings)) {
      console.log(`\n✓ Recy runs your tests on its own database (${dbVars.join(', ')} from .receipts.json, approved).`);
    } else {
      console.log(`\n⚠️  .receipts.json sets ${dbVars.join(', ')} for Recy's runs, but it isn't approved yet.`);
      console.log('   Review and approve it with: npx @agentreceipts/recy trust --yes');
    }
  } else if (db.length) {
    console.log(`\n⚠️  Your tests look like they use a shared database or a single worker (${db.join(', ')}).`);
    console.log('   Recy waits for other test runs to finish before starting its own, but a separate test database is safer.');
    console.log('   Add it to .receipts.json and approve it with `npx @agentreceipts/recy trust --yes`:');
    console.log(`     { "env": { "${databaseVarName(cwd)}": "postgres://user:password@localhost:5432/myapp_test_recy" } }`);
    console.log('   If the URL contains a password, add .receipts.json to .gitignore so it is never committed.');
  }
}

function cmdUninstall() {
  const cwd = process.cwd();
  const settingsPath = join(cwd, '.claude', 'settings.json');
  if (!existsSync(settingsPath)) return console.log('No .claude/settings.json here; nothing to remove.');
  const settings = readSettings(settingsPath);
  let removed = 0;
  for (const event of Object.keys(settings.hooks || {})) {
    settings.hooks[event] = settings.hooks[event]
      .map((g) => {
        const before = (g.hooks || []).length;
        const hooks = (g.hooks || []).filter((h) => !isOurs(h));
        removed += before - hooks.length;
        return { ...g, hooks };
      })
      .filter((g) => g.hooks.length > 0);
    if (settings.hooks[event].length === 0) delete settings.hooks[event];
  }
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
  console.log(removed ? `Removed ${removed} Recy hook(s) from ${settingsPath}. Restart Claude Code to apply.` : 'No Recy hooks found.');
  console.log('Your .receipts/ folder (memory, logs) was left in place; delete it if you no longer need it.');
}

/* ------------------------------------------------------------------ other commands */

function cmdTrust(args) {
  const cwd = process.cwd();
  const config = loadConfig(cwd);
  if (!config.commands && !config.env) return console.log('No custom commands or env in .receipts.json; nothing to approve.');
  const settings = trustedSettings(config);
  if (!settings) {
    console.error('.receipts.json "commands" and "env" must be objects of strings, e.g. {"commands": {"tests": "pnpm test"}, "env": {"DATABASE_URL": "..."}}.');
    process.exit(1);
  }
  if (isTrusted(cwd, settings)) return console.log('These settings are already approved.');
  const commands = customCommands(config) || {};
  const env = customEnv(config) || {};
  console.log('.receipts.json asks Recy to run these on your machine when the agent makes a matching claim:');
  for (const [kind, cmd] of Object.entries(commands)) console.log(`  ${kind}: ${cmd}`);
  for (const [k, v] of Object.entries(env)) console.log(`  env ${k}=${v}`);
  if (!args.includes('--yes')) {
    return console.log('\nIf you trust them, run: npx @agentreceipts/recy trust --yes');
  }
  trust(cwd, settings);
  console.log('\nApproved. If .receipts.json changes, you will be asked to approve again.');
}

function cmdLog(args) {
  const n = Number(args[0]) || 20;
  const entries = readDecisions(process.cwd(), n);
  if (!entries.length) return console.log('No decisions logged yet. Recy logs here once its hook has run in this project.');
  console.log(formatDecisions(entries, { color: useColor() })); // times are shown in your local time
}

function cmdStats() {
  const cwd = process.cwd();
  console.log(formatStats(computeStats(readDecisions(cwd, 500), loadMemory(cwd).corrections), { color: useColor() }));
}

// export [--json] [--out file] [--redact]: Recy's record as versioned JSON (docs/schema.md).
async function cmdExport(argv) {
  const args = [...argv];
  const out = option(args, '--out');
  const redact = args.includes('--redact');
  const unknown = args.filter((a) => a !== '--json' && a !== '--redact');
  if (unknown.length) {
    console.error(`Unknown option: ${unknown[0]}\nUsage: npx @agentreceipts/recy export --json [--out file] [--redact]`);
    process.exit(1);
  }
  const { buildExport } = await import('../src/export.js');
  const json = JSON.stringify(buildExport(process.cwd(), { redact, version: PKG.version }), null, 2) + '\n';
  if (!out) return process.stdout.write(json);
  writeFileSync(out, json);
  const n = JSON.parse(json).decisions.length;
  console.error(`Wrote ${n} decision${n === 1 ? '' : 's'} to ${out}${redact ? ' (claim and command text removed)' : ''}.`);
}

function cmdRemember(args) {
  const text = args.join(' ').trim();
  if (!text) return console.log('Usage: npx @agentreceipts/recy remember "use pnpm instead of npm"');
  const c = addCorrection(process.cwd(), text);
  if (!c) return console.log('Already remembered.');
  const rule = c.forbid ? ` (will flag: \`${c.forbid}\`)` : ' (reminder only; no term to check automatically)';
  console.log(`Remembered #${c.id}: "${c.text}"${rule}`);
}

function cmdMemory() {
  const { corrections } = loadMemory(process.cwd());
  if (corrections.length === 0) return console.log('No corrections saved yet.');
  for (const c of corrections) {
    const rule = c.forbid ? `  [flags \`${c.forbid}\`]` : '';
    const reps = c.repeats ? `  (repeated ${c.repeats}x)` : '';
    console.log(`#${c.id} "${c.text}"${rule}${reps}${c.shared ? '  (shared)' : ''}`);
  }
}

// import-memory <file>: merge team corrections into .receipts/memory.json.
function cmdImportMemory(args) {
  const file = args[0];
  if (!file) return console.log('Usage: npx @agentreceipts/recy import-memory <file.json>');
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch (err) {
    console.error(`Couldn't read ${file}: ${err.code === 'ENOENT' ? 'no such file' : err.message}`);
    process.exit(1);
  }
  let result;
  try {
    result = importCorrections(process.cwd(), data);
  } catch (err) {
    console.error(`Couldn't import ${file}: ${err.message}`);
    process.exit(1);
  }
  const { added, skipped, invalid } = result;
  for (const c of added) console.log(`+ #${c.id} "${c.text}"${c.forbid ? `  [flags \`${c.forbid}\`]` : '  (reminder only)'}`);
  console.log(
    `Imported ${added.length} shared correction${added.length === 1 ? '' : 's'}` +
      `${skipped ? `, ${skipped} already saved` : ''}${invalid ? `, ${invalid} invalid skipped` : ''}.`
  );
  if (added.length) console.log('Review them with `npx @agentreceipts/recy memory`; remove one with `forget <id>`.');
}

function cmdForget(args) {
  console.log(removeCorrection(process.cwd(), args[0]) ? `Forgot #${args[0]}.` : `No correction #${args[0]}.`);
}

const [cmd, ...rest] = process.argv.slice(2);
const commands = {
  check: cmdCheck,
  hook: cmdHook,
  init: cmdInit,
  uninstall: cmdUninstall,
  log: cmdLog,
  stats: cmdStats,
  export: cmdExport,
  // mcp [--cwd <project>]: agent apps don't always start servers inside the project folder
  mcp: async (args) => {
    const { startServer } = await import('../src/mcp.js');
    const cwd = option([...args], '--cwd') || process.env.RECY_PROJECT || process.cwd();
    startServer({ cwd: resolve(cwd), version: PKG.version });
  },
  remember: cmdRemember,
  memory: cmdMemory,
  'import-memory': cmdImportMemory,
  forget: cmdForget,
  trust: cmdTrust,
};
(commands[cmd] || (() => console.log(HELP)))(rest);
