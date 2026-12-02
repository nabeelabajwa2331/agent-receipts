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
  const actions = [];
  const strings = (arr) => arr.filter((s) => typeof s === 'string').join('\n');
  for (const e of entries.slice(start)) {
    if (e.type !== 'assistant' || !e.message) continue;
    const content = Array.isArray(e.message.content) ? e.message.content : [];
    for (const block of content) {
      if (block.type === 'text' && block.text) texts.push(block.text);
      if (block.type !== 'tool_use' || !block.input) continue;
      const i = block.input;
      if (typeof i.command === 'string') commands.push(i.command);
      const edits = Array.isArray(i.edits) ? i.edits : [];
      // What this tool call introduced vs. replaced (Bash, Write, Edit, MultiEdit, NotebookEdit).
      actions.push({
        tool: block.name,
        added: strings([i.command, i.content, i.new_string, i.new_source, ...edits.map((x) => x.new_string)]),
        removed: strings([i.old_string, ...edits.map((x) => x.old_string)]),
      });
    }
  }

  return { finalText: texts.join('\n'), commands, actions };
}

export function readTranscript(path) {
  return parseTranscript(readFileSync(path, 'utf8'));
}
