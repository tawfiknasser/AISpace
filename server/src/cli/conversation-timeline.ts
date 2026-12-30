import fs from 'fs';
import os from 'os';
import path from 'path';
import { TextDecoder } from 'util';
import type { RequestHandler } from 'express';
import { claudeConversationExists, readClaudeProgress } from './claude-history';
import { buildContextBlocks } from './context-blocks';
import { readConversationStore, type ConversationStoreSnapshot, type CopilotTurn } from './copilot-store';
import { cliName, sessionCli, type SessionCli } from './session-cli';

export const CONVERSATION_LIMITS = {
  maxReadBytes: 2 * 1024 * 1024,
  maxLineBytes: 256 * 1024,
  maxRecords: 5000,
  maxMessages: 100,
  maxMessageChars: 64 * 1024,
  maxContentChars: 512 * 1024,
} as const;

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID = /^[a-z0-9][a-z0-9._:-]{0,255}$/i;
const MESSAGE_TYPES = new Set(['user.message', 'assistant.message', 'assistant.message_delta']);
const TURN_TYPES = new Set(['assistant.turn_start', 'assistant.turn_end']);

export interface LiveConversationMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string | null;
  state: 'recorded' | 'streaming';
  truncated: boolean;
}

export interface LiveConversation {
  scope: 'selected_session';
  status: 'available' | 'empty' | 'unavailable';
  reason: string | null;
  messages: LiveConversationMessage[];
  partial: boolean;
  truncated: boolean;
  warnings: Array<{ code: string; message: string }>;
  limits: typeof CONVERSATION_LIMITS;
  window: {
    fileBytes: number | null;
    readBytes: number;
    startByte: number;
    records: number;
    malformedLines: number;
    oversizedLines: number;
    incompleteTail: boolean;
  };
}

interface RecordedMessage extends LiveConversationMessage {
  anchor: string | null;
}

interface Entry {
  event: Record<string, unknown> | null;
  offset: number;
  serialized?: string;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function identifier(value: unknown): string | null {
  return typeof value === 'string' && ID.test(value) ? value : null;
}

function instant(value: unknown): number | null {
  if (typeof value !== 'string' || value.length > 80) return null;
  // SQLite's unzoned datetime format is UTC, not the browser/server's local time.
  const normalized = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?$/.test(value)
    ? `${value.replace(' ', 'T')}Z` : value;
  const time = Date.parse(normalized);
  return Number.isFinite(time) ? time : null;
}

function warn(live: LiveConversation, code: string, message: string, truncated = false): void {
  live.partial = true;
  live.truncated ||= truncated;
  if (!live.warnings.some((warning) => warning.code === code)) live.warnings.push({ code, message });
}

function mainScope(event: Record<string, unknown>, sessionId: string): boolean {
  for (const source of [event, record(event.data)]) {
    for (const key of ['sessionId', 'session_id', 'sourceSessionId', 'source_session_id', 'contextId']) {
      if (source[key] != null && source[key] !== sessionId) return false;
    }
    for (const key of [
      'agentId', 'agent_id', 'parentToolCallId', 'parent_tool_call_id', 'parentAgentId',
      'parent_agent_id', 'parentSessionId', 'parent_session_id', 'subagentId', 'subagent_id',
    ]) {
      if (source[key] != null && source[key] !== '') return false;
    }
    if (source.isSubagent === true) return false;
  }
  // parentId is the preceding journal event, not a spawning relationship.
  return true;
}

function turnId(event: Record<string, unknown>): string | null {
  const data = record(event.data);
  return identifier(data.turnId ?? data.turn_id ?? event.turnId ?? event.turn_id);
}

function completionSummary(data: Record<string, unknown>, completed: Set<string>): string | null {
  if (!Array.isArray(data.toolRequests)) return null;
  for (const item of data.toolRequests) {
    const request = record(item);
    const callId = identifier(request.toolCallId);
    const args = record(request.arguments);
    if (request.name === 'task_complete' && callId && completed.has(callId)
      && typeof args.summary === 'string' && args.summary.trim()) return args.summary;
  }
  return null;
}

function projectMessages(
  entries: Entry[], sessionId: string, live: LiveConversation, includeCompletionSummaries = false
): RecordedMessage[] {
  const nestedTurns = new Set<string>();
  const nestedMessages = new Set<string>();
  const mainTurns = new Set<string>();
  for (const { event } of entries) {
    if (!event) continue;
    const turn = turnId(event);
    if (mainScope(event, sessionId)) {
      if (turn && event.type === 'assistant.turn_start') mainTurns.add(turn);
      continue;
    }
    const message = identifier(record(event.data).messageId);
    if (turn) nestedTurns.add(turn);
    if (message) nestedMessages.add(message);
  }
  // Copilot numbers turns per agent ("0", "1", ...), so a child's turn ID can equal a main turn ID.
  for (const turn of mainTurns) nestedTurns.delete(turn);
  const completedTools = new Set<string>();
  if (includeCompletionSummaries) {
    for (const { event } of entries) {
      if (!event || event.type !== 'tool.execution_complete' || !mainScope(event, sessionId)) continue;
      const turn = turnId(event);
      if (turn && nestedTurns.has(turn)) continue;
      const data = record(event.data);
      const callId = identifier(data.toolCallId);
      if (callId && data.success === true) completedTools.add(callId);
    }
  }

  const messages: RecordedMessage[] = [];
  const byMessage = new Map<string, RecordedMessage>();
  const seenEvents = new Map<string, string>();
  const turnAnchors = new Map<string, string | null>();
  let anchor: string | null = null;
  for (const { event, offset, serialized } of entries) {
    if (!event) {
      anchor = null;
      turnAnchors.clear();
      continue;
    }
    const data = record(event.data);
    const turn = turnId(event);
    const messageId = identifier(data.messageId);
    if (!mainScope(event, sessionId) || (turn && nestedTurns.has(turn))
      || (messageId && nestedMessages.has(messageId))) continue;
    const eventId = identifier(event.id);
    if (eventId) {
      const signature = serialized!;
      const previous = seenEvents.get(eventId);
      if (previous !== undefined) {
        if (previous !== signature) warn(live, 'conflicting_event', 'Conflicting event identities were skipped.');
        continue;
      }
      seenEvents.set(eventId, signature);
    }
    if (event.type === 'assistant.turn_start') {
      if (turn) turnAnchors.set(turn, anchor);
      continue;
    }
    if (!MESSAGE_TYPES.has(String(event.type))) continue;
    const streaming = event.type === 'assistant.message_delta';
    const content = streaming ? data.deltaContent
      : includeCompletionSummaries && event.type === 'assistant.message'
        ? completionSummary(data, completedTools) ?? data.content
        : data.content;
    if (typeof content !== 'string') {
      warn(live, 'unsupported_message', 'A message without supported recorded text was skipped.');
      anchor = null;
      continue;
    }
    if (streaming && (!messageId || !eventId)) {
      warn(live, 'unidentified_delta', 'Stream fragments without both message and event identities were skipped; no text was guessed.');
      continue;
    }
    const user = event.type === 'user.message';
    const id = `live:${sessionId}:${!user && messageId ? `message:${messageId}` : `event:${eventId ?? offset}`}`;
    if (user) {
      anchor = id;
      if (turn) turnAnchors.set(turn, anchor);
    }
    const owner = user ? id : turn ? turnAnchors.get(turn) ?? null : anchor;
    const prior = !user && messageId ? byMessage.get(messageId) : undefined;
    if (prior) {
      if (prior.anchor && owner && prior.anchor !== owner) {
        warn(live, 'conflicting_message', 'A message identity crossing user turns was skipped.');
        continue;
      }
      prior.anchor ??= owner;
      if (streaming) {
        if (prior.state === 'recorded') continue;
        const next = prior.content + content;
        prior.content = next.slice(0, CONVERSATION_LIMITS.maxMessageChars);
        prior.truncated ||= next.length > prior.content.length;
      } else {
        // A final record replaces only the fragments with that exact message identity.
        prior.content = content;
        prior.state = 'recorded';
        prior.truncated = false;
      }
      const time = instant(event.timestamp);
      if (time !== null) prior.timestamp = new Date(time).toISOString();
      continue;
    }
    const time = instant(event.timestamp);
    const item: RecordedMessage = {
      id, role: user ? 'user' : 'assistant', content,
      timestamp: time === null ? null : new Date(time).toISOString(),
      state: streaming ? 'streaming' : 'recorded', truncated: false, anchor: owner,
    };
    messages.push(item);
    if (!user && messageId) byMessage.set(messageId, item);
  }
  return messages;
}

function emptyLive(): LiveConversation {
  return {
    scope: 'selected_session', status: 'empty', reason: null, messages: [],
    partial: false, truncated: false, warnings: [], limits: CONVERSATION_LIMITS,
    window: { fileBytes: null, readBytes: 0, startByte: 0, records: 0,
      malformedLines: 0, oversizedLines: 0, incompleteTail: false },
  };
}

async function readSelectedEvents(sessionId: string, stateDir: string, includeCompletionSummaries = false): Promise<{
  live: LiveConversation; messages: RecordedMessage[];
}> {
  const live = emptyLive();
  let handle: fs.promises.FileHandle | undefined;
  const entries: Entry[] = [];
  try {
    if (!SESSION_ID.test(sessionId)) throw new Error('Invalid session identity');
    const root = path.resolve(stateDir);
    if (await fs.promises.realpath(root) !== root) throw new Error('Unsafe root');
    const directory = path.join(root, sessionId);
    const directoryStat = await fs.promises.lstat(directory);
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()
      || await fs.promises.realpath(directory) !== directory) throw new Error('Unsafe directory');
    const file = path.join(directory, 'events.jsonl');
    const before = await fs.promises.lstat(file);
    if (!before.isFile() || before.isSymbolicLink()) throw new Error('Unsafe file');
    handle = await fs.promises.open(file,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    const stat = await handle.stat();
    const currentDirectory = await fs.promises.lstat(directory);
    if (!stat.isFile() || stat.ino !== before.ino || stat.dev !== before.dev
      || currentDirectory.ino !== directoryStat.ino || currentDirectory.dev !== directoryStat.dev
      || await fs.promises.realpath(directory) !== directory
      || !Number.isSafeInteger(stat.size) || stat.size < 0) throw new Error('Path changed');
    const size = Math.min(stat.size, CONVERSATION_LIMITS.maxReadBytes);
    const start = Math.max(0, stat.size - size);
    live.window.fileBytes = stat.size;
    live.window.startByte = start;
    const buffer = Buffer.alloc(size);
    let read = 0;
    while (read < size) {
      const part = await handle.read(buffer, read, size - read, start + read);
      if (!part.bytesRead) break;
      read += part.bytesRead;
    }
    live.window.readBytes = read;
    if (start) warn(live, 'byte_limit', 'Only the bounded tail of this selected session log was read.', true);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let end = read;
    let lines = 0;
    while (end > 0 && lines++ < CONVERSATION_LIMITS.maxRecords) {
      const lineEnd = buffer[end - 1] === 10 ? end - 1 : end;
      const boundary = lineEnd > 0 ? buffer.lastIndexOf(10, lineEnd - 1) : -1;
      const lineStart = boundary + 1;
      end = lineStart;
      if (lineStart === 0 && start > 0) break;
      if (lineEnd - lineStart > CONVERSATION_LIMITS.maxLineBytes) {
        // Large non-message records (pasted images, model snapshots) cannot hide answer text; skip them quietly.
        const head = /^\s*\{\s*"type"\s*:\s*"([^"\\]{1,100})"/.exec(buffer.subarray(lineStart, lineStart + 256).toString('latin1'));
        if (head && !MESSAGE_TYPES.has(head[1]) && !TURN_TYPES.has(head[1])
          && !(includeCompletionSummaries && head[1] === 'tool.execution_complete')) continue;
        live.window.oversizedLines++;
        entries.push({ event: null, offset: start + lineStart });
        continue;
      }
      try {
        const text = decoder.decode(buffer.subarray(lineStart, lineEnd)).trim();
        if (!text) continue;
        const event = JSON.parse(text);
        if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('Invalid record');
        live.window.records++;
        if (MESSAGE_TYPES.has(event.type) || TURN_TYPES.has(event.type)
          || (includeCompletionSummaries && event.type === 'tool.execution_complete')) {
          entries.push({ event, offset: start + lineStart, serialized: text });
        }
      } catch {
        if (lineEnd === read && buffer[read - 1] !== 10) live.window.incompleteTail = true;
        else live.window.malformedLines++;
        entries.push({ event: null, offset: start + lineStart });
      }
    }
    if (end > 0) warn(live, 'record_limit', 'Earlier records exceed the selected-session record limit.', true);
    if (live.window.malformedLines) warn(live, 'malformed_lines', 'Malformed recorded messages were skipped.');
    if (live.window.oversizedLines) warn(live, 'line_limit', 'Oversized records were skipped.', true);
    if (live.window.incompleteTail) warn(live, 'incomplete_tail', 'A partially written final record is awaiting a complete write.');
    const after = await handle.stat();
    if (read !== size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) {
      warn(live, 'log_changed', 'The log changed during this snapshot; the next refresh may contain newer text.');
    }
    live.status = 'available';
  } catch {
    live.status = 'unavailable';
    live.reason = 'No safely readable recorded-message log is available for this selected session.';
  } finally {
    await handle?.close();
  }
  return {
    live,
    messages: live.status === 'unavailable' ? []
      : projectMessages(entries.reverse(), sessionId, live, includeCompletionSummaries),
  };
}

function unmatchedMessages(messages: RecordedMessage[], turns: CopilotTurn[], live: LiveConversation): RecordedMessage[] {
  const key = (text: string | null, time: unknown) => {
    const at = instant(time);
    return text !== null && at !== null ? JSON.stringify([at, text]) : null;
  };
  const rows = new Map<string, CopilotTurn[]>();
  for (const turn of turns) {
    const value = key(turn.user_message, turn.timestamp);
    if (value) rows.set(value, [...(rows.get(value) ?? []), turn]);
  }
  const users = messages.filter((message) => message.role === 'user');
  const answersByAnchor = new Map<string, RecordedMessage[]>();
  for (const message of messages) {
    if (message.role !== 'assistant' || !message.anchor || message.state !== 'recorded'
      || message.truncated || !message.content) continue;
    const answers = answersByAnchor.get(message.anchor) ?? [];
    answers.push(message);
    answersByAnchor.set(message.anchor, answers);
  }
  const userKeys = new Map<string, number>();
  for (const user of users) {
    const value = key(user.content, user.timestamp);
    if (value) userKeys.set(value, (userKeys.get(value) ?? 0) + 1);
  }
  const matched = new Set<string>();
  for (const user of users) {
    const value = key(user.content, user.timestamp);
    const candidates = value ? rows.get(value) : undefined;
    if (!candidates?.length) continue;
    if (candidates.length !== 1 || userKeys.get(value!) !== 1) {
      warn(live, 'ambiguous_match', 'Repeated text/timestamps could not be uniquely matched to saved turns; recorded messages remain separate.');
      continue;
    }
    matched.add(user.id);
    const response = candidates[0].assistant_response;
    if (!response) continue;
    const answers = answersByAnchor.get(user.id) ?? [];
    const exact = answers.filter((message) => message.content === response);
    if (exact.length === 1) matched.add(exact[0].id);
    else if (exact.length > 1) {
      warn(live, 'ambiguous_match', 'Repeated text/timestamps could not be uniquely matched to saved turns; recorded messages remain separate.');
    }
    if (answers.length > 1 && answers.map((answer) => answer.content).join('\n\n') === response) {
      for (const answer of answers) matched.add(answer.id);
    }
  }
  return messages.filter((message) => message.content && !matched.has(message.id));
}

type LatestAnswer = { content: string; question: string; notice?: string } | { reason: string };

const UNREADABLE_ANSWER = 'The latest session log has incomplete or unreadable records. No answer was guessed; try again after the turn finishes.';
const UNFINISHED_ANSWER = 'Wait for a complete AI answer before starting a review.';
const NO_ANSWER = 'No recorded AI answer is available yet. Finish a turn, then try again.';
const PREVIOUS_ANSWER = 'The last turn has no complete answer (it was probably cancelled), so this review uses the previous complete answer.';

const ANSWER_READERS: Record<SessionCli, (sessionId: string, quietForMs: number) => Promise<LatestAnswer>> = {
  copilot: readCopilotAnswer,
  claude: readClaudeAnswer,
};

/** Reviews need the actual last message, not the timeline's unmatched display fragments. */
export async function readLatestConversationAnswer(
  sessionId: string, quietForMs = 60_000, cli: SessionCli = claudeConversationExists(sessionId) ? 'claude' : 'copilot'
): Promise<LatestAnswer> {
  return ANSWER_READERS[cli](sessionId, quietForMs);
}

async function readClaudeAnswer(sessionId: string, quietForMs: number): Promise<LatestAnswer> {
  const progress = readClaudeProgress(sessionId);
  if (!progress) return { reason: NO_ANSWER };
  const { answer, incomplete, modifiedMs, working } = progress;
  if (incomplete && Date.now() - modifiedMs <= quietForMs) return { reason: UNREADABLE_ANSWER };
  if (answer?.latest) return { content: answer.content, question: answer.question };
  if (working) return { reason: UNFINISHED_ANSWER };
  return answer ? { content: answer.content, question: answer.question, notice: PREVIOUS_ANSWER } : { reason: NO_ANSWER };
}

async function readCopilotAnswer(sessionId: string, quietForMs: number): Promise<LatestAnswer> {
  const stateDir = process.env.CLI_MANAGER_SESSION_STATE_DIR || path.join(os.homedir(), '.copilot', 'session-state');
  const stored = readConversationStore(sessionId);
  const { live, messages } = await readSelectedEvents(sessionId, stateDir, true);
  const saved = stored.turns[stored.turns.length - 1];
  const savedAnswer = saved?.assistant_response?.trim() ? saved : undefined;
  const last = [...messages].reverse().find((message) =>
    message.role === 'user' || message.state === 'streaming' || message.content.trim());
  // A finished or crashed session is no longer writing its log; an old partial record cannot become an answer.
  let quiet = false;
  try {
    if (SESSION_ID.test(sessionId)) {
      quiet = Date.now() - (await fs.promises.stat(path.join(stateDir, sessionId, 'events.jsonl'))).mtimeMs > quietForMs;
    }
  } catch { quiet = false; }
  if ((live.window.incompleteTail && !quiet) || live.window.malformedLines || live.window.oversizedLines) {
    return { reason: UNREADABLE_ANSWER };
  }
  const user = last?.anchor ? messages.find((message) => message.id === last.anchor) : undefined;
  const recordedAt = instant(user?.timestamp ?? last?.timestamp);
  const savedAt = instant(saved?.timestamp);
  // Saved turns may be timestamped at completion, after their prompt and answer events. The store
  // only wins when it actually holds an answer: autopilot turns are often saved without one.
  const samePrompt = !!user && saved?.user_message === user.content;
  const storeIsNewer = !!savedAnswer && savedAt !== null && recordedAt !== null && savedAt > recordedAt && !samePrompt;
  if (last && !storeIsNewer) {
    if (last.role === 'assistant' && last.state === 'recorded' && !last.truncated) {
      return { content: last.content, question: user?.content ?? '' };
    }
    const previous = quiet ? [...messages].reverse().find((message) => message.role === 'assistant'
      && message.state === 'recorded' && !message.truncated && message.content.trim()) : undefined;
    if (previous) {
      const prompt = previous.anchor ? messages.find((message) => message.id === previous.anchor) : undefined;
      return {
        content: previous.content, question: prompt?.content ?? '',
        notice: PREVIOUS_ANSWER,
      };
    }
    if (!quiet || !savedAnswer) return { reason: UNFINISHED_ANSWER };
  }
  if (!savedAnswer) {
    if (live.status === 'unavailable') {
      return { reason: 'Copilot has no readable recorded-message log or saved AI answer for this session.' };
    }
    return { reason: NO_ANSWER };
  }
  return {
    content: savedAnswer.assistant_response!,
    question: savedAnswer.user_message ?? '',
    ...(last && !storeIsNewer ? {
      notice: 'The last turn has no complete answer (it was probably cancelled), so this review uses the last saved answer.',
    } : {}),
  };
}

export const CHAT_MESSAGE_LIMIT = 80;

/**
 * The session's own conversation as chat messages, oldest first: what the user
 * (or AI Space) sent and what Copilot answered, read from its event log.
 */
export async function readChatMessages(
  sessionId: string,
  stateDir = process.env.CLI_MANAGER_SESSION_STATE_DIR || path.join(os.homedir(), '.copilot', 'session-state'),
): Promise<{
  status: LiveConversation['status'];
  reason: string | null;
  messages: LiveConversationMessage[];
  earlier: boolean;
}> {
  const { live, messages } = await readSelectedEvents(sessionId, stateDir, true);
  const shown = messages.filter((message) => message.content.trim());
  const recent = shown.slice(-CHAT_MESSAGE_LIMIT);
  return {
    status: live.status === 'unavailable' ? 'unavailable' : recent.length ? 'available' : 'empty',
    reason: live.reason,
    messages: recent.map(({ anchor: _anchor, ...message }) => message),
    earlier: shown.length > recent.length || live.truncated,
  };
}

interface TimelineSource {
  stored: ConversationStoreSnapshot;
  live: LiveConversation;
  /** What the saved turns do not show yet. */
  pending: LiveConversationMessage[];
}

export async function readConversationTimeline(
  sessionId: string,
  stateDir = process.env.CLI_MANAGER_SESSION_STATE_DIR || path.join(os.homedir(), '.copilot', 'session-state')
) {
  const { live, messages } = await readSelectedEvents(sessionId, stateDir);
  const stored = readConversationStore(sessionId);
  return buildTimeline(sessionId, 'copilot', { stored, live, pending: unmatchedMessages(messages, stored.turns, live) });
}

/** Claude saves each reply at once, so only the turn it is working on is live. */
async function readClaudeTimeline(sessionId: string) {
  const live = emptyLive();
  const progress = readClaudeProgress(sessionId);
  const stored = readConversationStore(sessionId);
  if (!progress) {
    live.status = 'unavailable';
    live.reason = claudeConversationExists(sessionId)
      ? 'Claude Code\'s transcript of this conversation is not readable right now.'
      : 'Claude Code has not saved this conversation yet.';
    return buildTimeline(sessionId, 'claude', { stored: { ...stored, reason: live.reason }, live, pending: [] });
  }
  live.status = 'available';
  if (progress.incomplete) {
    live.window.incompleteTail = true;
    warn(live, 'incomplete_tail', 'A partially written final record is awaiting a complete write.');
  }
  if (!progress.working) return buildTimeline(sessionId, 'claude', { stored, live, pending: [] });
  return buildTimeline(sessionId, 'claude', {
    stored: { ...stored, totalTurns: Math.max(0, stored.totalTurns - 1), turns: stored.turns.slice(0, -1) },
    live,
    pending: progress.messages.filter((message) => message.content.trim()).map((message) => ({
      ...message, id: `live:${sessionId}:${message.id}`, state: 'recorded', truncated: false,
    })),
  });
}

const TIMELINE_READERS: Record<SessionCli, (sessionId: string) => ReturnType<typeof readConversationTimeline>> = {
  copilot: (sessionId) => readConversationTimeline(sessionId),
  claude: readClaudeTimeline,
};

function buildTimeline(sessionId: string, cli: SessionCli, { stored, live, pending }: TimelineSource) {
  if (pending.length > CONVERSATION_LIMITS.maxMessages) {
    warn(live, 'message_limit', 'Earlier unmatched messages exceed the live-message window.', true);
  }
  let remaining = CONVERSATION_LIMITS.maxContentChars;
  for (const message of pending.slice(-CONVERSATION_LIMITS.maxMessages).reverse()) {
    if (!remaining) {
      warn(live, 'content_limit', 'Earlier message text exceeds the live snapshot budget.', true);
      break;
    }
    const content = message.content.slice(0, Math.min(CONVERSATION_LIMITS.maxMessageChars, remaining));
    const truncated = message.truncated || content.length < message.content.length;
    if (truncated) warn(live, 'content_limit', 'Some recorded message text was shortened by the live snapshot limits.', true);
    live.messages.unshift({
      id: message.id, role: message.role, timestamp: message.timestamp,
      state: message.state, content, truncated,
    });
    remaining -= content.length;
  }
  if (live.status !== 'unavailable' && !live.messages.length) live.status = 'empty';
  const truncated = stored.totalTurns > stored.turns.length;
  return {
    linked: true,
    copilotSessionId: sessionId,
    totalTurns: stored.totalTurns,
    truncated,
    truncationReason: truncated
      ? `Showing the latest ${stored.turns.length.toLocaleString()} of ${stored.totalTurns.toLocaleString()} turns. Earlier turns remain in ${cli === 'copilot' ? "Copilot's session store" : `${cliName(cli)}'s transcript`}.`
      : null,
    blocks: buildContextBlocks(stored.turns),
    history: { status: stored.status, reason: stored.reason },
    live,
  };
}

export function createConversationTimelineHandler(
  getSession: (id: string) => { cli?: SessionCli | null; copilot_session_id: string | null } | null,
  load = (sessionId: string, cli: SessionCli) => TIMELINE_READERS[cli](sessionId)
): RequestHandler {
  return async (req, res, next) => {
    const id = String(req.params.id);
    const session = getSession(id);
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    if (!session.copilot_session_id) {
      res.json({ linked: false, blocks: [], error: 'not_linked' });
      return;
    }
    const selected = session.copilot_session_id;
    try {
      const result = await load(selected, sessionCli(session));
      if (getSession(id)?.copilot_session_id !== selected) {
        res.status(409).json({ error: 'The selected conversation changed while loading. Refresh to load its current history.' });
        return;
      }
      res.json(result);
    } catch (error) {
      next(error);
    }
  };
}
