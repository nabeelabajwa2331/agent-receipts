// Approval for custom commands in .receipts.json.
//
// A repo's .receipts.json can name any shell command, so we only run those
// commands after the user has approved that exact set for that folder.
// Approvals live in the user's home directory, never inside the repo, so a
// cloned repo can't approve its own commands.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { homedir } from 'node:os';

export function trustPath() {
  const base = process.env.AGENTRECEIPTS_HOME || join(homedir(), '.agentreceipts');
  return join(base, 'trusted.json');
}

function load() {
  try {
    const data = JSON.parse(readFileSync(trustPath(), 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function folderKey(cwd) {
  const p = resolve(cwd);
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

// Returns the custom commands if they're well formed (an object of strings), otherwise null.
export function customCommands(config) {
  const c = config && config.commands;
  if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
  const entries = Object.entries(c);
  if (entries.length === 0 || entries.some(([, v]) => typeof v !== 'string' || !v.trim())) return null;
  return c;
}

// Extra environment variables for Recy's own runs, e.g. a separate test database:
// { "env": { "DATABASE_URL": "postgres://localhost/test_recy" } }. Variables can change what a
// command does (NODE_OPTIONS, PATH...), so they need approval just like custom commands.
export function customEnv(config) {
  const e = config && config.env;
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  const entries = Object.entries(e);
  if (entries.length === 0 || entries.some(([k, v]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || typeof v !== 'string')) return null;
  return e;
}

// Everything in .receipts.json that needs approval. Commands-only configs hash exactly as before,
// so existing approvals stay valid.
export function trustedSettings(config) {
  const commands = customCommands(config);
  const env = customEnv(config);
  if (!commands && !env) return null;
  return env ? { commands: commands || {}, env } : commands;
}

export function commandsHash(commands) {
  const sorted = Object.keys(commands)
    .sort()
    .map((k) => [k, commands[k]]);
  return createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
}

export function isTrusted(cwd, commands) {
  return load()[folderKey(cwd)] === commandsHash(commands);
}

export function trust(cwd, commands) {
  const data = load();
  data[folderKey(cwd)] = commandsHash(commands);
  const path = trustPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
}
