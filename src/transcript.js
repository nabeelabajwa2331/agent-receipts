// Reads a Claude Code transcript (JSONL) and returns what the agent said
// and which shell commands it actually ran during the last turn.

import { readFileSync } from 'node:fs';

function isRealUserPrompt(entry) {
  if (entry.type !== 'user' || !entry.message) return false;
  const c = entry.message.content;
  if (typeof c === 'string') return true;
  // Tool results come back as "user" messages; those are not new prompts.
  return Array.isArray(c) && !c.some((b) => b && b.type === 'tool_result');
}

export function parseTranscript(jsonl) {
  const entries = [];
  for (const line of jsonl.replace(/^﻿/, '').split('\n')) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      // ignore partial or corrupt lines
    }
  }

  let start = 0;
  entries.forEach((e, i) => {
    if (isRealUserPrompt(e)) start = i + 1;
  });

  const texts = [];
  const commands = [];
  for (const e of entries.slice(start)) {
    if (e.type !== 'assistant' || !e.message) continue;
    const content = Array.isArray(e.message.content) ? e.message.content : [];
    for (const block of content) {
      if (block.type === 'text' && block.text) texts.push(block.text);
      if (block.type === 'tool_use' && block.input && typeof block.input.command === 'string') {
        commands.push(block.input.command);
      }
    }
  }

  return { finalText: texts.join('\n'), commands };
}

export function readTranscript(path) {
  return parseTranscript(readFileSync(path, 'utf8'));
}
