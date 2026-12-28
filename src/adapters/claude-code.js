// Claude Code transcripts (JSONL, one event per line): what the agent said in its last turn,
// which commands it ran and how they ended, and what it edited.

const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
// Shell commands that may change files. Erring on the side of "changed" only means Recy
// re-runs a check instead of reusing the agent's earlier result.
const MUTATING_COMMAND =
  /(?:^|[;&|(]\s*)(?:rm|mv|cp|touch|mkdir|tee|patch|sed\s+-i|git\s+(?:checkout|apply|reset|restore|stash|merge|rebase|pull|cherry-pick|switch)|(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|remove|uninstall|update|upgrade)|pip\s+install)\b|[^2&]>(?!&)/i;

function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (c && typeof c.text === 'string' ? c.text : '')).join('\n');
  return '';
}

function isRealUserPrompt(entry) {
  if (entry.type !== 'user' || !entry.message) return false;
  const c = entry.message.content;
  if (typeof c === 'string') return true;
  // Tool results come back as "user" messages; those are not new prompts.
  return Array.isArray(c) && !c.some((b) => b && b.type === 'tool_result');
}

function entriesOf(jsonl) {
  const entries = [];
  for (const line of jsonl.replace(/^﻿/, '').split('\n')) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      // ignore partial or corrupt lines
    }
  }
  return entries;
}

export const claudeCode = {
  name: 'claude-code',

  // Claude Code lines look like {"type":"user"|"assistant","message":{"content":...}}
  detect(text) {
    return entriesOf(text.slice(0, 200_000)).some((e) => (e.type === 'user' || e.type === 'assistant') && e.message && 'content' in e.message);
  },

  parse(jsonl) {
    const entries = entriesOf(jsonl);
    let start = 0;
    let turnStartedAt = null; // when the user's last prompt was sent (ms), if the transcript records it
    entries.forEach((e, i) => {
      if (isRealUserPrompt(e)) {
        start = i + 1;
        const t = Date.parse(e.timestamp);
        turnStartedAt = Number.isNaN(t) ? null : t;
      }
    });

    const texts = [];
    const commands = [];
    const actions = [];
    const runs = []; // shell commands with their real outcome, from Claude Code's tool results
    const pending = new Map();
    let step = 0;
    let lastEditAt = -1; // step of the last tool call that could have changed files
    const strings = (arr) => arr.filter((s) => typeof s === 'string').join('\n');
    for (const e of entries.slice(start)) {
      if (!e.message) continue;
      const content = Array.isArray(e.message.content) ? e.message.content : [];
      if (e.type === 'user') {
        for (const b of content) {
          if (!b || b.type !== 'tool_result' || !pending.has(b.tool_use_id)) continue;
          const run = pending.get(b.tool_use_id);
          run.ok = !b.is_error && !/\bExit code [1-9]\d*/i.test(resultText(b.content));
          run.done = true;
        }
        continue;
      }
      if (e.type !== 'assistant') continue;
      for (const block of content) {
        step++;
        if (block.type === 'text' && block.text) texts.push(block.text);
        if (block.type !== 'tool_use' || !block.input) continue;
        const i = block.input;
        if (EDIT_TOOLS.has(block.name)) lastEditAt = step;
        if (typeof i.command === 'string') {
          commands.push(i.command);
          const run = { command: i.command, at: step, ok: false, done: false };
          if (block.id) pending.set(block.id, run);
          runs.push(run);
          if (MUTATING_COMMAND.test(i.command)) lastEditAt = step;
        }
        const edits = Array.isArray(i.edits) ? i.edits : [];
        // What this tool call introduced vs. replaced (Bash, Write, Edit, MultiEdit, NotebookEdit).
        actions.push({
          tool: block.name,
          // which file was written, so prose (README, CHANGELOG...) can be told apart from code
          file: [i.file_path, i.notebook_path].find((p) => typeof p === 'string') || null,
          added: strings([i.command, i.content, i.new_string, i.new_source, ...edits.map((x) => x.new_string)]),
          removed: strings([i.old_string, ...edits.map((x) => x.old_string)]),
        });
      }
    }

    return { finalText: texts.join('\n'), commands, actions, runs: runs.filter((r) => r.done), lastEditAt, turnStartedAt };
  },
};
