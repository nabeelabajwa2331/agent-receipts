#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractClaims } from '../src/claims.js';
import { readTranscript } from '../src/transcript.js';
import { verifyClaims, loadConfig } from '../src/verify.js';
import { formatReport, formatAgentFeedback, summarize } from '../src/report.js';

const HELP = `agent-receipts - verify what your AI agent claims before you trust it

Usage:
  agent-receipts check "<agent message>"   Verify claims in a message (or pipe it via stdin)
  agent-receipts check --transcript <file> Verify the last turn of a Claude Code transcript
  agent-receipts hook                      Run as a Claude Code Stop hook (reads JSON on stdin)
  agent-receipts init                      Install the Stop hook into ./.claude/settings.json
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
  const t = args.indexOf('--transcript');
  if (t !== -1) {
    ({ finalText: text, commands } = readTranscript(args[t + 1]));
  } else {
    text = args.join(' ') || readStdin();
  }
  const results = check(text, cwd, commands);
  console.log(formatReport(results));
  process.exit(summarize(results).fail > 0 ? 1 : 0);
}

function cmdHook() {
  let input = {};
  try {
    input = JSON.parse(readStdin() || '{}');
  } catch {
    process.exit(0); // never break the agent on bad input
  }
  if (!input.transcript_path || !existsSync(input.transcript_path)) process.exit(0);

  const cwd = input.cwd || process.cwd();
  const { finalText, commands } = readTranscript(input.transcript_path);
  const results = check(finalText, cwd, commands);
  if (results.length === 0) process.exit(0);

  const { fail } = summarize(results);
  // stop_hook_active means we already sent the agent back once; don't loop forever.
  if (fail > 0 && !input.stop_hook_active) {
    console.log(JSON.stringify({ decision: 'block', reason: formatAgentFeedback(results) }));
  } else {
    console.log(JSON.stringify({ systemMessage: formatReport(results) }));
  }
  process.exit(0);
}

function cmdInit() {
  const settingsPath = join(process.cwd(), '.claude', 'settings.json');
  mkdirSync(dirname(settingsPath), { recursive: true });
  let settings = {};
  if (existsSync(settingsPath)) settings = JSON.parse(readFileSync(settingsPath, 'utf8'));

  const script = resolve(dirname(fileURLToPath(import.meta.url)), 'agent-receipts.js');
  const command = `node "${script}" hook`;
  settings.hooks ??= {};
  settings.hooks.Stop ??= [];
  const already = settings.hooks.Stop.some((g) => (g.hooks || []).some((h) => h.command?.includes('agent-receipts')));
  if (already) {
    console.log(`agent-receipts hook is already installed in ${settingsPath}`);
    return;
  }
  settings.hooks.Stop.push({ hooks: [{ type: 'command', command, timeout: 600 }] });
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
  console.log(`Installed agent-receipts Stop hook in ${settingsPath}`);
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'check') cmdCheck(rest);
else if (cmd === 'hook') cmdHook();
else if (cmd === 'init') cmdInit();
else console.log(HELP);
