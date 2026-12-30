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
import {
  TranscriptTail, claudeBlocks, claudeSubagentFiles, claudeTaskNotification, claudeText, isClaudeInterruption, isClaudeWrapper,
  parseTranscriptLine,
} from './claude-transcript';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024;
const MISS_RETRY_MS = 2_000;
const MAX_CACHED = 30;
/** A turn whose file has not changed for this long is treated as stopped (for example after a crash). */
export const STALE_TURN_MS = 10 * 60_000;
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

export interface ClaudeMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string | null;
}

function isWorking(last: LastEntry, hasTurn: boolean, modifiedMs: number, nowMs: number): boolean {
  const age = modifiedMs ? nowMs - modifiedMs : 0;
  if (!hasTurn || age >= STALE_TURN_MS) return false;
  if (last === 'prompt' || last === 'tool_result' || last === 'tool_use' || last === 'thinking') return true;
  return last === 'reply' && age < FRESH_REPLY_MS;
}

/** Turns transcript lines, fed in file order, into prompt/answer turns. */
class TurnParser {
  title: string | null = null;
  readonly turns: ClaudeTurn[] = [];
  last: LastEntry = null;
  /** The last turn's prompt and replies, one by one. */
  messages: ClaudeMessage[] = [];
  /** The newest reply that ended a turn. */
  answer: { content: string; question: string; turn: number } | null = null;
  private question = '';
  private readonly seen = new Set<string>();

  push(line: string, fallbackMs: number): void {
    const entry = parseTranscriptLine(line);
    if (!entry) return;
    if (entry.type === 'summary' && typeof entry.summary === 'string') { this.title = entry.summary; return; }
    if (entry.type === 'custom-title' && typeof entry.customTitle === 'string') { this.title = entry.customTitle; return; }
    if (entry.isSidechain === true || !entry.message || typeof entry.message !== 'object') return;
    if (entry.type === 'user') this.pushUser(entry, fallbackMs);
    else if (entry.type === 'assistant') this.pushAssistant(entry);
  }

  private pushUser(entry: Record<string, any>, fallbackMs: number): void {
    const items = claudeBlocks(entry.message.content);
    const prompt = claudeText(entry.message.content);
    // Stopping a tool can save its result and the interruption in one entry.
    if (items.some((block) => block.type === 'text' && isClaudeInterruption(block.text ?? ''))) { this.last = 'interrupted'; return; }
    if (items.some((block) => block.type === 'tool_result')) { this.last = 'tool_result'; return; }
    if (entry.isMeta === true || entry.isCompactSummary === true || !prompt || isClaudeWrapper(prompt)) return;
    // Finished background work starts a turn, but nobody typed its prompt.
    const typed = claudeTaskNotification(prompt) ? null : prompt;
    const timestamp = typeof entry.timestamp === 'string' ? entry.timestamp : null;
    this.turns.push({
      turn_index: this.turns.length, user_message: typed, assistant_response: null,
      timestamp: timestamp ?? new Date(fallbackMs).toISOString(),
    });
    this.question = typed ?? this.question;
    this.messages = typed ? [{ id: `event:${entry.uuid ?? this.turns.length}`, role: 'user', content: typed, timestamp }] : [];
    this.last = 'prompt';
  }

  private pushAssistant(entry: Record<string, any>): void {
    const { message } = entry;
    const reply = claudeText(message.content);
    const turn = this.turns[this.turns.length - 1];
    const ended = message.stop_reason === 'end_turn' || message.stop_reason === 'stop_sequence';
    const key = `${message.id ?? entry.uuid ?? ''}\u0000${reply}`;
    if (reply && turn && !this.seen.has(key)) {
      this.seen.add(key);
      const id = `message:${message.id ?? entry.uuid ?? this.seen.size}`;
      const timestamp = typeof entry.timestamp === 'string' ? entry.timestamp : null;
      // One message is saved as several entries, one per block.
      let saved = this.messages.find((item) => item.id === id);
      if (saved) saved.content += `\n\n${reply}`;
      else this.messages.push(saved = { id, role: 'assistant', content: reply, timestamp });
      turn.assistant_response = this.messages.filter((item) => item.role === 'assistant').map((item) => item.content).join('\n\n');
      // "API Error: ..." is saved like a reply, but it answers nothing.
      if (ended && entry.isApiErrorMessage !== true) {
        this.answer = { content: saved.content, question: this.question, turn: turn.turn_index };
      }
    }
    if (claudeBlocks(message.content).some((block) => block.type === 'tool_use') || message.stop_reason === 'tool_use') this.last = 'tool_use';
    else if (reply) this.last = ended ? 'done' : 'reply';
    else this.last = 'thinking';
  }
}

/** Parse Claude Code transcript text into prompt/answer turns. */
export function parseClaudeTranscript(text: string, modifiedMs = 0, nowMs = Date.now()): ClaudeTranscript {
  const parser = new TurnParser();
  for (const line of text.split('\n')) parser.push(line, modifiedMs || nowMs);
  const { title, turns, last } = parser;
  return { title, turns, last, working: isWorking(last, turns.length > 0, modifiedMs, nowMs) };
}

interface Cached { file: string; signature: string; tail: TranscriptTail; parser: TurnParser; db: Database.Database; modifiedMs: number }
const cache = new Map<string, Cached>();

function signatureOf(file: string): { signature: string; size: number } | null {
  try {
    const stat = fs.statSync(file);
    return { signature: `${file}:${stat.size}:${stat.mtimeMs}`, size: stat.size };
  } catch {
    return null;
  }
}

function openStore(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, summary TEXT, cwd TEXT, repository TEXT, branch TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE turns (session_id TEXT, turn_index INTEGER PRIMARY KEY, user_message TEXT, assistant_response TEXT, timestamp TEXT);
    CREATE TABLE checkpoints (session_id TEXT, checkpoint_number INTEGER, title TEXT, overview TEXT, work_done TEXT);
  `);
  return db;
}

function load(conversationId: string): Cached | null {
  const file = findClaudeTranscript(conversationId);
  if (!file) return null;
  const stat = signatureOf(file);
  if (!stat || stat.size > MAX_TRANSCRIPT_BYTES) return null;
  const hit = cache.get(conversationId);
  const entry = hit ?? { file, signature: '', tail: new TranscriptTail(), parser: new TurnParser(), db: openStore(), modifiedMs: 0 };
  cache.delete(conversationId);
  cache.set(conversationId, entry);
  while (cache.size > MAX_CACHED) {
    const [oldest, value] = cache.entries().next().value as [string, Cached];
    value.db.close();
    cache.delete(oldest);
  }
  if (entry.signature === stat.signature) return entry;

  // Only the last known turn can still have changed; the ones before it are saved.
  let firstChanged = Math.max(0, entry.parser.turns.length - 1);
  const read = entry.tail.read(file, (line) => entry.parser.push(line, Date.now()), () => {
    entry.parser = new TurnParser();
    firstChanged = 0;
  });
  if (!read) return hit && entry.signature ? entry : null;
  const { db, parser } = entry;
  const updated = new Date(read.modifiedMs).toISOString();
  db.transaction(() => {
    db.prepare('INSERT OR REPLACE INTO sessions (id, summary, cwd, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(conversationId, parser.title, path.dirname(file), parser.turns[0]?.timestamp ?? updated, updated);
    db.prepare('DELETE FROM turns WHERE turn_index >= ?').run(firstChanged);
    const insert = db.prepare('INSERT INTO turns (session_id, turn_index, user_message, assistant_response, timestamp) VALUES (?, ?, ?, ?, ?)');
    for (const turn of parser.turns.slice(firstChanged)) {
      insert.run(conversationId, turn.turn_index, turn.user_message, turn.assistant_response, turn.timestamp);
    }
  })();
  return Object.assign(entry, { file, signature: stat.signature, modifiedMs: read.modifiedMs });
}

function isEntryWorking({ parser, modifiedMs, file }: Cached): boolean {
  const { last, turns } = parser;
  if (isWorking(last, turns.length > 0, modifiedMs, Date.now())) return true;
  // While a sub-agent works, only its own transcript grows.
  return last === 'tool_use'
    && isWorking(last, turns.length > 0, Math.max(0, ...claudeSubagentFiles(file).map((agent) => agent.modifiedMs)) || modifiedMs, Date.now());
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
  return !!entry && isEntryWorking(entry);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const OPEN_TTL_MS = 1_000;
let open: { directory: string; readAt: number; pids: Map<string, number> | null } | null = null;

/**
 * Whether a Claude process has this conversation open. Claude keeps a
 * `sessions/<pid>.json` for each running process; null when this version does not.
 */
export function isClaudeConversationOpen(conversationId: string): boolean | null {
  const directory = path.join(claudeConfigDir(), 'sessions');
  if (!open || open.directory !== directory || Date.now() - open.readAt >= OPEN_TTL_MS) {
    let pids: Map<string, number> | null = null;
    try {
      pids = new Map(fs.readdirSync(directory).flatMap((name): Array<[string, number]> => {
        const pid = Number(/^(\d+)\.json$/.exec(name)?.[1]);
        if (!pid) return [];
        try {
          const file = path.join(directory, name);
          // The file can outlive its process, and after a restart another program may have the pid.
          if (fs.statSync(file).mtimeMs < Date.now() - os.uptime() * 1000) return [];
          const { sessionId } = JSON.parse(fs.readFileSync(file, 'utf8'));
          return isAlive(pid) ? [[String(sessionId), pid]] : [];
        } catch {
          return [];
        }
      }));
    } catch { /* an older Claude, or none has run yet */ }
    open = { directory, readAt: Date.now(), pids };
  }
  if (!open.pids) return null;
  const pid = open.pids.get(conversationId);
  // Checked again: a run that just ended must not block the next one.
  return pid !== undefined && isAlive(pid);
}

export interface ClaudeProgress {
  working: boolean;
  /** Whether the last entry is still being written. */
  incomplete: boolean;
  modifiedMs: number;
  /** The last turn's prompt and replies, one by one. */
  messages: ClaudeMessage[];
  /** The newest reply that ended a turn; `latest` when nothing came after it. */
  answer: { content: string; question: string; latest: boolean } | null;
}

/** Where the conversation is now, or null when Claude has not saved it yet. */
export function readClaudeProgress(conversationId: string): ClaudeProgress | null {
  const entry = UUID.test(conversationId) ? load(conversationId) : null;
  if (!entry) return null;
  const { answer, last, messages, turns } = entry.parser;
  return {
    working: isEntryWorking(entry), incomplete: entry.tail.incomplete, modifiedMs: entry.modifiedMs, messages,
    answer: answer && { content: answer.content, question: answer.question, latest: last === 'done' && answer.turn === turns.length - 1 },
  };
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

/** Changes whenever this conversation or one of its sub-agents is written, and when Claude opens or leaves it. */
export function claudeHistorySignature(conversationId: string): string {
  const file = findClaudeTranscript(conversationId);
  const agents = file ? claudeSubagentFiles(file).map((agent) => `${agent.agentId}:${agent.size}:${agent.modifiedMs}`) : [];
  return [file && signatureOf(file)?.signature, isClaudeConversationOpen(conversationId), ...agents].join('|');
}
