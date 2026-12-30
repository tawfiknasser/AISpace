import fs from 'fs';
import os from 'os';
import path from 'path';
import type { RequestHandler } from 'express';
import { findClaudeTranscript } from '../../cli/claude-history';
import { TranscriptTail, claudeSubagentFiles, parseTranscriptLine } from '../../cli/claude-transcript';
import { cliName, sessionCli, type SessionCli } from '../../cli/session-cli';

/**
 * Token usage of one session, read from the log its CLI writes.
 *
 * Copilot writes a `session.usage_record` for every model call (sub-agents
 * included), so tokens and calls are the sum of those records, each counted
 * once. After each user request it also writes a cumulative
 * `session.usage_checkpoint`; premium requests and AI credits come from the
 * newest one, plus the credits of calls made after it.
 *
 * Claude saves the usage of a model call with each block of its reply, and
 * sub-agents in files of their own. It has no premium requests or AI credits.
 *
 * Logs grow to tens of megabytes, so each file is read once and then only its
 * new bytes are read on later requests.
 */

const COPILOT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHUNK = 1 << 20;

export interface UsageTokens {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  total: number;
}

export interface ModelUsage extends UsageTokens {
  model: string;
  calls: number;
}

export interface SessionUsage {
  available: boolean;
  reason: string | null;
  calls: number;
  tokens: UsageTokens;
  premiumRequests: number | null;
  aiCredits: number | null;
  models: ModelUsage[];
  updatedAt: string | null;
}

interface Totals {
  calls: number;
  tokens: UsageTokens;
  nanoAiu: number;
  models: Map<string, { calls: number; tokens: UsageTokens }>;
}

interface UsageState {
  totals: Totals;
  seen: Set<string>;
  premiumRequests: number | null;
  /** AI credits (nano) of the newest checkpoint, and of the calls since it. */
  checkpointNanoAiu: number | null;
  nanoAiuSinceCheckpoint: number;
  hasCredits: boolean;
  lastAt: string | null;
}

interface CachedFile {
  dev: number;
  ino: number;
  offset: number;
  rest: string;
  state: UsageState;
}

const cache = new Map<string, CachedFile>();
const pending = new Map<string, Promise<SessionUsage>>();

function zeroTokens(): UsageTokens {
  return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 };
}

function zeroTotals(): Totals {
  return { calls: 0, tokens: zeroTokens(), nanoAiu: 0, models: new Map() };
}

function emptyState(): UsageState {
  return {
    totals: zeroTotals(), seen: new Set(), premiumRequests: null,
    checkpointNanoAiu: null, nanoAiuSinceCheckpoint: 0, hasCredits: false, lastAt: null,
  };
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function addToken(tokens: UsageTokens, type: string, amount: number): void {
  if (!amount) return;
  if (type === 'input') tokens.input += amount;
  else if (type === 'output') tokens.output += amount;
  else if (type === 'cache_read') tokens.cacheRead += amount;
  else if (type.startsWith('cache_write')) tokens.cacheWrite += amount;
  tokens.total += amount;
}

function addTokens(into: UsageTokens, from: UsageTokens): void {
  into.input += from.input;
  into.cacheRead += from.cacheRead;
  into.cacheWrite += from.cacheWrite;
  into.output += from.output;
  into.total += from.total;
}

/** `tokenDetails` is an array on records and a `{ type: { tokenCount } }` map on checkpoints. */
function readTokenDetails(details: unknown): UsageTokens {
  const tokens = zeroTokens();
  if (Array.isArray(details)) {
    for (const item of details) {
      if (item && typeof item === 'object' && typeof item.tokenType === 'string') {
        addToken(tokens, item.tokenType, count(item.tokenCount));
      }
    }
  } else if (details && typeof details === 'object') {
    for (const [type, item] of Object.entries(details as Record<string, { tokenCount?: unknown }>)) {
      addToken(tokens, type, count(item?.tokenCount));
    }
  }
  return tokens;
}

function modelEntry(totals: Totals, model: string) {
  let entry = totals.models.get(model);
  if (!entry) {
    entry = { calls: 0, tokens: zeroTokens() };
    totals.models.set(model, entry);
  }
  return entry;
}

function addCalls(totals: Totals, model: string, calls: number, tokens: UsageTokens): void {
  totals.calls += calls;
  addTokens(totals.tokens, tokens);
  const entry = modelEntry(totals, model);
  entry.calls += calls;
  addTokens(entry.tokens, tokens);
}

function applyCheckpoint(state: UsageState, data: any, at: string | null): void {
  if (typeof data?.totalPremiumRequests === 'number') state.premiumRequests = data.totalPremiumRequests;
  if (typeof data?.totalNanoAiu === 'number') {
    state.checkpointNanoAiu = count(data.totalNanoAiu);
    state.nanoAiuSinceCheckpoint = 0;
    state.hasCredits = true;
  }
  state.lastAt = at ?? state.lastAt;
}

function applyRecord(state: UsageState, data: any, at: string | null): void {
  const usage = data?.usage;
  if (!usage || typeof usage !== 'object') return;
  const source = usage.accounting?.sourceSessionId;
  const usageId = usage.accounting?.usageId;
  if (typeof usageId === 'string') {
    const key = `${typeof source === 'string' ? source : ''}:${usageId}`;
    if (state.seen.has(key)) return;
    state.seen.add(key);
  }
  const tokens = Array.isArray(usage.copilotUsage?.tokenDetails)
    ? readTokenDetails(usage.copilotUsage.tokenDetails)
    : (() => {
        // Older logs: only the flat counts. inputTokens already includes cache reads and writes.
        const flat = zeroTokens();
        const cacheRead = count(usage.cacheReadTokens);
        const cacheWrite = count(usage.cacheWriteTokens);
        addToken(flat, 'input', Math.max(0, count(usage.inputTokens) - cacheRead - cacheWrite));
        addToken(flat, 'cache_read', cacheRead);
        addToken(flat, 'cache_write', cacheWrite);
        addToken(flat, 'output', count(usage.outputTokens));
        return flat;
      })();
  const totals = state.totals;
  if (usage.copilotUsage?.totalNanoAiu !== undefined) {
    const nano = count(usage.copilotUsage.totalNanoAiu);
    state.hasCredits = true;
    totals.nanoAiu += nano;
    state.nanoAiuSinceCheckpoint += nano;
  }
  addCalls(totals, typeof usage.model === 'string' ? usage.model : 'unknown', 1, tokens);
  state.lastAt = at ?? state.lastAt;
}

function applyLine(state: UsageState, line: string): void {
  const isRecord = line.includes('"session.usage_record"');
  if (!isRecord && !line.includes('"session.usage_checkpoint"')) return;
  let event: any;
  try { event = JSON.parse(line); } catch { return; }
  const at = typeof event?.timestamp === 'string' ? event.timestamp : null;
  if (event?.type === 'session.usage_record') applyRecord(state, event.data, at);
  else if (event?.type === 'session.usage_checkpoint') applyCheckpoint(state, event.data, at);
}

function summarize(state: UsageState): SessionUsage {
  const { totals } = state;
  const models = [...totals.models].map(([model, entry]) => ({ model, calls: entry.calls, ...entry.tokens }));
  const nanoAiu = state.checkpointNanoAiu === null
    ? totals.nanoAiu
    : state.checkpointNanoAiu + state.nanoAiuSinceCheckpoint;
  const any = totals.calls > 0;
  return {
    available: any,
    reason: any ? null : 'No model calls recorded yet.',
    calls: totals.calls,
    tokens: { ...totals.tokens },
    premiumRequests: state.premiumRequests,
    aiCredits: state.hasCredits ? nanoAiu / 1e9 : null,
    models: models.sort((a, b) => b.total - a.total),
    updatedAt: state.lastAt,
  };
}

export function unavailableUsage(reason: string): SessionUsage {
  return { ...summarize(emptyState()), available: false, reason };
}

function defaultStateDir(): string {
  return process.env.CLI_MANAGER_SESSION_STATE_DIR
    || path.join(process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot'), 'session-state');
}

async function readUsage(file: string): Promise<SessionUsage> {
  const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    let cached = cache.get(file);
    // A different file or a shorter one means it was replaced: start over.
    if (!cached || cached.dev !== stat.dev || cached.ino !== stat.ino || stat.size < cached.offset) {
      cached = { dev: stat.dev, ino: stat.ino, offset: 0, rest: '', state: emptyState() };
    }
    const buffer = Buffer.alloc(CHUNK);
    let offset = cached.offset;
    let rest = cached.rest;
    while (offset < stat.size) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(CHUNK, stat.size - offset), offset);
      if (!bytesRead) break;
      offset += bytesRead;
      const lines = (rest + buffer.toString('utf8', 0, bytesRead)).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) applyLine(cached.state, line);
    }
    // Keep a half-written last line for next time, but never hold a huge one.
    cached.rest = rest.length > 64 * CHUNK ? '' : rest;
    cached.offset = offset;
    cache.set(file, cached);
    return summarize(cached.state);
  } finally {
    await handle.close();
  }
}

export async function readSessionUsage(copilotSessionId: string, stateDir = defaultStateDir()): Promise<SessionUsage> {
  if (!COPILOT_ID.test(copilotSessionId)) return unavailableUsage('The linked Copilot session ID is not valid.');
  let file: string;
  try {
    const root = await fs.promises.realpath(stateDir);
    const directory = path.join(root, copilotSessionId);
    if (await fs.promises.realpath(directory) !== directory) return unavailableUsage('The session log is not readable.');
    file = path.join(directory, 'events.jsonl');
    const stat = await fs.promises.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) return unavailableUsage('The session log is not readable.');
  } catch {
    return unavailableUsage('This session has no Copilot log yet.');
  }
  const running = pending.get(file);
  if (running) return running;
  const work = readUsage(file).finally(() => pending.delete(file));
  pending.set(file, work);
  return work;
}

interface ClaudeUsageFile { tail: TranscriptTail; state: UsageState }
const MAX_CLAUDE_CONVERSATIONS = 30;
const claudeCache = new Map<string, Map<string, ClaudeUsageFile>>();

function applyClaudeLine(state: UsageState, line: string): void {
  if (!line.includes('"usage"')) return;
  const entry = parseTranscriptLine(line);
  const message = entry?.type === 'assistant' ? entry.message : null;
  // Claude writes messages of its own, such as API errors, as `<synthetic>`.
  if (!message?.usage || typeof message.usage !== 'object' || message.model === '<synthetic>') return;
  // One reply is saved as several lines that all carry its usage.
  const key = message.id ?? entry!.uuid;
  if (typeof key === 'string') {
    if (state.seen.has(key)) return;
    state.seen.add(key);
  }
  const tokens = zeroTokens();
  addToken(tokens, 'input', count(message.usage.input_tokens));
  addToken(tokens, 'cache_read', count(message.usage.cache_read_input_tokens));
  addToken(tokens, 'cache_write', count(message.usage.cache_creation_input_tokens));
  addToken(tokens, 'output', count(message.usage.output_tokens));
  addCalls(state.totals, typeof message.model === 'string' ? message.model : 'unknown', 1, tokens);
  if (typeof entry!.timestamp === 'string') state.lastAt = entry!.timestamp;
}

export async function readClaudeSessionUsage(conversationId: string): Promise<SessionUsage> {
  const transcript = findClaudeTranscript(conversationId);
  if (!transcript) return unavailableUsage('Claude has not saved this conversation yet.');
  const files = claudeCache.get(conversationId) ?? new Map<string, ClaudeUsageFile>();
  claudeCache.delete(conversationId);
  claudeCache.set(conversationId, files);
  if (claudeCache.size > MAX_CLAUDE_CONVERSATIONS) claudeCache.delete(claudeCache.keys().next().value!);

  const all = emptyState();
  for (const file of [transcript, ...claudeSubagentFiles(transcript).map((agent) => agent.file)]) {
    const known = files.get(file) ?? { tail: new TranscriptTail(), state: emptyState() };
    files.set(file, known);
    known.tail.read(file, (line) => applyClaudeLine(known.state, line), () => { known.state = emptyState(); });
    const { totals, lastAt } = known.state;
    for (const [model, entry] of totals.models) addCalls(all.totals, model, entry.calls, entry.tokens);
    if (lastAt && (!all.lastAt || Date.parse(lastAt) > Date.parse(all.lastAt))) all.lastAt = lastAt;
  }
  return summarize(all);
}

const USAGE_READERS: Record<SessionCli, (conversationId: string) => Promise<SessionUsage>> = {
  copilot: (id) => readSessionUsage(id),
  claude: readClaudeSessionUsage,
};

type UsageSessionLookup = (id: string) => { cli?: SessionCli; copilot_session_id: string | null } | undefined | null;

export function createSessionUsageHandler(
  getSession: UsageSessionLookup,
  read: (conversationId: string, cli: SessionCli) => Promise<SessionUsage> = (id, cli) => USAGE_READERS[cli](id)
): RequestHandler {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (typeof req.params.id !== 'string' || !/^[a-z0-9][a-z0-9._:-]{0,199}$/i.test(req.params.id)) {
      res.status(400).json({ error: 'Invalid session ID' });
      return;
    }
    const session = getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    if (!session.copilot_session_id) {
      res.json(unavailableUsage(`This session has not started ${cliName(sessionCli(session))} yet.`));
      return;
    }
    try {
      res.json(await read(session.copilot_session_id, sessionCli(session)));
    } catch {
      res.status(503).json({ error: 'Could not read session usage. Please retry.' });
    }
  };
}
