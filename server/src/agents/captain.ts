/**
 * The captain: one session per project tab that can see the whole space.
 *
 * Other sessions only see what the user links to them. The captain reads every
 * session, document and node in its own tab so it can answer questions like
 * "which session knows about X?". It never reaches other tabs, and sessions the
 * user put inside a boundary container stay private: listed by name only.
 */
import { randomUUID } from 'crypto';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { getDb } from '../db/db';
import { getSession, type SessionWithAgents } from '../nodes/sessions/sessions';
import { getDocument } from '../nodes/documents/documents';
import { parseSpaceLogQuery, readSpaceLog } from '../projects/space-log';
import {
  getCopilotSessionSummary, getCopilotSessionTurnCount, getCopilotSessionTurns, searchCopilotSessionTurns,
} from '../cli/copilot-store';

export class CaptainError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export const CAPTAIN_NAME = 'Captain';

export function captainSessionId(tabId: string): string | null {
  const row = getDb().prepare('SELECT session_id FROM tab_captains WHERE tab_id = ?').get(tabId) as { session_id: string } | undefined;
  return row?.session_id ?? null;
}

/** The tab a captain commands, or null when the session is not a captain. */
export function captainTabId(sessionId: string): string | null {
  const row = getDb().prepare('SELECT tab_id FROM tab_captains WHERE session_id = ?').get(sessionId) as { tab_id: string } | undefined;
  return row?.tab_id ?? null;
}

/** Returns the tab's captain, creating it with `create` the first time. */
export function ensureCaptain(tabId: string, create: () => SessionWithAgents): { session: SessionWithAgents; created: boolean } {
  if (!getDb().prepare('SELECT 1 FROM tabs WHERE id = ?').get(tabId)) throw new CaptainError('Project not found.', 404);
  const existing = captainSessionId(tabId);
  const session = existing ? getSession(existing) : null;
  if (session) return { session, created: false };
  const fresh = create();
  getDb().prepare('INSERT OR REPLACE INTO tab_captains (tab_id, session_id, created_at) VALUES (?, ?, ?)')
    .run(tabId, fresh.id, new Date().toISOString());
  return { session: getSession(fresh.id) ?? fresh, created: true };
}

// ---------------------------------------------------------------------------
// What the captain can see
// ---------------------------------------------------------------------------

interface CrewRow { id: string; kind: string | null; name: string; container_id: string | null; container_name: string | null; container_kind: string | null }

function crew(tabId: string): CrewRow[] {
  return getDb().prepare(`
    SELECT s.id, s.kind, s.name, s.container_id, c.name AS container_name, c.kind AS container_kind
    FROM sessions s LEFT JOIN containers c ON c.id = s.container_id
    WHERE s.tab_id = ? AND s.id NOT IN (SELECT session_id FROM tab_captains)
    ORDER BY s.created_at ASC
  `).all(tabId) as CrewRow[];
}

const isPrivate = (row: CrewRow) => row.container_kind === 'boundary';

function summaryOf(copilotId: string | null): string {
  if (!copilotId) return '';
  try {
    return getCopilotSessionSummary(copilotId);
  } catch {
    return '';
  }
}
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
const PRIVATE_NOTE = 'Inside a boundary container: the user keeps it private, so the captain cannot read it.';

function sessionCard(row: CrewRow, summaryMax: number) {
  const session = getSession(row.id);
  const base = {
    id: row.id,
    name: row.name,
    status: session?.status ?? 'idle',
    agents: session?.agents.map((agent) => agent.agent_name) ?? [],
    branch: session?.branch ?? null,
    container: row.container_name,
    updated_at: session?.updated_at ?? null,
  };
  if (isPrivate(row)) return { ...base, private: true, note: PRIVATE_NOTE };
  const copilotId = session?.copilot_session_id ?? null;
  const summary = copilotId ? summaryOf(copilotId) || 'No summary available' : 'Not started yet: no conversation.';
  return {
    ...base,
    turns: copilotId ? getCopilotSessionTurnCount(copilotId) : 0,
    summary: clip(summary, summaryMax),
  };
}

function tabNodes(table: string, columns: string, tabId: string): Record<string, unknown>[] {
  return getDb().prepare(`SELECT ${columns} FROM ${table} WHERE tab_id = ? ORDER BY created_at ASC`).all(tabId) as Record<string, unknown>[];
}

/** Everything in the captain's project tab, with a short summary of each session. */
export function spaceOverview(tabId: string) {
  const tab = getDb().prepare('SELECT id, name, context FROM tabs WHERE id = ?').get(tabId) as { id: string; name: string; context: string | null } | undefined;
  if (!tab) throw new CaptainError('Project not found.', 404);
  const rows = crew(tabId);
  const names = new Map(rows.map((row) => [row.id, row.name]));
  const sessions = rows.filter((row) => row.kind !== 'document').map((row) => sessionCard(row, 900));
  const documents = rows.filter((row) => row.kind === 'document').map((row) => {
    if (isPrivate(row)) return { id: row.id, name: row.name, private: true, note: PRIVATE_NOTE };
    const content = getDocument(row.id).content;
    return { id: row.id, name: row.name, lines: content.split('\n').length, preview: clip(content.replace(/\s+/g, ' ').trim(), 300) };
  });
  const links = (getDb().prepare('SELECT source_session_id, target_session_id, link_type, custom_name FROM context_links').all() as {
    source_session_id: string; target_session_id: string; link_type: string; custom_name: string;
  }[])
    .filter((link) => names.has(link.source_session_id) && names.has(link.target_session_id))
    .map((link) => ({
      from: names.get(link.source_session_id), to: names.get(link.target_session_id),
      type: link.link_type === 'custom' ? `custom: ${link.custom_name}` : link.link_type,
    }));
  const containers = new Map<string, { name: string; kind: string; members: string[] }>();
  for (const row of rows) {
    if (!row.container_id) continue;
    const entry = containers.get(row.container_id) ?? { name: row.container_name ?? 'Container', kind: row.container_kind ?? 'context', members: [] };
    entry.members.push(row.name);
    containers.set(row.container_id, entry);
  }
  return {
    project: { id: tab.id, name: tab.name, brief: tab.context ?? '' },
    sessions,
    documents,
    links,
    containers: [...containers.values()],
    group_chats: tabNodes('message_hubs', 'id, name, goal, status', tabId),
    queues: tabNodes('work_queues', `id, name, description,
      (SELECT COUNT(*) FROM queue_items qi WHERE qi.queue_id = work_queues.id AND qi.status = 'waiting') AS waiting`, tabId),
    databases: tabNodes('database_nodes', 'id, name, description, table_count, row_count', tabId),
    functions: tabNodes('function_nodes', 'id, name, tool_name, description', tabId),
    sources: tabNodes('source_nodes', 'id, name, kind, provider, url, notes', tabId),
    todo_lists: tabNodes('todo_nodes', `id, name, description,
      (SELECT COUNT(*) FROM todo_node_items i WHERE i.list_id = todo_nodes.id AND i.status != 'done') AS open_items`, tabId),
    triggers: tabNodes('triggers', 'id, name, kind, enabled, fire_count', tabId),
    scheduled_agents: tabNodes('scheduled_agents', `id, name, description, schedule_kind, enabled, next_run_at,
      (SELECT r.status || ' at ' || r.started_at FROM scheduled_agent_runs r WHERE r.agent_id = scheduled_agents.id ORDER BY r.started_at DESC LIMIT 1) AS last_run,
      (SELECT substr(r.output, 1, 400) FROM scheduled_agent_runs r WHERE r.agent_id = scheduled_agents.id AND r.output IS NOT NULL ORDER BY r.started_at DESC LIMIT 1) AS last_report`, tabId),
    tip: 'Use find_sessions (GET /api/agent/captain/search?q=) to find who talked about a topic, then read_session for the details.',
  };
}

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'or', 'the', 'of', 'to', 'in', 'on', 'for', 'with', 'about', 'is', 'are', 'was', 'what', 'which',
  'who', 'whom', 'how', 'does', 'do', 'did', 'any', 'some', 'session', 'sessions', 'know', 'knows', 'knew', 'talk',
  'talked', 'mention', 'mentioned', 'worked', 'work', 'me', 'my', 'it', 'this', 'that', 'there',
]);

/** The words worth searching for in a question. */
export function searchTerms(query: string): string[] {
  const words = query.toLowerCase().split(/[^\p{L}\p{N}_.\-/#]+/u).map((word) => word.replace(/^[.\-/#]+|[.\-/#]+$/g, ''));
  const terms = [...new Set(words.filter((word) => word.length >= 2 && !STOP_WORDS.has(word)))].slice(0, 8);
  const whole = query.trim().toLowerCase();
  return terms.length > 0 ? terms : whole ? [whole] : [];
}

function countIn(text: string, term: string): number {
  let count = 0;
  for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + term.length)) count += 1;
  return count;
}

/** Ranks the sessions and documents in the tab by how much they talk about the query. */
export function searchSpace(tabId: string, query: string, limit = 8) {
  const terms = searchTerms(query);
  if (terms.length === 0) throw new CaptainError('Say what to look for: q is empty.');
  const results: Array<Record<string, unknown> & { score: number }> = [];
  let skipped = 0;
  for (const row of crew(tabId)) {
    if (isPrivate(row)) { skipped += 1; continue; }
    const name = row.name.toLowerCase();
    if (row.kind === 'document') {
      const content = getDocument(row.id).content;
      const lower = content.toLowerCase();
      const found = terms.filter((term) => lower.includes(term) || name.includes(term));
      if (found.length === 0) continue;
      const hits = found.reduce((sum, term) => sum + countIn(lower, term), 0);
      const first = found.find((term) => lower.includes(term));
      const at = first ? lower.indexOf(first) : 0;
      results.push({
        kind: 'document', id: row.id, name: row.name, matched_terms: found, mentions: hits,
        snippet: clip(content.slice(Math.max(0, at - 140)).replace(/\s+/g, ' ').trim(), 320),
        score: found.length * 100 + Math.min(hits, 99),
      });
      continue;
    }
    const session = getSession(row.id);
    const copilotId = session?.copilot_session_id ?? null;
    const summary = summaryOf(copilotId);
    const about = `${name}\n${summary.toLowerCase()}`;
    const turns = copilotId ? searchCopilotSessionTurns(copilotId, terms) : null;
    const found = terms.filter((term) => about.includes(term) || (turns?.hits[term] ?? 0) > 0);
    if (found.length === 0) continue;
    const turnHits = Object.values(turns?.hits ?? {}).reduce((sum, value) => sum + value, 0);
    const inSummary = terms.filter((term) => about.includes(term)).length;
    results.push({
      kind: 'session', id: row.id, name: row.name, status: session?.status ?? 'idle',
      matched_terms: found, turns_mentioning: turns?.hits ?? {},
      summary: clip(summary, 400),
      matches: turns?.matches ?? [],
      score: found.length * 100 + inSummary * 20 + Math.min(turnHits, 99),
    });
  }
  results.sort((a, b) => b.score - a.score);
  return {
    query, terms,
    results: results.slice(0, Math.max(1, Math.min(limit, 25))),
    total: results.length,
    ...(skipped > 0 ? { private_skipped: skipped, note: `${skipped} private node(s) inside boundary containers were not searched.` } : {}),
  };
}

function findCrew(tabId: string, ref: string): CrewRow {
  const wanted = ref.trim();
  if (!wanted) throw new CaptainError('Say which session or document to read.');
  const rows = crew(tabId);
  const row = rows.find((candidate) => candidate.id === wanted)
    ?? rows.find((candidate) => candidate.name.toLowerCase() === wanted.toLowerCase())
    ?? (wanted.length >= 6 ? rows.find((candidate) => candidate.id.startsWith(wanted)) : undefined);
  if (!row) throw new CaptainError(`No session or document called "${wanted}" in this project. Use space_overview to see the names.`, 404);
  if (isPrivate(row)) throw new CaptainError(`"${row.name}" is private: ${PRIVATE_NOTE}`, 403);
  return row;
}

/** A document's text, or a page of a session's conversation (newest first page by default). */
export function readCrew(tabId: string, ref: string, options: { limit?: number; before?: number } = {}) {
  const row = findCrew(tabId, ref);
  if (row.kind === 'document') {
    const document = getDocument(row.id);
    return { kind: 'document', id: row.id, name: row.name, version: document.version, content: document.content };
  }
  const card = sessionCard(row, 6000);
  const copilotId = getSession(row.id)?.copilot_session_id ?? null;
  if (!copilotId) return { kind: 'session', ...card, turns: [], note: 'This session has no conversation yet.' };
  const limit = Math.max(1, Math.min(Math.floor(options.limit ?? 15), 60));
  const before = options.before !== undefined && Number.isFinite(options.before) ? Math.floor(options.before) - 1 : null;
  const turns = getCopilotSessionTurns(copilotId, limit, before, true).map((turn) => ({
    turn_index: turn.turn_index,
    timestamp: turn.timestamp,
    user: clip(turn.user_message ?? '', 4000),
    assistant: clip(turn.assistant_response ?? '', 6000),
  }));
  const oldest = turns[0]?.turn_index;
  return {
    kind: 'session',
    ...card,
    total_turns: getCopilotSessionTurnCount(copilotId),
    turns,
    older: oldest !== undefined && oldest > 0 ? { before: oldest, hint: `Pass before=${oldest} for earlier turns.` } : null,
  };
}

// ---------------------------------------------------------------------------
// MCP tools for the captain
// ---------------------------------------------------------------------------

export const CAPTAIN_TOOLS = [
  {
    name: 'space_overview',
    description: 'Everything in your AI Space project: each session with a short summary, documents, links, containers, group chats, queues, databases, functions, triggers and scheduled agents. Start here.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'find_sessions',
    description: 'Find which sessions and documents in the project talked about a topic. Searches names, summaries and the full conversations; returns the best matches with snippets.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Words to look for, e.g. "release pipeline postgres".' },
        limit: { type: 'number', description: 'How many results (default 8, at most 25).' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_session',
    description: 'Read one session\'s conversation (newest turns first page) or a document\'s full text, by id or name.',
    inputSchema: {
      type: 'object',
      properties: {
        session: { type: 'string', description: 'Session or document id or exact name.' },
        limit: { type: 'number', description: 'Turns per page (default 15, at most 60).' },
        before: { type: 'number', description: 'Only turns before this turn index, to page back.' },
      },
      required: ['session'],
      additionalProperties: false,
    },
  },
  {
    name: 'space_log',
    description: 'The project\'s log: what happened, newest first. Who created, deleted, renamed, moved or linked what, scheduled runs, failures, messages, triggers and queues. Use it for "what happened", "what changed", "what failed" or "when" questions.',
    inputSchema: {
      type: 'object',
      properties: {
        level: { type: 'string', enum: ['all', 'important', 'errors'], description: 'important (default) skips status changes and other details; errors shows only failures.' },
        type: { type: 'string', enum: ['changes', 'sessions', 'runs', 'messages', 'nodes'], description: 'Only one kind of entry.' },
        q: { type: 'string', description: 'Words that must appear in the entry.' },
        session: { type: 'string', description: 'Only entries about this session or node id.' },
        before: { type: 'string', description: 'Only entries before this time (the "next" value of the last page).' },
        limit: { type: 'number', description: 'How many entries (default 40, at most 200).' },
      },
      additionalProperties: false,
    },
  },
];

/** The log for the captain: important entries by default, private sessions left out. */
export function captainLog(tabId: string, args: Record<string, unknown>) {
  const query = parseSpaceLogQuery({ level: 'important', ...Object.fromEntries(Object.entries(args).map(([key, value]) => [key, value === undefined ? value : String(value)])) });
  const page = readSpaceLog(tabId, { ...query, limit: Math.min(query.limit ?? 40, 200), hidePrivate: true });
  return {
    entries: page.entries.map((entry) => ({
      at: entry.at, level: entry.level, type: entry.category, who: entry.actor.name, what: entry.summary,
      ...(entry.detail ? { detail: entry.detail } : {}), ...(entry.node_id ? { node_id: entry.node_id } : {}),
    })),
    next: page.next,
  };
}

/** Runs a captain tool; undefined when the tool is not a captain tool. */
export function callCaptainTool(sessionId: string, name: string, args: Record<string, unknown>): unknown | undefined {
  if (!CAPTAIN_TOOLS.some((tool) => tool.name === name)) return undefined;
  const tabId = captainTabId(sessionId);
  if (!tabId) throw new CaptainError('Only a project captain can use this tool.', 403);
  if (name === 'space_overview') return spaceOverview(tabId);
  if (name === 'find_sessions') return searchSpace(tabId, String(args.query ?? ''), typeof args.limit === 'number' ? args.limit : 8);
  if (name === 'space_log') return captainLog(tabId, args);
  return readCrew(tabId, String(args.session ?? ''), {
    limit: typeof args.limit === 'number' ? args.limit : undefined,
    before: typeof args.before === 'number' ? args.before : undefined,
  });
}

// ---------------------------------------------------------------------------
// HTTP (agent token)
// ---------------------------------------------------------------------------

function handle(fn: (req: Request, res: Response) => unknown) {
  return (req: Request, res: Response, next: NextFunction) => {
    try {
      fn(req, res);
    } catch (error) {
      if (error instanceof CaptainError) res.status(error.status).json({ error: error.message });
      else next(error);
    }
  };
}

const numberQuery = (value: unknown): number | undefined => {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

export function agentCaptainRouter(requireAgent: (req: Request, res: Response) => SessionWithAgents | null) {
  const router = Router();
  router.use((req, res, next) => {
    const session = requireAgent(req, res);
    if (!session) return;
    const tabId = captainTabId(session.id);
    if (!tabId) return res.status(403).json({ error: 'Only the captain of a project can read the whole space.' });
    res.locals.captainTabId = tabId;
    next();
  });
  const tab = (res: Response): string => res.locals.captainTabId;
  router.get('/space', handle((_req, res) => res.json(spaceOverview(tab(res)))));
  router.get('/log', handle((req, res) => res.json(captainLog(tab(res), req.query as Record<string, unknown>))));
  router.get('/search', handle((req, res) => res.json(searchSpace(tab(res), String(req.query.q ?? ''), numberQuery(req.query.limit) ?? 8))));
  router.get('/sessions/:ref', handle((req, res) => res.json(readCrew(tab(res), String(req.params.ref), {
    limit: numberQuery(req.query.limit), before: numberQuery(req.query.before),
  }))));
  return router;
}

// ---------------------------------------------------------------------------
// Answering in the panel: the captain runs headless and its answer shows in
// the map's Captain panel, so no terminal window has to open.
// ---------------------------------------------------------------------------

export interface CaptainTurn {
  id: string;
  question: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  answer: string | null;
  error: string | null;
  steps: string[];
  created_at: string;
  completed_at: string | null;
}

interface CaptainTurnRow extends Omit<CaptainTurn, 'steps'> { steps_json: string }

export interface CaptainRunHooks {
  execute: (run: {
    sessionId: string; args: string[]; cwd: string; signal: AbortSignal;
    onActivity: (text: string) => void; onSession: (copilotSessionId: string) => void;
  }) => Promise<string>;
  buildArgs: (session: SessionWithAgents, prompt: string, copilotSessionId: string) => string[];
  cwd: (sessionId: string) => string;
  /** Why the captain's conversation is in use elsewhere (an open terminal, a message delivery), or null. */
  busy: (session: SessionWithAgents) => string | null;
  findCopilotSession: (session: SessionWithAgents) => string | null;
  bindCopilotSession: (sessionId: string, copilotSessionId: string) => void;
  onChange: (sessionId: string) => void;
}

const MAX_STEPS = 40;
const SHOWN_TURNS = 30;
let runHooks: CaptainRunHooks | null = null;
const running = new Map<string, AbortController>();

export function configureCaptainRuns(hooks: CaptainRunHooks | null): void { runHooks = hooks; }

const isoNow = () => new Date().toISOString();

function toTurn(row: CaptainTurnRow): CaptainTurn {
  let steps: string[] = [];
  try { const parsed = JSON.parse(row.steps_json); if (Array.isArray(parsed)) steps = parsed.map(String); } catch { /* keep empty */ }
  const { steps_json: _steps, ...rest } = row;
  return { ...rest, steps };
}

/** True while the captain is answering a question from the panel. */
export function isCaptainAnswering(sessionId: string): boolean {
  return !!getDb().prepare("SELECT 1 FROM captain_turns WHERE session_id = ? AND status = 'running' LIMIT 1").get(sessionId);
}

/** The latest panel questions and answers, oldest first. */
export function listCaptainTurns(sessionId: string, limit = SHOWN_TURNS): CaptainTurn[] {
  const rows = getDb().prepare(
    'SELECT * FROM captain_turns WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?'
  ).all(sessionId, limit) as CaptainTurnRow[];
  return rows.reverse().map(toTurn);
}

export function captainPrompt(question: string): string {
  return [
    '[AI Space captain panel] The user asks you this from the Captain panel on the map.',
    'Answer from your captain tools (space_overview, find_sessions, read_session, space_log). Your last message is shown in a small chat panel:',
    'keep it short Markdown, name sessions by their name, and say when you are not sure.',
    '',
    'Question:',
    question,
  ].join('\n');
}

function finishTurn(turnId: string, sessionId: string, outcome: { answer?: string; error?: string; cancelled?: boolean }): void {
  running.delete(turnId);
  const status = outcome.cancelled ? 'cancelled' : outcome.error ? 'failed' : 'completed';
  getDb().prepare(`
    UPDATE captain_turns SET status = ?, answer = ?, error = ?, completed_at = ? WHERE id = ? AND status = 'running'
  `).run(status, outcome.answer?.slice(0, 64 * 1024) ?? null, outcome.error?.slice(0, 2000) ?? null, isoNow(), turnId);
  runHooks?.onChange(sessionId);
}

/** Starts the captain on a question; its answer lands in captain_turns. */
export function askCaptainInPanel(session: SessionWithAgents, question: string): CaptainTurn {
  const hooks = runHooks;
  if (!hooks) throw new CaptainError('The captain cannot answer right now.', 503);
  if (!captainTabId(session.id)) throw new CaptainError('This session is not a captain.', 400);
  if (isCaptainAnswering(session.id)) throw new CaptainError('The captain is still answering. Wait, or stop it first.', 409);
  const busy = hooks.busy(session);
  if (busy) throw new CaptainError(`The captain cannot answer here now: ${busy}`, 409);

  const turnId = randomUUID();
  getDb().prepare(`
    INSERT INTO captain_turns (id, session_id, question, status, created_at) VALUES (?, ?, ?, 'running', ?)
  `).run(turnId, session.id, question, isoNow());
  const controller = new AbortController();
  running.set(turnId, controller);
  hooks.onChange(session.id);

  const steps: string[] = [];
  const saveSteps = getDb().prepare("UPDATE captain_turns SET steps_json = ? WHERE id = ? AND status = 'running'");
  let copilotSessionId = session.copilot_session_id;
  let fresh = false;
  let bound = false;
  try {
    if (!copilotSessionId) copilotSessionId = hooks.findCopilotSession(session);
    if (!copilotSessionId) { copilotSessionId = randomUUID(); fresh = true; }
    const conversation = copilotSessionId;
    const bind = (id: string) => {
      if (!fresh || bound || id !== conversation) return;
      bound = true;
      hooks.bindCopilotSession(session.id, id);
    };
    hooks.execute({
      sessionId: session.id,
      args: hooks.buildArgs(session, captainPrompt(question), conversation),
      cwd: hooks.cwd(session.id),
      signal: controller.signal,
      onActivity: (text) => {
        if (steps.length >= MAX_STEPS) return;
        steps.push(text);
        saveSteps.run(JSON.stringify(steps), turnId);
        hooks.onChange(session.id);
      },
      onSession: bind,
    }).then(
      (answer) => { bind(conversation); finishTurn(turnId, session.id, { answer }); },
      (error) => finishTurn(turnId, session.id, controller.signal.aborted
        ? { error: 'Stopped by you.', cancelled: true }
        : { error: error instanceof Error ? error.message : String(error) }),
    );
  } catch (error) {
    finishTurn(turnId, session.id, { error: error instanceof Error ? error.message : String(error) });
  }
  const row = getDb().prepare('SELECT * FROM captain_turns WHERE id = ?').get(turnId) as CaptainTurnRow;
  return toTurn(row);
}

/** Stops the captain's current answer. Returns whether one was running. */
export function stopCaptain(sessionId: string): boolean {
  const rows = getDb().prepare("SELECT id FROM captain_turns WHERE session_id = ? AND status = 'running'").all(sessionId) as { id: string }[];
  for (const { id } of rows) {
    const controller = running.get(id);
    if (controller) controller.abort();
    else finishTurn(id, sessionId, { error: 'Stopped by you.', cancelled: true });
  }
  return rows.length > 0;
}

/** Clears the panel history. The captain's own conversation keeps its memory. */
export function clearCaptainTurns(sessionId: string): void {
  if (isCaptainAnswering(sessionId)) throw new CaptainError('Wait for the captain to finish, or stop it first.', 409);
  getDb().prepare('DELETE FROM captain_turns WHERE session_id = ?').run(sessionId);
}

/** Answers that were running when AI Space stopped can never finish. */
export function recoverCaptainTurns(): number {
  return getDb().prepare(`
    UPDATE captain_turns SET status = 'failed', error = 'AI Space restarted while the captain was answering. Ask again.', completed_at = ?
    WHERE status = 'running'
  `).run(isoNow()).changes;
}
