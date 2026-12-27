/**
 * Claude Code conversation history.
 *
 * Claude Code saves each conversation as JSON lines in
 * `<config dir>/projects/<folder>/<conversation id>.jsonl`. AI Space reads that
 * file into the same shape as Copilot's session store (sessions, turns,
 * checkpoints), so history links, summaries, search and the timeline work the
 * same for both CLIs.
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024;
const MISS_RETRY_MS = 2_000;
const MAX_CACHED = 30;
/** A turn whose file has not changed for this long is treated as stopped (for example after a crash). */
const STALE_TURN_MS = 10 * 60_000;
/** A text-only reply this fresh may still be followed by a tool call. */
const FRESH_REPLY_MS = 4_000;

export function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

const located = new Map<string, string>();
const misses = new Map<string, number>();

/** Path of a Claude conversation transcript, or null when Claude has not saved it yet. */
export function findClaudeTranscript(conversationId: string | null | undefined, recheck = false): string | null {
  if (!conversationId || !UUID.test(conversationId)) return null;
  const known = located.get(conversationId);
  if (known && fs.existsSync(known)) return known;
  located.delete(conversationId);
  const missedAt = misses.get(conversationId);
  if (!recheck && missedAt !== undefined && Date.now() - missedAt < MISS_RETRY_MS) return null;
  const projects = path.join(claudeConfigDir(), 'projects');
  let folders: string[] = [];
  try { folders = fs.readdirSync(projects); } catch { /* Claude has not saved anything yet */ }
  for (const folder of folders) {
    const file = path.join(projects, folder, `${conversationId}.jsonl`);
    if (fs.existsSync(file)) {
      located.set(conversationId, file);
      misses.delete(conversationId);
      return file;
    }
  }
  misses.set(conversationId, Date.now());
  return null;
}

/** `recheck` skips the short memory of a missing file, for callers about to start or resume the conversation. */
export function claudeConversationExists(conversationId: string | null | undefined, recheck = false): boolean {
  return findClaudeTranscript(conversationId, recheck) !== null;
}

export interface ClaudeTurn {
  turn_index: number;
  user_message: string | null;
  assistant_response: string | null;
  timestamp: string;
}

type LastEntry = 'prompt' | 'tool_result' | 'tool_use' | 'reply' | 'thinking' | 'done' | 'interrupted' | null;

export interface ClaudeTranscript {
  title: string | null;
  turns: ClaudeTurn[];
  /** What the conversation's last entry was. */
  last: LastEntry;
  /** Whether Claude is still working on the last prompt, judged from the file alone. */
  working: boolean;
}

function isWorking(last: LastEntry, hasTurn: boolean, modifiedMs: number, nowMs: number): boolean {
  const age = modifiedMs ? nowMs - modifiedMs : 0;
  if (!hasTurn || age >= STALE_TURN_MS) return false;
  if (last === 'prompt' || last === 'tool_result' || last === 'tool_use' || last === 'thinking') return true;
  return last === 'reply' && age < FRESH_REPLY_MS;
}

type Block = { type?: string; text?: string };

function blocks(content: unknown): Block[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? content.filter((block): block is Block => !!block && typeof block === 'object') : [];
}

function textOf(content: unknown): string {
  return blocks(content).filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text!).join('\n').trim();
}

/** Slash commands, their output and similar wrappers are not prompts the user typed. */
function isWrapper(text: string): boolean {
  return /^<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|bash-input|bash-stdout|bash-stderr)>/.test(text);
}

const INTERRUPTED = /^\[Request interrupted by user/;

/** Parse Claude Code transcript text into prompt/answer turns. */
export function parseClaudeTranscript(text: string, modifiedMs = 0, nowMs = Date.now()): ClaudeTranscript {
  const turns: ClaudeTurn[] = [];
  let title: string | null = null;
  let current: ClaudeTurn | null = null;
  let answer: string[] = [];
  const seen = new Set<string>();
  let last: LastEntry = null;

  const close = () => {
    if (current) current.assistant_response = answer.join('\n\n').trim() || null;
  };

  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let entry: any;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!entry || typeof entry !== 'object') continue;
    if (entry.type === 'summary' && typeof entry.summary === 'string') { title = entry.summary; continue; }
    if (entry.type === 'custom-title' && typeof entry.customTitle === 'string') { title = entry.customTitle; continue; }
    if (entry.isSidechain === true || (entry.type !== 'user' && entry.type !== 'assistant')) continue;
    const message = entry.message;
    if (!message || typeof message !== 'object') continue;

    if (entry.type === 'user') {
      const items = blocks(message.content);
      if (items.some((block) => block.type === 'tool_result')) { last = 'tool_result'; continue; }
      if (entry.isMeta === true || entry.isCompactSummary === true) continue;
      const prompt = textOf(message.content);
      if (!prompt) continue;
      if (INTERRUPTED.test(prompt)) { last = 'interrupted'; continue; }
      if (isWrapper(prompt)) continue;
      close();
      current = {
        turn_index: turns.length,
        user_message: prompt,
        assistant_response: null,
        timestamp: typeof entry.timestamp === 'string' ? entry.timestamp : new Date(modifiedMs || nowMs).toISOString(),
      };
      turns.push(current);
      answer = [];
      last = 'prompt';
      continue;
    }

    const items = blocks(message.content);
    const reply = textOf(message.content);
    const key = `${message.id ?? entry.uuid ?? ''}\u0000${reply}`;
    if (reply && current && !seen.has(key)) { seen.add(key); answer.push(reply); }
    if (items.some((block) => block.type === 'tool_use') || message.stop_reason === 'tool_use') last = 'tool_use';
    else if (reply) last = message.stop_reason === 'end_turn' || message.stop_reason === 'stop_sequence' ? 'done' : 'reply';
    else last = 'thinking';
  }
  close();

  return { title, turns, last, working: isWorking(last, turns.length > 0, modifiedMs, nowMs) };
}

interface Cached { signature: string; db: Database.Database; last: LastEntry; hasTurn: boolean; modifiedMs: number }
const cache = new Map<string, Cached>();

function signatureOf(file: string): { signature: string; size: number; modifiedMs: number } | null {
  try {
    const stat = fs.statSync(file);
    return { signature: `${file}:${stat.size}:${stat.mtimeMs}`, size: stat.size, modifiedMs: stat.mtimeMs };
  } catch {
    return null;
  }
}

function load(conversationId: string): Cached | null {
  const file = findClaudeTranscript(conversationId);
  if (!file) return null;
  const stat = signatureOf(file);
  if (!stat || stat.size > MAX_TRANSCRIPT_BYTES) return null;
  const hit = cache.get(conversationId);
  if (hit && hit.signature === stat.signature) {
    cache.delete(conversationId);
    cache.set(conversationId, hit);
    return hit;
  }
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const parsed = parseClaudeTranscript(text, stat.modifiedMs);
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, summary TEXT, cwd TEXT, repository TEXT, branch TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE turns (session_id TEXT, turn_index INTEGER, user_message TEXT, assistant_response TEXT, timestamp TEXT);
    CREATE TABLE checkpoints (session_id TEXT, checkpoint_number INTEGER, title TEXT, overview TEXT, work_done TEXT);
  `);
  const updated = new Date(stat.modifiedMs).toISOString();
  db.prepare('INSERT INTO sessions (id, summary, cwd, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(conversationId, parsed.title, path.dirname(file), parsed.turns[0]?.timestamp ?? updated, updated);
  const insert = db.prepare('INSERT INTO turns (session_id, turn_index, user_message, assistant_response, timestamp) VALUES (?, ?, ?, ?, ?)');
  db.transaction(() => {
    for (const turn of parsed.turns) insert.run(conversationId, turn.turn_index, turn.user_message, turn.assistant_response, turn.timestamp);
  })();
  hit?.db.close();
  const entry = { signature: stat.signature, db, last: parsed.last, hasTurn: parsed.turns.length > 0, modifiedMs: stat.modifiedMs };
  cache.delete(conversationId);
  cache.set(conversationId, entry);
  while (cache.size > MAX_CACHED) {
    const [oldest, value] = cache.entries().next().value as [string, Cached];
    value.db.close();
    cache.delete(oldest);
  }
  return entry;
}

/** A read-only view of a Claude conversation shaped like Copilot's session store. */
export function claudeHistoryStore(conversationId: string): Database.Database | null {
  if (!UUID.test(conversationId)) return null;
  return load(conversationId)?.db ?? null;
}

/** Whether Claude is still working on this conversation's last prompt. */
export function isClaudeTurnRunning(conversationId: string | null | undefined): boolean {
  if (!conversationId || !UUID.test(conversationId)) return false;
  const entry = load(conversationId);
  return !!entry && isWorking(entry.last, entry.hasTurn, entry.modifiedMs, Date.now());
}

/** The conversation as chat messages, oldest first, including the reply being written now. */
export function readClaudeChatMessages(conversationId: string, limit = 80) {
  const store = claudeHistoryStore(conversationId);
  const turns = (store?.prepare('SELECT * FROM turns ORDER BY turn_index').all() ?? []) as ClaudeTurn[];
  const all = turns.flatMap((turn) => (['user', 'assistant'] as const).flatMap((role) => {
    const content = role === 'user' ? turn.user_message : turn.assistant_response;
    return content?.trim() ? [{
      id: `${conversationId}:${turn.turn_index}:${role}`, role, content,
      timestamp: turn.timestamp, state: 'recorded' as const, truncated: false,
    }] : [];
  }));
  const messages = all.slice(-limit);
  return {
    status: messages.length ? 'available' as const : 'empty' as const, reason: null, messages, earlier: all.length > messages.length,
  };
}

/** Changes whenever one of these Claude conversations is written. */
export function claudeHistorySignature(conversationIds: readonly string[]): string {
  return conversationIds.map((id) => {
    const file = findClaudeTranscript(id);
    return file ? signatureOf(file)?.signature ?? 'missing' : 'missing';
  }).join('|');
}
