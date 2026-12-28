// Reads an agent's transcript and returns, in one shape for every agent:
//   { agent, finalText, commands, actions, runs, lastEditAt, turnStartedAt }
//   finalText      what the agent said in its last turn
//   commands       shell commands it ran;  runs: the same with their outcome ({ command, at, ok })
//   actions        what each tool call added/removed, and which file ({ tool, file, added, removed })
//   lastEditAt     step of the last call that could have changed files (-1 if none)
//   turnStartedAt  when the user's last prompt was sent (ms), or null
//
// Each agent's format is an adapter: { name, detect(text), parse(text) }.
// TODO(codex): add a Codex CLI session-log adapter once its format is publicly documented.
// Checked: there's no official spec for the ~/.codex/sessions rollout files, only community
// reverse-engineering, and the format changes between releases (it mirrors codex-rs/protocol;
// see openai/codex#2288). Rather than guess, Codex is supported through `recy mcp` and
// `recy check`, and plain text below.

import { readFileSync } from 'node:fs';
import { claudeCode } from './adapters/claude-code.js';

export const ADAPTERS = [claudeCode];

// Not a known transcript format: treat the whole file as the agent's message, with nothing known
// about commands or edits (so nothing is reused, and tamper checks fall back to the git diff).
const plainText = {
  name: 'unknown',
  parse: (text) => ({ finalText: text, commands: null, actions: null, runs: null, lastEditAt: -1, turnStartedAt: null }),
};

export function parseTranscript(text, { adapter } = {}) {
  const chosen = (adapter && ADAPTERS.find((a) => a.name === adapter)) || ADAPTERS.find((a) => a.detect(text)) || plainText;
  return { agent: chosen.name, ...chosen.parse(text) };
}

export function readTranscript(path, options) {
  return parseTranscript(readFileSync(path, 'utf8'), options);
}
