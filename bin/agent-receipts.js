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
  findRepeats,
  recordRepeats,
} from '../src/memory.js';

const HELP = `agent-receipts - verify what your AI agent claims, and stop it repeating mistakes

Usage:
  agent-receipts init                      Install the hooks into ./.claude/settings.json
  agent-receipts check "<agent message>"   Verify claims in a message (or pipe it via stdin)
  agent-receipts check --transcript <file> Verify the last turn of a Claude Code transcript
  agent-receipts remember "<correction>"   Save a correction, e.g. "use pnpm instead of npm"
  agent-receipts memory                    List saved corrections
  agent-receipts forget <id>               Delete a saved correction
  agent-receipts hook                      Run as a Claude Code hook (reads JSON on stdin)
`;

function readStdin() {
  try {
    return readFileSync(0, 'utf8').replace(/^﻿/, ''); // Windows shells may prepend a BOM
  } catch {
    return '';
  }
}

function check(text, cwd, commandsRun = []) {
  const claims = extractClaims(text);
  return verifyClaims(claims, { cwd, commandsRun, config: loadConfig(cwd) });
}

function cmdCheck(args) {
  const cwd = process.cwd();
  let text;
  let commands = [];
  let actions = [];
  const t = args.indexOf('--transcript');
  if (t !== -1) {
    ({ finalText: text, commands, actions } = readTranscript(args[t + 1]));
  } else {
    text = args.join(' ') || readStdin();
  }
  const results = check(text, cwd, commands);
  const repeats = findRepeats(loadMemory(cwd), actions);
  console.log(formatReport(results, repeats));
  process.exit(summarize(results).fail + repeats.length > 0 ? 1 : 0);
}

// UserPromptSubmit: save corrections and remind the agent of past ones.
function onPrompt(input, cwd) {
  const prompt = input.prompt || '';
  if (isCorrection(prompt)) addCorrection(cwd, prompt);
  const context = memoryContext(loadMemory(cwd));
  if (context) {
    console.log(
      JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context } })
    );
  }
}

// Stop: verify claims and check for repeated mistakes.
function onStop(input, cwd) {
  if (!input.transcript_path || !existsSync(input.transcript_path)) return;
  const { finalText, commands, actions } = readTranscript(input.transcript_path);
  const results = check(finalText, cwd, commands);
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
    console.error(`agent-receipts: ${err.message}`); // report, but never block the agent on our own bug
  }
  process.exit(0);
}

function hookCommand() {
  const script = resolve(dirname(fileURLToPath(import.meta.url)), 'agent-receipts.js');
  // When run through `npx`, the script lives in a temporary cache, so point the hook at npx instead.
  return /[\\/]_npx[\\/]/.test(script) ? 'npx -y agentreceipts hook' : `node "${script}" hook`;
}

function cmdInit() {
  const settingsPath = join(process.cwd(), '.claude', 'settings.json');
  mkdirSync(dirname(settingsPath), { recursive: true });
  const settings = existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')) : {};
  const command = hookCommand();
  settings.hooks ??= {};

  const added = [];
  for (const [event, timeout] of [['Stop', 600], ['UserPromptSubmit', 30]]) {
    settings.hooks[event] ??= [];
    const installed = settings.hooks[event].some((g) =>
      (g.hooks || []).some((h) => /agent-?receipts/.test(h.command || ''))
    );
    if (installed) continue;
    settings.hooks[event].push({ hooks: [{ type: 'command', command, timeout }] });
    added.push(event);
  }

  if (added.length === 0) {
    console.log(`agent-receipts hooks are already installed in ${settingsPath}`);
    return;
  }
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
  console.log(`Installed agent-receipts hooks (${added.join(', ')}) in ${settingsPath}`);
  console.log('Restart Claude Code in this project to activate them.');
}

function cmdRemember(args) {
  const text = args.join(' ').trim();
  if (!text) return console.log('Usage: agent-receipts remember "use pnpm instead of npm"');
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
const commands = { check: cmdCheck, hook: cmdHook, init: cmdInit, remember: cmdRemember, memory: cmdMemory, forget: cmdForget };
(commands[cmd] || (() => console.log(HELP)))(rest);
