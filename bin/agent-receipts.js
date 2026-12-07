#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractClaims } from '../src/claims.js';
import { readTranscript } from '../src/transcript.js';
import { verifyClaims, loadConfig } from '../src/verify.js';
import { formatReport, formatAgentFeedback, summarize } from '../src/report.js';
import {
  isCorrection,
  addCorrection,
  removeCorrection,
  loadMemory,
  memoryContext,
  isMemoryShared,
  findRepeats,
  recordRepeats,
} from '../src/memory.js';
import { customCommands, isTrusted, trust } from '../src/trust.js';

const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const HELP = `Recy (agentreceipts) - verify what your AI agent claims, and stop it repeating mistakes

Usage:
  npx @agentreceipts/recy init                      Install the hooks into ./.claude/settings.json
  npx @agentreceipts/recy check "<agent message>"   Verify claims in a message (or pipe it via stdin)
  npx @agentreceipts/recy check --transcript <file> Verify the last turn of a Claude Code transcript
  npx @agentreceipts/recy remember "<correction>"   Save a correction, e.g. "use pnpm instead of npm"
  npx @agentreceipts/recy memory                    List saved corrections
  npx @agentreceipts/recy forget <id>               Delete a saved correction
  npx @agentreceipts/recy trust [--yes]             Review and approve custom commands in .receipts.json
  npx @agentreceipts/recy hook                     Run as a Claude Code hook (reads JSON on stdin)
`;

function readStdin() {
  try {
    return readFileSync(0, 'utf8').replace(/^﻿/, ''); // Windows shells may prepend a BOM
  } catch {
    return '';
  }
}

function check(text, cwd, commandsRun = null, transcript = {}) {
  const claims = extractClaims(text);
  const { runs = null, lastEditAt = -1 } = transcript;
  return verifyClaims(claims, { cwd, commandsRun, runs, lastEditAt, config: loadConfig(cwd) });
}

function cmdCheck(args) {
  const cwd = process.cwd();
  let text;
  let commands = null; // no transcript: we cannot know which commands the agent ran
  let actions = [];
  let transcript = {};
  const t = args.indexOf('--transcript');
  if (t !== -1) {
    transcript = readTranscript(args[t + 1]);
    ({ finalText: text, commands, actions } = transcript);
  } else {
    text = args.join(' ') || readStdin();
  }
  const results = check(text, cwd, commands, transcript);
  const repeats = findRepeats(loadMemory(cwd), actions);
  console.log(formatReport(results, repeats));
  process.exit(summarize(results).fail + repeats.length > 0 ? 1 : 0);
}

// UserPromptSubmit: save corrections and remind the agent of past ones.
function onPrompt(input, cwd) {
  const prompt = input.prompt || '';
  if (isCorrection(prompt)) addCorrection(cwd, prompt);
  const memory = loadMemory(cwd);
  if (memory.corrections.length === 0) return;
  const context = memoryContext(memory, { shared: isMemoryShared(cwd) });
  if (context) {
    console.log(
      JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context } })
    );
  }
}

// Stop: verify claims and check for repeated mistakes.
function onStop(input, cwd) {
  if (!input.transcript_path || !existsSync(input.transcript_path)) return;
  const transcript = readTranscript(input.transcript_path);
  const { finalText, commands, actions } = transcript;
  const results = check(finalText, cwd, commands, transcript);
  const repeats = findRepeats(loadMemory(cwd), actions);
  if (results.length === 0 && repeats.length === 0) return;
  recordRepeats(cwd, repeats);

  const problems = summarize(results).fail + repeats.length;
  // stop_hook_active means we already sent the agent back once; don't loop forever.
  if (problems > 0 && !input.stop_hook_active) {
    console.log(JSON.stringify({ decision: 'block', reason: formatAgentFeedback(results, repeats) }));
  } else {
    console.log(JSON.stringify({ systemMessage: formatReport(results, repeats) }));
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

function hookCommand() {
  const script = resolve(dirname(fileURLToPath(import.meta.url)), 'agent-receipts.js');
  // When run through `npx`, the script lives in a temporary cache, so point the hook at npx instead.
  // Pin the exact version: an unpinned `npx -y` would silently run whatever is newest on npm.
  return /[\\/]_npx[\\/]/.test(script) ? `npx -y @agentreceipts/recy@${PKG.version} hook` : `node "${script}" hook`;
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

function cmdInit() {
  const cwd = process.cwd();
  const settingsPath = join(cwd, '.claude', 'settings.json');
  mkdirSync(dirname(settingsPath), { recursive: true });
  let settings = {};
  if (existsSync(settingsPath)) {
    try {
      settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
    } catch {
      console.error(`Couldn't parse ${settingsPath}. Fix the JSON and run init again.`);
      process.exit(1);
    }
  }
  const command = hookCommand();
  settings.hooks ??= {};

  const changed = [];
  for (const [event, timeout] of [['Stop', 600], ['UserPromptSubmit', 30]]) {
    settings.hooks[event] ??= [];
    const ours = settings.hooks[event]
      .flatMap((g) => g.hooks || [])
      .filter((h) => /agent-?receipts|\brecy\b/.test(h.command || ''));
    if (ours.length === 0) {
      settings.hooks[event].push({ hooks: [{ type: 'command', command, timeout }] });
      changed.push(`${event} (added)`);
      continue;
    }
    // Upgrade older installs (e.g. an unpinned `npx -y agentreceipts hook`).
    for (const h of ours) {
      if (h.command !== command) {
        h.command = command;
        changed.push(`${event} (updated)`);
      }
    }
  }

  if (ignoreMemoryFile(cwd)) console.log('Added .receipts/ to .gitignore so your mistake memory stays personal.');
  if (changed.length === 0) {
    console.log(`Recy hooks are already installed in ${settingsPath}`);
    return;
  }
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
  console.log(`Recy hooks: ${changed.join(', ')} in ${settingsPath}`);
  console.log('Restart Claude Code in this project to activate them.');
}

function cmdTrust(args) {
  const cwd = process.cwd();
  const config = loadConfig(cwd);
  if (!config.commands) return console.log('No custom commands in .receipts.json; nothing to approve.');
  const commands = customCommands(config);
  if (!commands) {
    console.error('.receipts.json "commands" must be an object of non-empty strings, e.g. {"tests": "pnpm test"}.');
    process.exit(1);
  }
  if (isTrusted(cwd, commands)) return console.log('These commands are already approved.');
  console.log('.receipts.json asks to run these commands on your machine when the agent makes a matching claim:');
  for (const [kind, cmd] of Object.entries(commands)) console.log(`  ${kind}: ${cmd}`);
  if (!args.includes('--yes')) {
    return console.log('\nIf you trust them, run: npx @agentreceipts/recy trust --yes');
  }
  trust(cwd, commands);
  console.log('\nApproved. If .receipts.json changes, you will be asked to approve again.');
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
    console.log(`#${c.id} "${c.text}"${rule}${reps}`);
  }
}

function cmdForget(args) {
  console.log(removeCorrection(process.cwd(), args[0]) ? `Forgot #${args[0]}.` : `No correction #${args[0]}.`);
}

const [cmd, ...rest] = process.argv.slice(2);
const commands = {
  check: cmdCheck,
  hook: cmdHook,
  init: cmdInit,
  remember: cmdRemember,
  memory: cmdMemory,
  forget: cmdForget,
  trust: cmdTrust,
};
(commands[cmd] || (() => console.log(HELP)))(rest);
