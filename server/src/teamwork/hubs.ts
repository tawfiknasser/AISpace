import { Router, type Request, type Response, type NextFunction } from 'express';
import { recordGraphEvent, type GraphEvent } from '../agents/graph-events';
import { randomUUID } from 'crypto';
import { getDb } from '../db/db';
import { pickTeamColor } from './teamColors';
import { getSession, getSessionByToken, hasManagedTerminalRuntime, type SessionWithAgents } from '../nodes/sessions/sessions';
import { canSessionsRelate } from '../relationships/context';
import { cardStyleValue } from '../nodes/node-style';
import {
  MAX_MESSAGE_LENGTH, cancelSessionDelivery, isMessageDeliveryRunning, messagingChanged, wakeBlocker, scheduleMessagePump, separated, sessionPresence, setHubProvider,
  type MessageRow,
} from './messaging';

/**
 * Message hubs: a group chat node for sessions. A post becomes one
 * session_messages row per recipient (hub_id set), so the normal delivery
 * wakes idle members and listeners hear it. The hub adds what a group needs
 * so it does not loop, clash or repeat itself:
 * - rounds: a reply to a round-N post is round N+1; past max_rounds the hub pauses
 * - limits on agent posts and minutes per stretch; only the user resets them
 * - silence is a pass; nothing new to say means the chat goes quiet and stops
 * - a task board with claims, dependencies and file areas
 * - only the lead (or the user) pins decisions and ends the chat
 */

export class HubError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export type HubStatus = 'open' | 'paused' | 'closed';
type PostKind = 'message' | 'system' | 'pass' | 'decision' | 'done';
type TaskStatus = 'open' | 'claimed' | 'done';

interface HubRow {
  id: string;
  tab_id: string | null;
  name: string;
  goal: string;
  position_x: number;
  position_y: number;
  status: HubStatus;
  pause_reason: string | null;
  lead_session_id: string | null;
  max_rounds: number;
  max_messages: number;
  max_minutes: number;
  budget_started_at: string;
  summary_document_id: string | null;
  created_by_session_id: string | null;
  created_at: string;
  updated_at: string;
  is_team: number;
  require_plan: number;
  check_command: string | null;
  project_dir: string | null;
  idle_notice_at: string | null;
  color: string | null;
  card_size: string | null;
  card_color: string | null;
}

type MemberState = 'active' | 'shutdown_requested' | 'stopped';
interface MemberRow { hub_id: string; session_id: string; muted: number; done_vote: number; joined_at: string; role: string; instructions: string; state: MemberState }
type PlanStatus = 'submitted' | 'approved' | 'rejected';

interface PostRow {
  id: string;
  hub_id: string;
  author_session_id: string | null;
  author_name: string;
  kind: PostKind;
  body: string;
  to_json: string | null;
  round: number;
  created_at: string;
}

interface TaskRow {
  id: string;
  hub_id: string;
  title: string;
  detail: string;
  status: TaskStatus;
  owner_session_id: string | null;
  depends_on_json: string;
  areas_json: string;
  result: string | null;
  created_by_session_id: string | null;
  lease_until: string | null;
  created_at: string;
  updated_at: string;
  plan: string | null;
  plan_status: PlanStatus | null;
  plan_feedback: string | null;
}

interface DecisionRow { id: string; hub_id: string; text: string; by_session_id: string | null; by_name: string; created_at: string }

export interface HubHooks {
  /** Where an agent-created hub goes on the canvas. */
  positionBeside: (session: SessionWithAgents) => { posX: number; posY: number };
  /** Write the closing summary as a document node; returns its id. */
  createSummaryDocument: (hub: { name: string; tabId: string | null; posX: number; posY: number; content: string }) => string | null;
  /** Agent teams: make a new teammate session in the team's project; returns its id. */
  spawnTeammate?: (hub: { id: string; tabId: string | null; projectDir: string | null; posX: number; posY: number; leadSessionId: string }, name: string, model?: unknown) => string;
  /** Agent teams: run the quality check before a task counts as done. */
  runCheck?: (command: string, cwd: string | null, sessionId: string) => Promise<{ ok: boolean; output: string }>;
}

export const HUB_DEFAULTS = { maxRounds: 8, maxMessages: 50, maxMinutes: 60 };
/** Teams run longer than a chat: more rounds, posts and time before they pause. */
export const TEAM_DEFAULTS = { maxRounds: 30, maxMessages: 200, maxMinutes: 240 };
export const MAX_TEAMMATES = 8;
const LEASE_MINUTES = 60;
const POST_RATE_LIMIT = 20;
const POST_RATE_WINDOW_MINUTES = 10;
const DUPLICATE_WINDOW = 10;
const BOARD_POSTS = 150;
/** Posts sent with a hub to the app; older ones load a page at a time. */
/** A member's role is one line everyone sees; its instructions are longer and only it reads them. */
export const MAX_ROLE = 400;
export const MAX_INSTRUCTIONS = 4000;
export const HUB_PAGE_POSTS = 40;
const MAX_PAGE_POSTS = 100;
const SWEEP_MS = 30_000;

let hooks: HubHooks | null = null;
let sweepTimer: ReturnType<typeof setInterval> | null = null;

const now = () => new Date().toISOString();
const db = () => getDb();
const parseList = (json: string | null): string[] => {
  try { const value = JSON.parse(json ?? '[]'); return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []; } catch { return []; }
};

function changed(): void { messagingChanged(); }

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

function hubRow(id: string): HubRow | null {
  return (db().prepare('SELECT * FROM message_hubs WHERE id = ?').get(id) as HubRow | undefined) ?? null;
}

function requireHub(id: string): HubRow {
  const hub = hubRow(id);
  if (!hub) throw new HubError('Hub not found.', 404);
  return hub;
}

function membersOf(hubId: string): MemberRow[] {
  return db().prepare('SELECT * FROM hub_members WHERE hub_id = ? ORDER BY joined_at').all(hubId) as MemberRow[];
}

function memberRow(hubId: string, sessionId: string): MemberRow | null {
  return (db().prepare('SELECT * FROM hub_members WHERE hub_id = ? AND session_id = ?').get(hubId, sessionId) as MemberRow | undefined) ?? null;
}

function taskRow(hubId: string, id: string): TaskRow {
  const task = db().prepare('SELECT * FROM hub_tasks WHERE hub_id = ? AND id = ?').get(hubId, id) as TaskRow | undefined;
  if (!task) throw new HubError('Task not found.', 404);
  return task;
}

const nameOf = (id: string | null) => (id ? getSession(id)?.name ?? 'Deleted session' : 'You');

/** The lead, when it is still a member. */
/** Dependencies that still exist and are not done. Deleted ones no longer block. */
function unfinishedDependencies(hubId: string, ids: string[]): TaskRow[] {
  return ids
    .map((id) => db().prepare('SELECT * FROM hub_tasks WHERE hub_id = ? AND id = ?').get(hubId, id) as TaskRow | undefined)
    .filter((dep): dep is TaskRow => !!dep && dep.status !== 'done');
}

function leadOf(hub: HubRow): string | null {
  return hub.lead_session_id && memberRow(hub.id, hub.lead_session_id) ? hub.lead_session_id : null;
}

function isBusy(sessionId: string): boolean {
  const session = getSession(sessionId);
  if (!session) return false;
  return isMessageDeliveryRunning(sessionId) || session.status !== 'idle' || hasManagedTerminalRuntime(session);
}

/** Highest round posted since the user last reset the budget. */
function currentRound(hub: HubRow): number {
  const row = db().prepare(
    "SELECT MAX(round) AS round FROM hub_posts WHERE hub_id = ? AND kind IN ('message', 'system') AND created_at >= ?"
  ).get(hub.id, hub.budget_started_at) as { round: number | null };
  return row.round ?? 0;
}

function agentPostsInBudget(hub: HubRow): number {
  const row = db().prepare(
    "SELECT COUNT(*) AS count FROM hub_posts WHERE hub_id = ? AND kind IN ('message', 'system') AND author_session_id IS NOT NULL AND created_at >= ?"
  ).get(hub.id, hub.budget_started_at) as { count: number };
  return row.count;
}

/** The first member a boundary now separates this session from, if any. */
function cutOffFrom(hubId: string, sessionId: string): string | null {
  for (const member of membersOf(hubId)) {
    if (member.session_id === sessionId) continue;
    if (!canSessionsRelate(member.session_id, sessionId) || separated(member.session_id, sessionId)) return nameOf(member.session_id);
  }
  return null;
}

/** A teammate that shut down stays on the board but no longer takes part. */
function requireWorking(hubId: string, sessionId: string): void {
  if (memberRow(hubId, sessionId)?.state === 'stopped') throw new HubError('You were shut down in this team. Ask the user to reopen it.', 409);
}

function requireNotCutOff(hubId: string, sessionId: string): void {
  const other = cutOffFrom(hubId, sessionId);
  if (other) {
    throw new HubError(`A boundary now separates you from "${other}", so you cannot use this group chat. Ask the user to remove you or the boundary.`, 403);
  }
}

/**
 * Something an agent does in the hub that wakes others counts like a post:
 * it is rate-limited, takes the next round and uses the agent-post budget.
 */
function agentTurn(hub: HubRow, authorId: string): number {
  const recentPosts = db().prepare(
    'SELECT COUNT(*) AS count FROM hub_posts WHERE hub_id = ? AND author_session_id = ? AND created_at >= ?'
  ).get(hub.id, authorId, new Date(Date.now() - POST_RATE_WINDOW_MINUTES * 60_000).toISOString()) as { count: number };
  if (recentPosts.count >= POST_RATE_LIMIT) {
    throw new HubError(`Rate limit: at most ${POST_RATE_LIMIT} posts per ${POST_RATE_WINDOW_MINUTES} minutes in a hub.`, 429);
  }
  const received = db().prepare(
    // Only copies the member was actually given count; held or queued ones it has not seen yet.
    "SELECT MAX(hop) AS hop FROM session_messages WHERE hub_id = ? AND to_session_id = ? AND created_at >= ? AND status IN ('delivered', 'read', 'answered')"
  ).get(hub.id, authorId, hub.budget_started_at) as { hop: number | null };
  return (received.hop ?? 0) + 1;
}

/** Pause the hub when an agent's turn went past a limit. */
function enforceLimits(hubId: string, round: number): void {
  const current = hubRow(hubId);
  if (!current || current.status !== 'open') return;
  const elapsed = (Date.now() - Date.parse(current.budget_started_at)) / 60_000;
  if (round > current.max_rounds) pauseHub(current, `Limit reached: ${current.max_rounds} rounds of replies.`);
  else if (agentPostsInBudget(current) > current.max_messages) pauseHub(current, `Limit reached: ${current.max_messages} agent posts.`);
  else if (elapsed > current.max_minutes) pauseHub(current, `Limit reached: ${current.max_minutes} minutes.`);
}

/** Copies still waiting to be read or being read: the chat is talking. */
function activeCopies(hubId: string): number {
  const row = db().prepare(
    "SELECT COUNT(*) AS count FROM session_messages WHERE hub_id = ? AND status IN ('queued', 'delivered')"
  ).get(hubId) as { count: number };
  return row.count;
}

/** Someone is reading the chat now, or is about to be woken for it. */
function isTalking(hubId: string): boolean {
  if (db().prepare("SELECT 1 FROM session_messages WHERE hub_id = ? AND status = 'delivered' LIMIT 1").get(hubId)) return true;
  const waiting = db().prepare("SELECT DISTINCT to_session_id AS id FROM session_messages WHERE hub_id = ? AND status = 'queued'").all(hubId) as { id: string }[];
  return waiting.some(({ id }) => { const session = getSession(id); return !!session && wakeBlocker(session) === null; });
}

function heldCopies(hubId: string): number {
  return (db().prepare("SELECT COUNT(*) AS count FROM session_messages WHERE hub_id = ? AND status = 'held'").get(hubId) as { count: number }).count;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

function publicPost(row: PostRow) {
  return {
    id: row.id, hub_id: row.hub_id, author_session_id: row.author_session_id, author_name: row.author_name,
    kind: row.kind, body: row.body, to: row.to_json ? parseList(row.to_json) : null, round: row.round, created_at: row.created_at,
  };
}

function publicTask(row: TaskRow) {
  return {
    id: row.id, hub_id: row.hub_id, title: row.title, detail: row.detail, status: row.status,
    owner_session_id: row.owner_session_id, owner_name: row.owner_session_id ? nameOf(row.owner_session_id) : null,
    depends_on: parseList(row.depends_on_json), areas: parseList(row.areas_json), result: row.result,
    created_by_session_id: row.created_by_session_id, lease_until: row.lease_until,
    plan: row.plan, plan_status: row.plan_status, plan_feedback: row.plan_feedback,
    created_at: row.created_at, updated_at: row.updated_at,
  };
}

export function hubView(hub: HubRow, detail = true, postLimit = HUB_PAGE_POSTS) {
  const members = membersOf(hub.id).map((member) => {
    const session = getSession(member.session_id);
    return {
      session_id: member.session_id, name: session?.name ?? 'Deleted session', muted: member.muted === 1,
      done_vote: member.done_vote === 1, busy: isBusy(member.session_id), joined_at: member.joined_at,
      role: member.role, instructions: member.instructions ?? '', state: member.state,
    };
  });
  const tasks = (db().prepare('SELECT * FROM hub_tasks WHERE hub_id = ? ORDER BY created_at').all(hub.id) as TaskRow[]).map(publicTask);
  const decisions = db().prepare('SELECT * FROM hub_decisions WHERE hub_id = ? ORDER BY created_at').all(hub.id) as DecisionRow[];
  const counts = db().prepare("SELECT COUNT(*) AS count, MAX(created_at) AS last FROM hub_posts WHERE hub_id = ? AND kind != 'pass'")
    .get(hub.id) as { count: number; last: string | null };
  const active = activeCopies(hub.id);
  const view = {
    id: hub.id, tab_id: hub.tab_id, name: hub.name, goal: hub.goal,
    position_x: hub.position_x, position_y: hub.position_y,
    status: hub.status, pause_reason: hub.pause_reason,
    activity: hub.status === 'open' ? (isTalking(hub.id) ? 'talking' : 'quiet') : hub.status,
    lead_session_id: leadOf(hub),
    max_rounds: hub.max_rounds, max_messages: hub.max_messages, max_minutes: hub.max_minutes,
    budget_started_at: hub.budget_started_at,
    round: currentRound(hub), agent_posts: agentPostsInBudget(hub),
    waiting: active, held: heldCopies(hub.id),
    summary_document_id: hub.summary_document_id,
    is_team: hub.is_team === 1, require_plan: hub.require_plan === 1, color: hub.color,
    card_size: hub.card_size ?? null, card_color: hub.card_color ?? null,
    check_command: hub.check_command, project_dir: hub.project_dir,
    created_by_session_id: hub.created_by_session_id,
    created_at: hub.created_at, updated_at: hub.updated_at,
    members, tasks, decisions,
    post_count: counts.count, last_post_at: counts.last,
  };
  if (!detail) return { ...view, posts: [] as ReturnType<typeof publicPost>[], has_older_posts: false };
  const rows = db().prepare(
    'SELECT * FROM hub_posts WHERE hub_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?'
  ).all(hub.id, postLimit + 1) as PostRow[];
  return { ...view, posts: rows.slice(0, postLimit).reverse().map(publicPost), has_older_posts: rows.length > postLimit };
}

/** One page of a hub's chat, oldest first: the newest posts, or those just before the post `before`. */
export function hubPostsPage(hubId: string, options: { before?: unknown; limit?: unknown } = {}) {
  requireHub(hubId);
  const limit = options.limit === undefined || options.limit === '' ? HUB_PAGE_POSTS : Number(options.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_POSTS) {
    throw new HubError(`limit must be a whole number from 1 to ${MAX_PAGE_POSTS}.`);
  }
  let rows: PostRow[];
  if (options.before === undefined || options.before === '') {
    rows = db().prepare('SELECT * FROM hub_posts WHERE hub_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(hubId, limit + 1) as PostRow[];
  } else {
    if (typeof options.before !== 'string') throw new HubError('before must be a post id.');
    const anchor = db().prepare('SELECT created_at, rowid AS seq FROM hub_posts WHERE id = ? AND hub_id = ?')
      .get(options.before, hubId) as { created_at: string; seq: number } | undefined;
    if (!anchor) throw new HubError('That post is not in this group chat.', 404);
    rows = db().prepare(
      `SELECT * FROM hub_posts WHERE hub_id = ? AND (created_at < ? OR (created_at = ? AND rowid < ?))
       ORDER BY created_at DESC, rowid DESC LIMIT ?`
    ).all(hubId, anchor.created_at, anchor.created_at, anchor.seq, limit + 1) as PostRow[];
  }
  return { posts: rows.slice(0, limit).reverse().map(publicPost), has_more: rows.length > limit };
}

export type HubView = ReturnType<typeof hubView>;

export function listHubs(): HubView[] {
  return (db().prepare('SELECT * FROM message_hubs ORDER BY created_at').all() as HubRow[]).map((hub) => hubView(hub));
}

/** The group chats a session belongs to, briefly, for its cognition graph. */
/** Project folders of open teams that work on the same remote machine as this session. */
export function teamFoldersForSession(sessionId: string): string[] {
  const rows = db().prepare(`
    SELECT DISTINCT h.project_dir FROM message_hubs h
    JOIN hub_members m ON m.hub_id = h.id
    JOIN sessions me ON me.id = m.session_id
    JOIN sessions lead ON lead.id = h.lead_session_id
    WHERE m.session_id = ? AND h.is_team = 1 AND h.status != 'closed' AND h.project_dir IS NOT NULL
      AND me.machine_id IS NOT NULL AND lead.machine_id = me.machine_id
  `).all(sessionId) as Array<{ project_dir: string }>;
  return rows.map((row) => row.project_dir);
}

export function hubsForSession(sessionId: string): Array<{ id: string; name: string; status: string; is_team: boolean; lead_session_id: string | null; you_are_lead: boolean; members: Array<{ session_id: string; name: string; role: string }> }> {
  const rows = db().prepare(
    'SELECT h.* FROM message_hubs h JOIN hub_members m ON m.hub_id = h.id WHERE m.session_id = ? ORDER BY h.created_at'
  ).all(sessionId) as HubRow[];
  return rows.map((hub) => {
    const view = hubView(hub, false);
    return {
      id: view.id, name: view.name, status: view.status, is_team: view.is_team, lead_session_id: view.lead_session_id,
      you_are_lead: view.lead_session_id === sessionId,
      members: view.members.map((member) => ({ session_id: member.session_id, name: member.name, role: member.role })),
    };
  });
}

export function getHub(id: string): HubView {
  return hubView(requireHub(id));
}

// ---------------------------------------------------------------------------
// Hubs and members
// ---------------------------------------------------------------------------

function text(value: unknown, label: string, max: number, required = true): string {
  if (value === undefined || value === null) {
    if (required) throw new HubError(`${label} is required.`);
    return '';
  }
  if (typeof value !== 'string') throw new HubError(`${label} must be text.`);
  const trimmed = value.trim();
  if (required && !trimmed) throw new HubError(`${label} is required.`);
  if (trimmed.length > max) throw new HubError(`${label} can be at most ${max} characters.`, 413);
  return trimmed;
}

function limit(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new HubError(`${label} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

function touch(hubId: string, extra = ''): void {
  db().prepare(`UPDATE message_hubs SET updated_at = ?${extra} WHERE id = ?`).run(now(), hubId);
}

export function createHub(input: {
  name: unknown; goal?: unknown; tabId?: unknown; posX?: unknown; posY?: unknown;
  createdBySessionId?: string | null; maxRounds?: unknown; maxMessages?: unknown; maxMinutes?: unknown;
  team?: { requirePlan: boolean; checkCommand: string | null; projectDir: string | null };
}): HubRow {
  const name = text(input.name, 'Name', 120);
  const goal = text(input.goal, 'Goal', 4000, false);
  let tabId: string | null = null;
  if (input.tabId !== undefined && input.tabId !== null) {
    if (typeof input.tabId !== 'string' || !db().prepare('SELECT 1 FROM tabs WHERE id = ?').get(input.tabId)) {
      throw new HubError('Choose an existing project.');
    }
    tabId = input.tabId;
  }
  const position = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  const id = randomUUID();
  const timestamp = now();
  const defaults = input.team ? TEAM_DEFAULTS : HUB_DEFAULTS;
  db().prepare(`
    INSERT INTO message_hubs (id, tab_id, name, goal, position_x, position_y, max_rounds, max_messages, max_minutes,
      budget_started_at, created_by_session_id, created_at, updated_at, is_team, require_plan, check_command, project_dir, color)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, tabId, name, goal, position(input.posX), position(input.posY),
    input.maxRounds === undefined ? defaults.maxRounds : limit(input.maxRounds, 'Max rounds', 1, 50),
    input.maxMessages === undefined ? defaults.maxMessages : limit(input.maxMessages, 'Max messages', 1, 500),
    input.maxMinutes === undefined ? defaults.maxMinutes : limit(input.maxMinutes, 'Max minutes', 1, 24 * 60),
    timestamp, input.createdBySessionId ?? null, timestamp, timestamp,
    input.team ? 1 : 0, input.team?.requirePlan ? 1 : 0, input.team?.checkCommand ?? null, input.team?.projectDir ?? null,
    input.team ? pickTeamColor(db().prepare('SELECT color, status FROM message_hubs WHERE is_team = 1').all() as { color: string | null; status: string }[]) : null);
  changed();
  return hubRow(id)!;
}

export function addMember(hubId: string, sessionId: unknown, role = '', instructions = ''): MemberRow {
  const hub = requireHub(hubId);
  if (typeof sessionId !== 'string') throw new HubError('sessionId is required.');
  const session = getSession(sessionId);
  if (!session) throw new HubError('Session not found.', 404);
  if (session.kind === 'document') throw new HubError('Documents cannot join a group chat.');
  if ((session.tab_id ?? null) !== (hub.tab_id ?? null)) throw new HubError('The session and the hub must be in the same project.');
  const existing = memberRow(hubId, sessionId);
  if (existing) return existing;
  if (hub.is_team === 1) {
    // A session connected to a team later joins as a teammate, within the team size limit.
    const working = membersOf(hubId).filter((m) => m.session_id !== hub.lead_session_id && m.state !== 'stopped').length;
    if (hub.lead_session_id && working >= MAX_TEAMMATES) {
      throw new HubError(`A team can have at most ${MAX_TEAMMATES} working teammates.`, 409);
    }
    if (!role && hub.lead_session_id) role = 'Teammate';
  }
  for (const member of membersOf(hubId)) {
    if (!canSessionsRelate(member.session_id, sessionId) || separated(member.session_id, sessionId)) {
      throw new HubError(`A boundary separates "${session.name}" from "${nameOf(member.session_id)}", so they cannot share a group chat.`, 403);
    }
  }
  db().prepare('INSERT INTO hub_members (hub_id, session_id, joined_at, role, instructions) VALUES (?, ?, ?, ?, ?)')
    .run(hubId, sessionId, now(), role.slice(0, MAX_ROLE), instructions.slice(0, MAX_INSTRUCTIONS));
  touch(hubId);
  systemPost(hub, `"${session.name}" joined${role ? ` as ${role}` : ''}.`);
  changed();
  return memberRow(hubId, sessionId)!;
}

export function removeMember(hubId: string, sessionId: string): void {
  const hub = requireHub(hubId);
  if (!memberRow(hubId, sessionId)) throw new HubError('Not a member of this hub.', 404);
  const timestamp = now();
  db().transaction(() => {
    db().prepare('DELETE FROM hub_members WHERE hub_id = ? AND session_id = ?').run(hubId, sessionId);
    db().prepare("DELETE FROM session_messages WHERE hub_id = ? AND to_session_id = ? AND status IN ('queued', 'held')").run(hubId, sessionId);
    db().prepare("UPDATE hub_tasks SET status = 'open', owner_session_id = NULL, lease_until = NULL, plan = NULL, plan_status = NULL, plan_feedback = NULL, updated_at = ? WHERE hub_id = ? AND owner_session_id = ? AND status = 'claimed'")
      .run(timestamp, hubId, sessionId);
    if (hub.lead_session_id === sessionId) db().prepare('UPDATE message_hubs SET lead_session_id = NULL WHERE id = ?').run(hubId);
  })();
  touch(hubId);
  systemPost(hub, `"${nameOf(sessionId)}" left.`);
  changed();
}

export function setMemberMuted(hubId: string, sessionId: string, muted: unknown): void {
  requireHub(hubId);
  if (typeof muted !== 'boolean') throw new HubError('muted must be true or false.');
  const member = memberRow(hubId, sessionId);
  if (!member) throw new HubError('Not a member of this hub.', 404);
  const comesBack = !muted && member.state === 'stopped';
  db().transaction(() => {
    db().prepare('UPDATE hub_members SET muted = ? WHERE hub_id = ? AND session_id = ?').run(muted ? 1 : 0, hubId, sessionId);
    // Unmuting a shut-down teammate brings it back to work.
    if (comesBack) db().prepare("UPDATE hub_members SET state = 'active' WHERE hub_id = ? AND session_id = ?").run(hubId, sessionId);
    if (muted) db().prepare("DELETE FROM session_messages WHERE hub_id = ? AND to_session_id = ? AND status IN ('queued', 'held')").run(hubId, sessionId);
  })();
  if (comesBack) systemPost(requireHub(hubId), `"${nameOf(sessionId)}" is back on the team.`);
  touch(hubId);
  changed();
}

/** The user changes what a member does: its short role (everyone sees it) and its own instructions. */
export function setMemberProfile(hubId: string, sessionId: string, input: { role?: unknown; instructions?: unknown }): void {
  const hub = requireHub(hubId);
  if (!memberRow(hubId, sessionId)) throw new HubError('Not a member of this hub.', 404);
  if (input.role === undefined && input.instructions === undefined) throw new HubError('Send role or instructions.');
  if (input.role !== undefined) {
    db().prepare('UPDATE hub_members SET role = ? WHERE hub_id = ? AND session_id = ?').run(text(input.role, 'Role', MAX_ROLE, false), hubId, sessionId);
  }
  if (input.instructions !== undefined) {
    db().prepare('UPDATE hub_members SET instructions = ? WHERE hub_id = ? AND session_id = ?')
      .run(text(input.instructions, 'Instructions', MAX_INSTRUCTIONS, false), hubId, sessionId);
  }
  systemPost(hub, `The user updated what "${nameOf(sessionId)}" does. It applies from its next turn.`);
  touch(hubId);
  changed();
}

export function updateHub(id: string, patch: Record<string, unknown>): HubRow {
  const hub = requireHub(id);
  const sets: string[] = [];
  const values: unknown[] = [];
  const set = (column: string, value: unknown) => { sets.push(`${column} = ?`); values.push(value); };
  if (patch.name !== undefined) set('name', text(patch.name, 'Name', 120));
  if (patch.goal !== undefined) set('goal', text(patch.goal, 'Goal', 4000, false));
  if (patch.maxRounds !== undefined) set('max_rounds', limit(patch.maxRounds, 'Max rounds', 1, 50));
  if (patch.maxMessages !== undefined) set('max_messages', limit(patch.maxMessages, 'Max messages', 1, 500));
  if (patch.maxMinutes !== undefined) set('max_minutes', limit(patch.maxMinutes, 'Max minutes', 1, 24 * 60));
  for (const [key, column] of [['posX', 'position_x'], ['posY', 'position_y']] as const) {
    if (patch[key] !== undefined) {
      if (typeof patch[key] !== 'number' || !Number.isFinite(patch[key])) throw new HubError('Position must be a number.');
      set(column, patch[key]);
    }
  }
  for (const field of ['card_size', 'card_color'] as const) {
    if (patch[field] === undefined) continue;
    const result = cardStyleValue(field, patch[field]);
    if ('error' in result) throw new HubError(result.error);
    set(field, result.value);
  }
  if (patch.checkCommand !== undefined || patch.requirePlan !== undefined) {
    if (hub.is_team !== 1) throw new HubError('Only agent teams have a quality check and plan approval.');
    if (patch.checkCommand !== undefined) set('check_command', patch.checkCommand === null ? null : text(patch.checkCommand, 'Check command', 1000, false) || null);
    if (patch.requirePlan !== undefined) {
      if (typeof patch.requirePlan !== 'boolean') throw new HubError('requirePlan must be true or false.');
      set('require_plan', patch.requirePlan ? 1 : 0);
    }
  }
  if (patch.leadSessionId !== undefined) {
    if (patch.leadSessionId !== null && (typeof patch.leadSessionId !== 'string' || !memberRow(id, patch.leadSessionId))) {
      throw new HubError('The lead must be a member of the hub.');
    }
    set('lead_session_id', patch.leadSessionId);
  }
  if (sets.length > 0) {
    // Card look is not activity, so it leaves updated_at (shown as "last active") alone.
    if (sets.some((entry) => !entry.startsWith('card_'))) set('updated_at', now());
    db().prepare(`UPDATE message_hubs SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
    if (patch.leadSessionId !== undefined) {
      systemPost(hubRow(id)!, patch.leadSessionId ? `"${nameOf(patch.leadSessionId as string)}" is now the lead.` : 'There is no lead now; the user decides.');
    }
  }
  if (patch.status !== undefined) {
    if (patch.status === 'paused') pauseHub(hubRow(id)!, 'Paused by you.');
    else if (patch.status === 'open') resumeHub(hubRow(id)!, hub.status === 'closed' ? 'Reopened by you.' : 'Resumed by you.');
    else if (patch.status === 'closed') closeHub(hubRow(id)!, null, typeof patch.summary === 'string' ? patch.summary : 'Closed by you.');
    else throw new HubError('status must be open, paused or closed.');
  }
  changed();
  return hubRow(id)!;
}

export function deleteHub(id: string): void {
  requireHub(id);
  db().transaction(() => {
    db().prepare("DELETE FROM session_messages WHERE hub_id = ? AND status != 'delivered'").run(id);
    db().prepare('DELETE FROM message_hubs WHERE id = ?').run(id);
  })();
  changed();
}

/** Sessions deleted elsewhere leave their hubs. */
export function forgetSession(sessionId: string): void {
  db().prepare('UPDATE message_hubs SET lead_session_id = NULL WHERE lead_session_id = ?').run(sessionId);
  db().prepare("UPDATE hub_tasks SET status = 'open', owner_session_id = NULL, lease_until = NULL, plan = NULL, plan_status = NULL, plan_feedback = NULL WHERE owner_session_id = ? AND status = 'claimed'").run(sessionId);
}

// ---------------------------------------------------------------------------
// Flow control
// ---------------------------------------------------------------------------

/**
 * A notice from AI Space. When an agent's action caused it (actorId), it is
 * recorded against that agent so it counts toward the limits.
 */
function systemPost(hub: HubRow, body: string, kind: PostKind = 'system', to: string[] = [], actorId: string | null = null, round = 0): PostRow {
  const id = randomUUID();
  db().prepare(`
    INSERT INTO hub_posts (id, hub_id, author_session_id, author_name, kind, body, to_json, round, created_at)
    VALUES (?, ?, ?, 'AI Space', ?, ?, ?, ?, ?)
  `).run(id, hub.id, actorId, kind, body, to.length ? JSON.stringify(to) : null, round, now());
  const current = hubRow(hub.id);
  // fanOut holds the copies while the hub is paused; resuming releases them.
  if (to.length > 0 && current && current.status !== 'closed') fanOut(current, id, actorId, body, to, round);
  return db().prepare('SELECT * FROM hub_posts WHERE id = ?').get(id) as PostRow;
}

function pauseHub(hub: HubRow, reason: string): void {
  if (hub.status !== 'open') return;
  const timestamp = now();
  db().transaction(() => {
    db().prepare("UPDATE message_hubs SET status = 'paused', pause_reason = ?, updated_at = ? WHERE id = ?").run(reason, timestamp, hub.id);
    db().prepare("UPDATE session_messages SET status = 'held', updated_at = ? WHERE hub_id = ? AND status = 'queued'").run(timestamp, hub.id);
  })();
  systemPost(hub, `Paused: ${reason} Nobody is woken until you resume.`);
  changed();
}

function resumeHub(hub: HubRow, note: string): void {
  if (hub.status === 'open') return;
  const timestamp = now();
  db().transaction(() => {
    db().prepare(`
      UPDATE message_hubs SET status = 'open', pause_reason = NULL, budget_started_at = ?, updated_at = ? WHERE id = ?
    `).run(timestamp, timestamp, hub.id);
    db().prepare('UPDATE hub_members SET done_vote = 0 WHERE hub_id = ?').run(hub.id);
    if (hub.is_team === 1 && hub.status === 'closed') {
      db().prepare("UPDATE hub_members SET state = 'active', muted = 0 WHERE hub_id = ?").run(hub.id);
    }
    db().prepare(`
      UPDATE session_messages SET status = 'queued', hop = 0, released = 1, updated_at = ? WHERE hub_id = ? AND status = 'held'
    `).run(timestamp, hub.id);
  })();
  systemPost(hubRow(hub.id)!, note);
  changed();
  scheduleMessagePump();
}

/** Make the user-facing summary and close. Waiting copies are dropped. */
function closeHub(hub: HubRow, bySessionId: string | null, summary: string): void {
  if (hub.status === 'closed') return;
  const timestamp = now();
  db().transaction(() => {
    db().prepare("DELETE FROM session_messages WHERE hub_id = ? AND status IN ('queued', 'held')").run(hub.id);
    db().prepare("UPDATE message_hubs SET status = 'closed', pause_reason = NULL, updated_at = ? WHERE id = ?").run(timestamp, hub.id);
    if (hub.is_team === 1) db().prepare("UPDATE hub_members SET state = 'stopped' WHERE hub_id = ?").run(hub.id);
  })();
  const by = bySessionId ? `"${nameOf(bySessionId)}"` : 'you';
  db().prepare(`
    INSERT INTO hub_posts (id, hub_id, author_session_id, author_name, kind, body, round, created_at)
    VALUES (?, ?, ?, ?, 'done', ?, 0, ?)
  `).run(randomUUID(), hub.id, bySessionId, bySessionId ? nameOf(bySessionId) : 'You', `Closed by ${by}. ${summary}`.trim(), timestamp);
  const posts = (db().prepare("SELECT COUNT(*) AS count FROM hub_posts WHERE hub_id = ? AND kind = 'message'").get(hub.id) as { count: number }).count;
  if (posts > 0 && hooks) {
    try {
      const documentId = hooks.createSummaryDocument({
        name: `${hub.name} — summary`.slice(0, 200), tabId: hub.tab_id,
        posX: hub.position_x + 320, posY: hub.position_y, content: summaryMarkdown(hubRow(hub.id)!, summary),
      });
      if (documentId) db().prepare('UPDATE message_hubs SET summary_document_id = ? WHERE id = ?').run(documentId, hub.id);
    } catch (error) {
      console.error('[hubs] Could not write the summary document:', error);
    }
  }
  changed();
}

function summaryMarkdown(hub: HubRow, summary: string): string {
  const view = hubView(hub, true, BOARD_POSTS);
  const lines = [`# ${hub.name}`, ''];
  if (hub.goal) lines.push(`**Goal:** ${hub.goal}`, '');
  lines.push('## Summary', '', summary || '(none)', '');
  lines.push('## Members', '', ...view.members.map((m) => `- ${m.name}${m.session_id === view.lead_session_id ? ' (lead)' : ''}${m.role ? ` — ${m.role}` : ''}`), '');
  if (view.tasks.length) {
    lines.push('## Tasks', '');
    for (const task of view.tasks) {
      lines.push(`- [${task.status === 'done' ? 'x' : ' '}] ${task.title}${task.owner_name ? ` — ${task.owner_name}` : ''}${task.result ? `: ${task.result}` : ''}`);
    }
    lines.push('');
  }
  if (view.decisions.length) lines.push('## Decisions', '', ...view.decisions.map((d) => `- ${d.text} (${d.by_name})`), '');
  lines.push('## Conversation', '');
  for (const post of view.posts.filter((p) => p.kind === 'message' || p.kind === 'decision' || p.kind === 'done').slice(-40)) {
    lines.push(`**${post.author_name}** (${post.created_at}): ${post.body.length > 800 ? `${post.body.slice(0, 800)}…` : post.body}`, '');
  }
  return lines.join('\n');
}

/** One copy per recipient. Copies wait (held) while the hub is paused. */
function fanOut(hub: HubRow, postId: string, authorId: string | null, body: string, recipients: string[], round: number): void {
  const status = hub.status === 'open' ? 'queued' : 'held';
  const timestamp = now();
  const stopped = new Set(membersOf(hub.id).filter((m) => m.state === 'stopped').map((m) => m.session_id));
  const insert = db().prepare(`
    INSERT INTO session_messages
      (id, tab_id, channel_id, from_session_id, to_session_id, body, reply_to_id, hop, status, created_at, updated_at, hub_id, hub_post_id)
    VALUES (?, ?, NULL, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
  `);
  for (const to of recipients) {
    if (to === authorId || stopped.has(to) || !getSession(to)) continue;
    insert.run(randomUUID(), hub.tab_id, authorId, to, body, round, status, timestamp, timestamp, hub.id, postId);
  }
}

const normalize = (body: string) => body.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/, '').trim();

function resolveRecipients(hub: HubRow, authorId: string | null, to: unknown): { list: string[] | null; toUser: boolean } {
  if (to === undefined || to === null || (Array.isArray(to) && to.length === 0)) return { list: null, toUser: false };
  const raw = Array.isArray(to) ? to : [to];
  if (raw.length > 50 || !raw.every((value) => typeof value === 'string')) throw new HubError('to must be a list of member ids or names.');
  const members = membersOf(hub.id);
  const list: string[] = [];
  let toUser = false;
  for (const value of raw as string[]) {
    const wanted = value.trim().replace(/^@/, '');
    if (/^(user|you)$/i.test(wanted)) { toUser = true; continue; }
    if (/^lead$/i.test(wanted)) {
      const lead = leadOf(hub);
      if (lead) list.push(lead); else toUser = true;
      continue;
    }
    const member = members.find((m) => m.session_id === wanted) ??
      members.find((m) => (getSession(m.session_id)?.name ?? '').toLowerCase() === wanted.toLowerCase());
    if (!member) throw new HubError(`"${value}" is not a member of this hub.`);
    if (member.session_id !== authorId) list.push(member.session_id);
  }
  return { list: [...new Set(list)], toUser };
}

/** Post in the hub as a member (authorId) or as the user (null). */
export function postToHub(hubId: string, authorId: string | null, input: { body: unknown; to?: unknown }): PostRow {
  const hub = requireHub(hubId);
  if (typeof input.body !== 'string' || !input.body.trim()) throw new HubError('A message body is required.');
  const body = input.body.trim();
  if (body.length > MAX_MESSAGE_LENGTH) throw new HubError(`Messages can be at most ${MAX_MESSAGE_LENGTH} characters.`, 413);
  if (hub.status === 'closed') throw new HubError('This group chat is closed. Ask the user to reopen it.', 409);
  if (authorId && !memberRow(hubId, authorId)) throw new HubError('You are not a member of this group chat.', 403);
  if (authorId) { requireNotCutOff(hubId, authorId); requireWorking(hubId, authorId); }
  const { list, toUser } = resolveRecipients(hub, authorId, input.to);

  let round = 0;
  if (authorId) {
    round = agentTurn(hub, authorId);
    const recent = db().prepare(
      `SELECT body FROM hub_posts WHERE hub_id = ? AND kind = 'message' ORDER BY created_at DESC, rowid DESC LIMIT ${DUPLICATE_WINDOW}`
    ).all(hubId) as { body: string }[];
    if (recent.some((post) => normalize(post.body) === normalize(body))) {
      throw new HubError('This was already said in the group chat. Do not repeat it; post only something new.', 409);
    }
  }

  const id = randomUUID();
  const timestamp = now();
  const authorName = authorId ? nameOf(authorId) : 'You';
  db().transaction(() => {
    if (!authorId) {
      // The user speaking starts a fresh stretch: limits reset, done votes clear.
      db().prepare('UPDATE message_hubs SET budget_started_at = ?, updated_at = ? WHERE id = ?').run(timestamp, timestamp, hubId);
      db().prepare('UPDATE hub_members SET done_vote = 0 WHERE hub_id = ?').run(hubId);
    } else {
      db().prepare('UPDATE hub_members SET done_vote = 0 WHERE hub_id = ? AND session_id = ?').run(hubId, authorId);
      db().prepare('UPDATE message_hubs SET updated_at = ? WHERE id = ?').run(timestamp, hubId);
    }
    db().prepare(`
      INSERT INTO hub_posts (id, hub_id, author_session_id, author_name, kind, body, to_json, round, created_at)
      VALUES (?, ?, ?, ?, 'message', ?, ?, ?, ?)
    `).run(id, hubId, authorId, authorName, body, list || toUser ? JSON.stringify([...(list ?? []), ...(toUser ? ['user'] : [])]) : null, round, timestamp);
  })();

  let current = hubRow(hubId)!;
  if (!authorId && current.status === 'paused' && current.pause_reason?.startsWith('Limit')) {
    resumeHub(current, 'You spoke, so the chat continues with fresh limits.');
    current = hubRow(hubId)!;
  }
  if (authorId) {
    enforceLimits(hubId, round);
    current = hubRow(hubId)!;
  }
  const recipients = list ?? membersOf(hubId).filter((m) => m.muted === 0).map((m) => m.session_id);
  const unmuted = new Set(membersOf(hubId).filter((m) => m.muted === 0).map((m) => m.session_id));
  fanOut(current, id, authorId, body, recipients.filter((r) => unmuted.has(r)), round);
  if (authorId) refreshLeases(hubId, authorId);
  changed();
  scheduleMessagePump();
  return db().prepare('SELECT * FROM hub_posts WHERE id = ?').get(id) as PostRow;
}

type WakeState = 'awake' | 'woken' | 'already_waking' | 'cannot_wake';

/**
 * Wake the teammates that are asleep: one post, addressed to them only. Members
 * already awake are left alone, and those nothing can wake come back with the
 * reason. It is a normal post, so pauses, boundaries, mutes and limits apply.
 */
export function wakeMembers(hubId: string, authorId: string, input: { message: unknown; to?: unknown }) {
  const hub = requireHub(hubId);
  if (hub.status !== 'open') throw new HubError(`This group chat is ${hub.status}, so nobody can be woken. Ask the user to resume it.`, 409);
  requireNotCutOff(hubId, authorId);
  requireWorking(hubId, authorId);
  if (typeof input.message !== 'string' || !input.message.trim()) {
    throw new HubError('message is required: say what you need from them.');
  }
  const { list } = resolveRecipients(hub, authorId, input.to);
  const waiting = db().prepare(
    "SELECT 1 FROM session_messages WHERE hub_id = ? AND to_session_id = ? AND status = 'queued' LIMIT 1"
  );
  const members = membersOf(hubId).filter((m) => m.session_id !== authorId && (!list || list.includes(m.session_id))).map((member) => {
    const session = getSession(member.session_id);
    const row = (state: WakeState, reason: string | null = null) => ({ session_id: member.session_id, name: nameOf(member.session_id), state, reason });
    if (!session) return row('cannot_wake', 'The session was deleted.');
    if (member.state === 'stopped') return row('cannot_wake', 'Shut down in this team.');
    if (member.muted === 1) return row('cannot_wake', 'Muted in this chat by the user.');
    const { presence, reason } = sessionPresence(session);
    if (presence === 'cannot_wake') return row('cannot_wake', reason);
    if (presence === 'working' || presence === 'listening') return row('awake', reason);
    if (waiting.get(hubId, member.session_id)) return row('already_waking', reason);
    return row('woken', reason);
  });
  const wake = members.filter((m) => m.state === 'woken').map((m) => m.session_id);
  if (wake.length > 0) postToHub(hubId, authorId, { body: input.message, to: wake });
  return { members };
}

/** A woken member that posted nothing passed. */
function recordPasses(sessionId: string, deliveryId: string): void {
  const rows = db().prepare(
    'SELECT DISTINCT hub_id FROM session_messages WHERE delivery_id = ? AND hub_id IS NOT NULL'
  ).all(deliveryId) as { hub_id: string }[];
  if (rows.length === 0) return;
  const delivery = db().prepare('SELECT started_at FROM message_deliveries WHERE id = ?').get(deliveryId) as { started_at: string } | undefined;
  if (!delivery) return;
  for (const { hub_id } of rows) {
    const hub = hubRow(hub_id);
    if (!hub || !memberRow(hub_id, sessionId)) continue;
    const posted = db().prepare(
      "SELECT 1 FROM hub_posts WHERE hub_id = ? AND author_session_id = ? AND kind != 'pass' AND created_at >= ? LIMIT 1"
    ).get(hub_id, sessionId, delivery.started_at);
    if (posted) continue;
    db().prepare(`
      INSERT INTO hub_posts (id, hub_id, author_session_id, author_name, kind, body, round, created_at)
      VALUES (?, ?, ?, ?, 'pass', 'Read the chat and had nothing new to add.', 0, ?)
    `).run(randomUUID(), hub_id, sessionId, nameOf(sessionId), now());
  }
}

// ---------------------------------------------------------------------------
// Done
// ---------------------------------------------------------------------------

/** The lead ends the chat. Without a lead, it ends when every unmuted member says done. */
export function memberDone(hubId: string, sessionId: string, summary: unknown): { closed: boolean; waitingFor: string[] } {
  const hub = requireHub(hubId);
  if (!memberRow(hubId, sessionId)) throw new HubError('You are not a member of this group chat.', 403);
  if (hub.status === 'closed') return { closed: true, waitingFor: [] };
  const note = typeof summary === 'string' ? summary.trim().slice(0, 8000) : '';
  const lead = leadOf(hub);
  if (lead && lead !== sessionId) {
    throw new HubError(`Only the lead ("${nameOf(lead)}") ends this chat. Tell the lead you are done in a post instead.`, 403);
  }
  if (lead === sessionId) {
    if (hub.is_team === 1) {
      const running = membersOf(hubId).filter((m) => m.session_id !== lead && m.state !== 'stopped' && getSession(m.session_id));
      if (running.length) {
        throw new HubError(
          `Shut down your teammates first: ${running.map((m) => `"${nameOf(m.session_id)}"`).join(', ')} still running. ` +
          `Ask each one with POST /api/agent/hubs/${hubId}/members/<id>/shutdown {"reason"}.`, 409);
      }
    }
    closeHub(hub, sessionId, note);
    return { closed: true, waitingFor: [] };
  }
  db().prepare('UPDATE hub_members SET done_vote = 1 WHERE hub_id = ? AND session_id = ?').run(hubId, sessionId);
  const waitingFor = membersOf(hubId).filter((m) => m.muted === 0 && m.done_vote === 0).map((m) => nameOf(m.session_id));
  if (waitingFor.length === 0) {
    closeHub(hub, sessionId, note || 'Every member said they were done.');
    return { closed: true, waitingFor };
  }
  db().prepare(`
    INSERT INTO hub_posts (id, hub_id, author_session_id, author_name, kind, body, round, created_at)
    VALUES (?, ?, ?, ?, 'done', ?, 0, ?)
  `).run(randomUUID(), hubId, sessionId, nameOf(sessionId), `Done.${note ? ` ${note}` : ''}`, now());
  changed();
  return { closed: false, waitingFor };
}

// ---------------------------------------------------------------------------
// Tasks and decisions
// ---------------------------------------------------------------------------

function list(value: unknown, label: string, max = 20): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > max || !value.every((v) => typeof v === 'string' && v.trim() && v.length <= 400)) {
    throw new HubError(`${label} must be a list of up to ${max} short texts.`);
  }
  return [...new Set((value as string[]).map((v) => v.trim()))];
}

const cleanArea = (area: string) => area.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
const overlaps = (a: string, b: string) => {
  const x = cleanArea(a); const y = cleanArea(b);
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`) || x === '' || y === '';
};

function canSteer(hub: HubRow, actorId: string | null): boolean {
  return actorId === null || leadOf(hub) === actorId;
}

export function createTask(hubId: string, actorId: string | null, input: Record<string, unknown>): TaskRow {
  const hub = requireHub(hubId);
  if (hub.status === 'closed') throw new HubError('This group chat is closed.', 409);
  if (actorId && !memberRow(hubId, actorId)) throw new HubError('You are not a member of this group chat.', 403);
  if (actorId) requireWorking(hubId, actorId);
  const title = text(input.title, 'Title', 200);
  const detail = text(input.detail, 'Detail', 4000, false);
  const dependsOn = list(input.dependsOn, 'dependsOn');
  for (const id of dependsOn) taskRow(hubId, id);
  const areas = list(input.areas, 'areas').map(cleanArea);
  let owner: string | null = null;
  if (input.assignee !== undefined && input.assignee !== null) {
    if (typeof input.assignee !== 'string' || !memberRow(hubId, input.assignee)) throw new HubError('The assignee must be a member.');
    if (memberRow(hubId, input.assignee)!.state === 'stopped') throw new HubError(`"${nameOf(input.assignee)}" is shut down. Assign the task to a working teammate.`, 409);
    if (actorId && input.assignee !== actorId && !canSteer(hub, actorId)) {
      throw new HubError('Only the lead or the user assigns tasks to others. Create it unassigned.', 403);
    }
    owner = input.assignee;
  }
  // Assigning work to another member wakes it, so it counts as the agent's turn.
  const round = actorId && owner && owner !== actorId ? agentTurn(hub, actorId) : 0;
  const id = randomUUID();
  const timestamp = now();
  db().prepare(`
    INSERT INTO hub_tasks (id, hub_id, title, detail, status, owner_session_id, depends_on_json, areas_json, created_by_session_id, lease_until, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, hubId, title, detail, owner ? 'claimed' : 'open', owner, JSON.stringify(dependsOn), JSON.stringify(areas), actorId,
    owner ? new Date(Date.now() + LEASE_MINUTES * 60_000).toISOString() : null, timestamp, timestamp);
  touch(hubId);
  if (owner && owner !== actorId) {
    systemPost(hub, `Task "${title}" (${id}) is assigned to "${nameOf(owner)}".`, 'system', [owner], actorId, round);
    if (actorId) enforceLimits(hubId, round);
    scheduleMessagePump();
  }
  changed();
  return taskRow(hubId, id);
}

export function claimTask(hubId: string, taskId: string, sessionId: string, force = false): TaskRow {
  const hub = requireHub(hubId);
  if (hub.status === 'closed') throw new HubError('This group chat is closed.', 409);
  if (!memberRow(hubId, sessionId)) throw new HubError('You are not a member of this group chat.', 403);
  requireWorking(hubId, sessionId);
  const result = db().transaction(() => {
    const task = taskRow(hubId, taskId);
    if (task.status === 'done') throw new HubError('This task is already done.', 409);
    if (task.status === 'claimed') {
      if (task.owner_session_id === sessionId) return task;
      throw new HubError(`"${nameOf(task.owner_session_id)}" already claimed this task. Pick another one.`, 409);
    }
    const blocked = unfinishedDependencies(hubId, parseList(task.depends_on_json));
    if (blocked.length) throw new HubError(`Blocked: finish ${blocked.map((dep) => `"${dep.title}"`).join(', ')} first.`, 409);
    const areas = parseList(task.areas_json);
    if (!force && areas.length) {
      const others = db().prepare("SELECT * FROM hub_tasks WHERE hub_id = ? AND status = 'claimed' AND id != ? AND owner_session_id != ?")
        .all(hubId, taskId, sessionId) as TaskRow[];
      for (const other of others) {
        const clash = parseList(other.areas_json).find((area) => areas.some((mine) => overlaps(mine, area)));
        if (clash !== undefined) {
          throw new HubError(
            `Overlap: "${nameOf(other.owner_session_id)}" is working on "${other.title}" in ${clash || 'the whole repo'}. ` +
            'Coordinate in the chat first, or claim with {"force":true} if you are sure.', 409);
        }
      }
    }
    db().prepare("UPDATE hub_tasks SET status = 'claimed', owner_session_id = ?, lease_until = ?, updated_at = ? WHERE id = ? AND status = 'open'")
      .run(sessionId, new Date(Date.now() + LEASE_MINUTES * 60_000).toISOString(), now(), taskId);
    return taskRow(hubId, taskId);
  })();
  touch(hubId);
  changed();
  return result;
}

export function releaseTask(hubId: string, taskId: string, actorId: string | null): TaskRow {
  const hub = requireHub(hubId);
  const task = taskRow(hubId, taskId);
  if (task.status !== 'claimed') throw new HubError('This task is not claimed.', 409);
  if (actorId && task.owner_session_id !== actorId && !canSteer(hub, actorId)) throw new HubError('Only the owner, the lead or the user can release it.', 403);
  db().prepare("UPDATE hub_tasks SET status = 'open', owner_session_id = NULL, lease_until = NULL, plan = NULL, plan_status = NULL, plan_feedback = NULL, updated_at = ? WHERE id = ?").run(now(), taskId);
  touch(hubId);
  changed();
  return taskRow(hubId, taskId);
}

/** Throws when this actor may not mark the task done yet. */
export function checkCanFinish(hubId: string, taskId: string, actorId: string | null): { hub: HubRow; task: TaskRow } {
  const hub = requireHub(hubId);
  const task = taskRow(hubId, taskId);
  if (task.status === 'done') return { hub, task };
  if (actorId && task.owner_session_id !== actorId && !canSteer(hub, actorId)) {
    throw new HubError('Claim the task first; only its owner, the lead or the user can finish it.', 403);
  }
  if (hub.is_team === 1 && hub.require_plan === 1 && actorId && actorId !== leadOf(hub) && task.plan_status !== 'approved') {
    throw new HubError(
      `This team needs an approved plan first. Submit it with POST /api/agent/hubs/${hubId}/tasks/${taskId}/plan {"plan":"..."} and wait for the lead.`, 409);
  }
  return { hub, task };
}

export function finishTask(hubId: string, taskId: string, actorId: string | null, resultValue: unknown): TaskRow {
  const { hub, task } = checkCanFinish(hubId, taskId, actorId);
  if (task.status === 'done') return task;
  const result = text(resultValue, 'Result', 4000, false);
  const round = actorId ? agentTurn(hub, actorId) : 0;
  db().prepare("UPDATE hub_tasks SET status = 'done', result = ?, lease_until = NULL, owner_session_id = COALESCE(owner_session_id, ?), updated_at = ? WHERE id = ?")
    .run(result || null, actorId, now(), taskId);
  // Tell only who needs it: the lead, and owners of tasks this unblocks.
  const notify = new Set<string>();
  const lead = leadOf(hub);
  if (lead) notify.add(lead);
  const dependents = (db().prepare("SELECT * FROM hub_tasks WHERE hub_id = ? AND status != 'done'").all(hubId) as TaskRow[])
    .filter((other) => parseList(other.depends_on_json).includes(taskId));
  for (const other of dependents) if (other.owner_session_id) notify.add(other.owner_session_id);
  if (actorId) notify.delete(actorId);
  const unblocked = dependents.filter((other) => unfinishedDependencies(hubId, parseList(other.depends_on_json)).length === 0);
  systemPost(hubRow(hubId)!,
    `Task "${task.title}" is done by "${nameOf(actorId ?? task.owner_session_id)}".${result ? ` Result: ${result}` : ''}` +
    (unblocked.length ? ` Now unblocked: ${unblocked.map((t) => `"${t.title}" (${t.id})`).join(', ')}.` : ''),
    'system', [...notify], actorId, round);
  if (actorId) enforceLimits(hubId, round);
  touch(hubId);
  changed();
  scheduleMessagePump();
  return taskRow(hubId, taskId);
}

export function deleteTask(hubId: string, taskId: string): void {
  requireHub(hubId);
  taskRow(hubId, taskId);
  db().transaction(() => {
    db().prepare('DELETE FROM hub_tasks WHERE id = ?').run(taskId);
    const update = db().prepare('UPDATE hub_tasks SET depends_on_json = ? WHERE id = ?');
    for (const other of db().prepare('SELECT * FROM hub_tasks WHERE hub_id = ?').all(hubId) as TaskRow[]) {
      const deps = parseList(other.depends_on_json);
      if (deps.includes(taskId)) update.run(JSON.stringify(deps.filter((id) => id !== taskId)), other.id);
    }
  })();
  touch(hubId);
  changed();
}

export function pinDecision(hubId: string, actorId: string | null, value: unknown): DecisionRow {
  const hub = requireHub(hubId);
  if (actorId && !memberRow(hubId, actorId)) throw new HubError('You are not a member of this group chat.', 403);
  if (!canSteer(hub, actorId)) {
    throw new HubError('Only the lead or the user pins decisions. Propose it in the chat instead.', 403);
  }
  const decision = text(value, 'Decision', 2000);
  const id = randomUUID();
  const timestamp = now();
  const byName = actorId ? nameOf(actorId) : 'You';
  db().prepare('INSERT INTO hub_decisions (id, hub_id, text, by_session_id, by_name, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, hubId, decision, actorId, byName, timestamp);
  db().prepare(`
    INSERT INTO hub_posts (id, hub_id, author_session_id, author_name, kind, body, round, created_at)
    VALUES (?, ?, ?, ?, 'decision', ?, 0, ?)
  `).run(randomUUID(), hubId, actorId, byName, decision, timestamp);
  touch(hubId);
  changed();
  return db().prepare('SELECT * FROM hub_decisions WHERE id = ?').get(id) as DecisionRow;
}

export function deleteDecision(hubId: string, decisionId: string): void {
  requireHub(hubId);
  const result = db().prepare('DELETE FROM hub_decisions WHERE hub_id = ? AND id = ?').run(hubId, decisionId);
  if (result.changes === 0) throw new HubError('Decision not found.', 404);
  touch(hubId);
  changed();
}

/** Owners who are still working keep their claim; idle owners lose it after the lease. */
function refreshLeases(hubId: string, sessionId: string): void {
  db().prepare("UPDATE hub_tasks SET lease_until = ? WHERE hub_id = ? AND owner_session_id = ? AND status = 'claimed'")
    .run(new Date(Date.now() + LEASE_MINUTES * 60_000).toISOString(), hubId, sessionId);
}

export function sweepHubs(): void {
  const timestamp = now();
  const claimed = db().prepare("SELECT * FROM hub_tasks WHERE status = 'claimed'").all() as TaskRow[];
  let dirty = false;
  for (const task of claimed) {
    if (task.owner_session_id && isBusy(task.owner_session_id)) {
      refreshLeases(task.hub_id, task.owner_session_id);
      continue;
    }
    if (task.lease_until && task.lease_until < timestamp) {
      db().prepare("UPDATE hub_tasks SET status = 'open', owner_session_id = NULL, lease_until = NULL, plan = NULL, plan_status = NULL, plan_feedback = NULL, updated_at = ? WHERE id = ?").run(timestamp, task.id);
      const hub = hubRow(task.hub_id);
      if (hub) systemPost(hub, `The claim on "${task.title}" expired, so it is open again.`);
      dirty = true;
    }
  }
  const open = db().prepare("SELECT * FROM message_hubs WHERE status = 'open'").all() as HubRow[];
  for (const hub of open) {
    const elapsed = (Date.now() - Date.parse(hub.budget_started_at)) / 60_000;
    if (elapsed > hub.max_minutes && activeCopies(hub.id) > 0) {
      pauseHub(hub, `Limit reached: ${hub.max_minutes} minutes.`);
      dirty = true;
    }
  }
  for (const { id } of db().prepare("SELECT id FROM message_hubs WHERE status = 'open' AND is_team = 1").all() as { id: string }[]) {
    teamIdleCheck(id);
  }
  if (dirty) changed();
}


// ---------------------------------------------------------------------------
// Agent teams: roles, plan approval, quality check, idle notice, shutdown
// ---------------------------------------------------------------------------

function requireTeam(hubId: string): HubRow {
  const hub = requireHub(hubId);
  if (hub.is_team !== 1) throw new HubError('This is a group chat, not an agent team.', 400);
  if (hub.status === 'closed') throw new HubError('This team is closed.', 409);
  return hub;
}

/** Tell one member (or nobody but the record, when the lead is gone). */
function notify(hub: HubRow, body: string, to: string | null, actorId: string | null): void {
  const round = actorId ? agentTurn(hub, actorId) : currentRound(hub);
  systemPost(hub, body, 'system', to && to !== actorId ? [to] : [], actorId, round);
  if (actorId) enforceLimits(hub.id, round);
  touch(hub.id);
  changed();
  scheduleMessagePump();
}

/** The lead lets the team grow; the new session joins the team's project with the same permissions. */
/**
 * A new teammate session joins the team, with the lead's settings. The lead adds one with
 * actorId set; the user adds one with actorId null and may pick its model.
 */
export function spawnTeammate(
  hubId: string, actorId: string | null,
  input: { name: unknown; role: unknown; instructions?: unknown; model?: unknown },
): string {
  const hub = requireTeam(hubId);
  const leadId = leadOf(hub);
  if (actorId !== null && leadId !== actorId) throw new HubError('Only the lead adds teammates.', 403);
  if (!leadId) throw new HubError('Pick a lead for the team first; new teammates copy its settings.', 409);
  if (!hooks?.spawnTeammate) throw new HubError('Adding teammates is not available.', 501);
  const name = text(input.name, 'Name', 120);
  const role = text(input.role, 'Role', MAX_ROLE);
  const instructions = text(input.instructions, 'Instructions', MAX_INSTRUCTIONS, false);
  const teammates = membersOf(hubId).filter((m) => m.session_id !== leadId && m.state !== 'stopped');
  if (teammates.length >= MAX_TEAMMATES) throw new HubError(`A team has at most ${MAX_TEAMMATES} working teammates. Shut one down first.`, 409);
  if (membersOf(hubId).some((m) => (getSession(m.session_id)?.name ?? '').toLowerCase() === name.toLowerCase())) {
    throw new HubError(`A teammate named "${name}" already exists.`, 409);
  }
  const round = actorId ? agentTurn(hub, actorId) : currentRound(hub);
  const sessionId = hooks.spawnTeammate({
    id: hub.id, tabId: hub.tab_id, projectDir: hub.project_dir, leadSessionId: leadId,
    posX: hub.position_x + (teammates.length - 2) * 340, posY: hub.position_y + 260,
  }, name, actorId === null ? input.model : undefined);
  addMember(hubId, sessionId, role, instructions);
  systemPost(hubRow(hubId)!, `You joined the team as ${role}. Read the board, then claim or wait for a task from the lead.`, 'system', [sessionId], actorId, round);
  if (actorId === null) {
    systemPost(hubRow(hubId)!, `The user added the teammate "${name}" (${sessionId}) — ${role}. Give it a task when one fits.`, 'system', [leadId], null, round);
  } else {
    enforceLimits(hubId, round);
  }
  changed();
  scheduleMessagePump();
  return sessionId;
}

export function submitPlan(hubId: string, taskId: string, actorId: string, planValue: unknown): TaskRow {
  const hub = requireTeam(hubId);
  const task = taskRow(hubId, taskId);
  if (task.status === 'done') throw new HubError('This task is already done.', 409);
  if (task.owner_session_id !== actorId) throw new HubError('Claim the task first; only its owner submits a plan.', 403);
  const plan = text(planValue, 'Plan', 8000);
  agentTurn(hub, actorId);
  db().prepare("UPDATE hub_tasks SET plan = ?, plan_status = 'submitted', plan_feedback = NULL, updated_at = ? WHERE id = ?").run(plan, now(), taskId);
  const lead = leadOf(hub);
  notify(hub,
    `"${nameOf(actorId)}" submitted a plan for "${task.title}" (task ${taskId}):\n${plan}\n` +
    `Review it: POST /api/agent/hubs/${hubId}/tasks/${taskId}/plan/review {"approve":true} or {"approve":false,"feedback":"..."}.`,
    lead, actorId);
  return taskRow(hubId, taskId);
}

export function reviewPlan(hubId: string, taskId: string, actorId: string | null, approve: unknown, feedbackValue: unknown): TaskRow {
  const hub = requireTeam(hubId);
  if (!canSteer(hub, actorId)) throw new HubError('Only the lead or the user reviews plans.', 403);
  if (typeof approve !== 'boolean') throw new HubError('approve must be true or false.');
  const task = taskRow(hubId, taskId);
  if (task.plan_status !== 'submitted') throw new HubError('There is no plan waiting for review on this task.', 409);
  const feedback = text(feedbackValue, 'Feedback', 4000, false);
  if (!approve && !feedback) throw new HubError('Say what to change when you reject a plan.');
  if (actorId) agentTurn(hub, actorId);
  db().prepare('UPDATE hub_tasks SET plan_status = ?, plan_feedback = ?, updated_at = ? WHERE id = ?')
    .run(approve ? 'approved' : 'rejected', feedback || null, now(), taskId);
  notify(hub, approve
    ? `Your plan for "${task.title}" (task ${taskId}) is approved. Go ahead.${feedback ? ` Note: ${feedback}` : ''}`
    : `Your plan for "${task.title}" (task ${taskId}) was rejected: ${feedback} Revise it and submit again.`,
  task.owner_session_id, actorId);
  return taskRow(hubId, taskId);
}

export function requestShutdown(hubId: string, actorId: string | null, targetId: string, reasonValue: unknown, force = false): void {
  const hub = requireTeam(hubId);
  if (!canSteer(hub, actorId)) throw new HubError('Only the lead or the user asks a teammate to shut down.', 403);
  const member = memberRow(hubId, targetId);
  if (!member) throw new HubError('Not a member of this team.', 404);
  if (targetId === leadOf(hub)) throw new HubError('The lead does not shut down; it ends the team when the work is done.', 409);
  if (member.state === 'stopped') return;
  const reason = text(reasonValue, 'Reason', 1000, false);
  if (force && actorId === null) {
    stopMember(hub, targetId, 'Stopped by you.', true);
    return;
  }
  if (actorId) agentTurn(hub, actorId);
  db().prepare("UPDATE hub_members SET state = 'shutdown_requested' WHERE hub_id = ? AND session_id = ?").run(hubId, targetId);
  notify(hub,
    `${actorId ? `The lead "${nameOf(actorId)}"` : 'The user'} asks you to shut down${reason ? `: ${reason}` : '.'} ` +
    'Finish or release your task, then answer: ' +
    `POST /api/agent/hubs/${hubId}/shutdown/respond {"accept":true} — or {"accept":false,"reason":"..."} if you must finish something first.`,
  targetId, actorId);
}

function stopMember(hub: HubRow, sessionId: string, note: string, cancelRunning = false): void {
  const timestamp = now();
  // Stop the running turn first so it cannot keep editing files its released tasks cover.
  if (cancelRunning) cancelSessionDelivery(sessionId, 'Stopped by you: this teammate was shut down.');
  db().transaction(() => {
    db().prepare("UPDATE hub_members SET state = 'stopped', muted = 1 WHERE hub_id = ? AND session_id = ?").run(hub.id, sessionId);
    db().prepare("DELETE FROM session_messages WHERE hub_id = ? AND to_session_id = ? AND status IN ('queued', 'held')").run(hub.id, sessionId);
    db().prepare("UPDATE hub_tasks SET status = 'open', owner_session_id = NULL, lease_until = NULL, plan = NULL, plan_status = NULL, plan_feedback = NULL, updated_at = ? WHERE hub_id = ? AND owner_session_id = ? AND status = 'claimed'")
      .run(timestamp, hub.id, sessionId);
  })();
  systemPost(hub, `"${nameOf(sessionId)}" shut down. ${note}`.trim());
  touch(hub.id);
  changed();
}

export function respondShutdown(hubId: string, sessionId: string, accept: unknown, reasonValue: unknown): void {
  const hub = requireTeam(hubId);
  const member = memberRow(hubId, sessionId);
  if (!member) throw new HubError('You are not a member of this team.', 403);
  if (member.state !== 'shutdown_requested') throw new HubError('Nobody asked you to shut down.', 409);
  if (typeof accept !== 'boolean') throw new HubError('accept must be true or false.');
  const reason = text(reasonValue, 'Reason', 1000, false);
  if (!accept && !reason) throw new HubError('Say why when you refuse to shut down.');
  const lead = leadOf(hub);
  if (accept) {
    const round = agentTurn(hub, sessionId);
    stopMember(hub, sessionId, reason);
    if (lead) systemPost(hubRow(hubId)!, `"${nameOf(sessionId)}" accepted and shut down.${reason ? ` ${reason}` : ''}`, 'system', [lead], sessionId, round);
    enforceLimits(hubId, round);
    scheduleMessagePump();
    return;
  }
  agentTurn(hub, sessionId);
  db().prepare("UPDATE hub_members SET state = 'active' WHERE hub_id = ? AND session_id = ?").run(hubId, sessionId);
  notify(hub, `"${nameOf(sessionId)}" is not shutting down yet: ${reason}`, lead, sessionId);
}

/**
 * When every working teammate is idle and something happened since the last
 * notice, tell the lead once, so it can assign more work, review or wrap up.
 */
export function teamIdleCheck(hubId: string): boolean {
  const hub = hubRow(hubId);
  if (!hub || hub.is_team !== 1 || hub.status !== 'open') return false;
  const lead = leadOf(hub);
  if (!lead) return false;
  const teammates = membersOf(hubId).filter((m) => m.session_id !== lead && m.state !== 'stopped' && m.muted === 0 && getSession(m.session_id));
  if (teammates.length === 0) return false;
  const pending = db().prepare(
    "SELECT 1 FROM session_messages WHERE hub_id = ? AND to_session_id = ? AND status IN ('queued', 'delivered') LIMIT 1"
  );
  if (teammates.some((m) => isBusy(m.session_id) || pending.get(hubId, m.session_id))) return false;
  const since = hub.idle_notice_at ?? hub.created_at;
  const ids = teammates.map((m) => m.session_id);
  const acted = db().prepare(
    `SELECT 1 FROM hub_posts WHERE hub_id = ? AND kind != 'pass' AND created_at > ? AND author_session_id IN (${ids.map(() => '?').join(', ')}) LIMIT 1`
  ).get(hubId, since, ...ids);
  if (!acted) return false;
  const tasks = db().prepare('SELECT * FROM hub_tasks WHERE hub_id = ? ORDER BY created_at').all(hubId) as TaskRow[];
  const done = tasks.filter((t) => t.status === 'done').length;
  const open = tasks.filter((t) => t.status !== 'done');
  const plans = tasks.filter((t) => t.plan_status === 'submitted');
  db().prepare('UPDATE message_hubs SET idle_notice_at = ? WHERE id = ?').run(now(), hubId);
  systemPost(hubRow(hubId)!,
    `All teammates are idle. Tasks: ${done} done, ${open.length} not done` +
    (open.length ? ` (${open.map((t) => `"${t.title}"${t.owner_session_id ? ` — ${nameOf(t.owner_session_id)}` : ' — unassigned'}`).join(', ')})` : '') + '.' +
    (plans.length ? ` Plans waiting for your review: ${plans.map((t) => `"${t.title}" (${t.id})`).join(', ')}.` : '') +
    ' Assign more work, review, or — if the goal is met — shut the teammates down and end the team.',
  'system', [lead], null, currentRound(hubRow(hubId)!));
  touch(hubId);
  changed();
  scheduleMessagePump();
  return true;
}

function teamsOf(sessionId: string): string[] {
  return (db().prepare(
    "SELECT h.id FROM message_hubs h JOIN hub_members m ON m.hub_id = h.id WHERE m.session_id = ? AND h.is_team = 1 AND h.status = 'open'"
  ).all(sessionId) as { id: string }[]).map((r) => r.id);
}

function teamBoardLines(hub: HubRow, sessionId: string, api: string): string[] {
  const lead = leadOf(hub);
  const me = memberRow(hub.id, sessionId);
  const lines = ['This group chat is an agent team. The lead splits the goal into tasks and assigns them; teammates do one task at a time.'];
  if (hub.project_dir) lines.push(`Project folder: ${hub.project_dir}`);
  if (me?.role) lines.push(`Your role: ${me.role}`);
  if (me?.instructions) lines.push('Your instructions from the user (follow them in this team):', me.instructions);
  if (me?.state === 'shutdown_requested') {
    lines.push(`You were asked to shut down. Answer now: POST ${api}/${hub.id}/shutdown/respond {"accept":true} or {"accept":false,"reason":"..."}.`);
  }
  if (hub.require_plan === 1) {
    lines.push(sessionId === lead
      ? `- Plan approval is on: teammates submit a plan before they change anything. Review: POST ${api}/${hub.id}/tasks/<task id>/plan/review {"approve":true} or {"approve":false,"feedback"}.`
      : `- Plan approval is on: after you claim a task, read only, then submit a plan: POST ${api}/${hub.id}/tasks/<task id>/plan {"plan"}. Change nothing until the lead approves it.`);
  }
  if (hub.check_command) lines.push(`- Quality check: marking a task done runs \`${hub.check_command}\`. If it fails you get the output; fix it and try again.`);
  if (sessionId === lead) {
    lines.push(
      `- As lead: create tasks and assign them with POST ${api}/${hub.id}/tasks {"title","detail","assignee":"<member id>","areas":["path/"],"dependsOn":["<task id>"]}; assigning wakes the teammate.`,
      `- Add a teammate (at most ${MAX_TEAMMATES}): POST ${api}/${hub.id}/teammates {"name","role","instructions"?}.`,
      '- You get a notice when all teammates are idle. Do not do their tasks yourself; coordinate.',
      `- To finish: ask each teammate to stop with POST ${api}/${hub.id}/members/<member id>/shutdown {"reason"}, then end the team with POST ${api}/${hub.id}/done {"summary"}.`,
    );
  } else {
    lines.push('- Work only on tasks assigned to you or that you claimed. Tell the lead when you are blocked. When you are done and nothing is left, stay quiet.');
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Agent prompt
// ---------------------------------------------------------------------------

export function boardLines(hubId: string, sessionId: string, api = '/api/agent/hubs'): string[] {
  const hub = hubRow(hubId);
  if (!hub) return [];
  const cutOff = cutOffFrom(hubId, sessionId);
  if (cutOff) return [`Group chat "${hub.name}": a boundary now separates you from "${cutOff}", so you cannot read or post here. Ask the user.`];
  const view = hubView(hub, false);
  const lead = view.lead_session_id;
  const lines = [
    `Group chat "${hub.name}" (hub ${hub.id})${hub.status !== 'open' ? ` — ${hub.status}${hub.pause_reason ? `: ${hub.pause_reason}` : ''}` : ''}`,
    `Goal: ${hub.goal || '(none set)'}`,
    `Members: ${view.members.map((m) => `"${m.name}" (${m.session_id})${m.role ? ` — ${m.role}` : ''}${m.session_id === lead ? ' [lead]' : ''}${m.session_id === sessionId ? ' [you]' : ''}${hub.is_team === 1 && m.state !== 'active' ? ` [${m.state.replace('_', ' ')}]` : m.muted ? ' [muted]' : ''}`).join(', ')}`,
    lead ? `Lead: "${nameOf(lead)}"${lead === sessionId ? ' — that is you: you split work, pin decisions and end the chat.' : '.'}` : 'No lead: the user decides. The chat ends when every member says done.',
    `Round ${view.round} of ${hub.max_rounds}; ${view.agent_posts} of ${hub.max_messages} agent posts used.`,
  ];
  if (view.tasks.length) {
    lines.push('Tasks:');
    for (const task of view.tasks) {
      const state = task.status === 'claimed' ? `claimed by "${task.owner_name}"` : task.status;
      const plan = task.plan_status ? ` plan ${task.plan_status}${task.plan_feedback ? `: ${task.plan_feedback}` : ''}` : '';
      lines.push(`- [${state}] ${task.title} (task ${task.id})${task.areas.length ? ` areas: ${task.areas.join(', ')}` : ''}${task.depends_on.length ? ` after: ${task.depends_on.join(', ')}` : ''}${plan}${task.result ? ` — ${task.result}` : ''}`);
      if (task.detail && hub.is_team === 1 && task.owner_session_id === sessionId && task.status === 'claimed') lines.push(`  Detail: ${task.detail}`);
    }
  } else {
    lines.push('Tasks: none yet.');
  }
  if (view.decisions.length) lines.push('Decisions (follow these):', ...view.decisions.map((d) => `- ${d.text}`));
  lines.push(
    'Group chat rules:',
    `- Reply to the group: POST ${api}/${hub.id}/posts {"body":"..."}; add "to":["<member id or name>"] to wake only them, or "to":["user"] to tell only the user.`,
    '- Before every post, ask yourself "Should I answer?" (the ai-space-group-chat skill). Answer when a post is sent to you, names you or your role, assigns you work, or when you know something new that changes what others will do, or must stop a clash. Otherwise do not post: silence is fine, and the chat stops when everyone is quiet. No thanks, no "agreed", no repeats.',
    '- If the answer is work, do the work and report it once (finishing a task tells the others). Address posts with "to" when only some members need them.',
    `- Before you start a piece of work, claim it: POST ${api}/${hub.id}/tasks/<task id>/claim. Add a task first if none fits: POST ${api}/${hub.id}/tasks {"title","areas":["path/"]}.`,
    `- Need someone who is asleep? POST ${api}/${hub.id}/wake {"message":"what you need"} wakes only the sleeping members; add "to" for some of them. Then check who could not be woken.`,
    '- Do not work on a task, or in files, someone else claimed. A 409 means someone has it: pick another or talk first.',
    `- When finished: POST ${api}/${hub.id}/tasks/<task id>/done {"result":"..."}. Work in your own git worktree or branch when several of you edit one repo.`,
    lead === sessionId
      ? `- As lead: pin decisions with POST ${api}/${hub.id}/decisions {"text"}, and end the chat with POST ${api}/${hub.id}/done {"summary"} when the goal is met.`
      : lead ? '- Only the lead pins decisions and ends the chat; propose decisions in a post.'
        : `- When you have nothing left to do here: POST ${api}/${hub.id}/done {"summary"}.`,
  );
  if (hub.is_team === 1) lines.push(...teamBoardLines(hub, sessionId, api));
  return lines;
}

// ---------------------------------------------------------------------------
// Routers
// ---------------------------------------------------------------------------

function handle(fn: (req: Request, res: Response) => unknown) {
  return (req: Request, res: Response, next: NextFunction) => {
    try { fn(req, res); } catch (error) {
      if (error instanceof HubError) res.status(error.status).json({ error: error.message });
      else next(error);
    }
  };
}

function handleAsync(fn: (req: Request, res: Response) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch((error) => {
      if (error instanceof HubError) res.status(error.status).json({ error: error.message });
      else next(error);
    });
  };
}

function param(req: Request, name: string): string {
  const raw = (req.params as Record<string, string | string[]>)[name];
  return Array.isArray(raw) ? raw[0] : raw;
}

/** Browser routes: the user can do everything. */
export function hubsRouter() {
  const router = Router();
  router.get('/', handle((_req, res) => res.json(listHubs())));
  router.post('/', handle((req, res) => {
    const { name, goal, tabId, posX, posY, maxRounds, maxMessages, maxMinutes, members } = req.body ?? {};
    const hub = createHub({ name, goal, tabId, posX, posY, maxRounds, maxMessages, maxMinutes });
    if (Array.isArray(members)) for (const id of members) addMember(hub.id, id);
    res.status(201).json(getHub(hub.id));
  }));
  router.get('/:id', handle((req, res) => res.json(getHub(param(req, 'id')))));
  router.get('/:id/posts', handle((req, res) => res.json(hubPostsPage(param(req, 'id'), { before: req.query.before, limit: req.query.limit }))));
  router.patch('/:id', handle((req, res) => { updateHub(param(req, 'id'), req.body ?? {}); res.json(getHub(param(req, 'id'))); }));
  router.delete('/:id', handle((req, res) => { deleteHub(param(req, 'id')); res.json({ ok: true }); }));
  router.post('/:id/members', handle((req, res) => { addMember(param(req, 'id'), req.body?.sessionId); res.status(201).json(getHub(param(req, 'id'))); }));
  router.patch('/:id/members/:sessionId', handle((req, res) => {
    const { muted, role, instructions } = req.body ?? {};
    if (role !== undefined || instructions !== undefined) setMemberProfile(param(req, 'id'), param(req, 'sessionId'), { role, instructions });
    if (muted !== undefined || (role === undefined && instructions === undefined)) setMemberMuted(param(req, 'id'), param(req, 'sessionId'), muted);
    res.json(getHub(param(req, 'id')));
  }));
  router.post('/:id/teammates', handle((req, res) => {
    const { name, role, instructions, model } = req.body ?? {};
    const sessionId = spawnTeammate(param(req, 'id'), null, { name, role, instructions, model });
    res.status(201).json({ session_id: sessionId, hub: getHub(param(req, 'id')) });
  }));
  router.delete('/:id/members/:sessionId', handle((req, res) => {
    removeMember(param(req, 'id'), param(req, 'sessionId'));
    res.json(getHub(param(req, 'id')));
  }));
  router.post('/:id/posts', handle((req, res) => {
    postToHub(param(req, 'id'), null, { body: req.body?.body, to: req.body?.to });
    res.status(201).json(getHub(param(req, 'id')));
  }));
  router.post('/:id/tasks', handle((req, res) => { createTask(param(req, 'id'), null, req.body ?? {}); res.status(201).json(getHub(param(req, 'id'))); }));
  router.post('/:id/tasks/:taskId/release', handle((req, res) => { releaseTask(param(req, 'id'), param(req, 'taskId'), null); res.json(getHub(param(req, 'id'))); }));
  router.post('/:id/tasks/:taskId/done', handle((req, res) => { finishTask(param(req, 'id'), param(req, 'taskId'), null, req.body?.result); res.json(getHub(param(req, 'id'))); }));
  router.delete('/:id/tasks/:taskId', handle((req, res) => { deleteTask(param(req, 'id'), param(req, 'taskId')); res.json(getHub(param(req, 'id'))); }));
  router.post('/:id/decisions', handle((req, res) => { pinDecision(param(req, 'id'), null, req.body?.text); res.status(201).json(getHub(param(req, 'id'))); }));
  router.delete('/:id/decisions/:decisionId', handle((req, res) => { deleteDecision(param(req, 'id'), param(req, 'decisionId')); res.json(getHub(param(req, 'id'))); }));
  router.post('/:id/tasks/:taskId/plan/review', handle((req, res) => {
    reviewPlan(param(req, 'id'), param(req, 'taskId'), null, req.body?.approve, req.body?.feedback);
    res.json(getHub(param(req, 'id')));
  }));
  router.post('/:id/members/:sessionId/shutdown', handle((req, res) => {
    requestShutdown(param(req, 'id'), null, param(req, 'sessionId'), req.body?.reason, req.body?.force === true);
    res.json(getHub(param(req, 'id')));
  }));
  return router;
}

/** Tasks whose quality check is running now, so one task is not checked twice at once. */
const checking = new Set<string>();

function agentHub(hubId: string, me: string): HubRow {
  const hub = requireHub(hubId);
  if (!memberRow(hubId, me)) throw new HubError('Hub not found, or you are not a member.', 404);
  requireNotCutOff(hubId, me);
  return hub;
}

/** Agents see only their own instructions; the user wrote the others for those members alone. */
function ownInstructionsOnly<T extends { members: { session_id: string; instructions: string }[] }>(view: T, me: string): T {
  return { ...view, members: view.members.map((member) => (member.session_id === me ? member : { ...member, instructions: '' })) };
}

function agentView(hub: HubRow, me: string) {
  const view = ownInstructionsOnly(hubView(hub, true, BOARD_POSTS), me);
  const members = view.members.map((member) => {
    const session = getSession(member.session_id);
    return { ...member, ...(session ? sessionPresence(session) : { presence: 'cannot_wake' as const, reason: 'The session was deleted.' }) };
  });
  return { ...view, members, posts: view.posts.slice(-60), you: me, board: boardLines(hub.id, me).join('\n') };
}

/** Agent routes (session token). Agents only see hubs they belong to. */
export function agentHubsRouter(
  canManage: (ownerId: string, nodeId: string) => boolean,
  onGraphEvent: (event: GraphEvent) => void = () => {},
  runBlocker: (nodeId: string) => string | null = () => null,
) {
  const router = Router();
  // A member that can never run unattended would never be woken by a post.
  const requireRunnable = (nodeId: string) => {
    const blocked = runBlocker(nodeId);
    if (blocked) throw new HubError(`${blocked} Change its permission level, or leave it out of the group chat.`, 409);
  };
  router.use((req, res, next) => {
    const token = req.get('X-CLI-Manager-Token')?.trim();
    const session = token ? getSessionByToken(token) : null;
    if (!session || session.kind === 'document') return res.status(401).json({ error: 'A valid AI Space session token is required.' });
    res.locals.hubSessionId = session.id;
    next();
  });
  const me = (res: Response): string => res.locals.hubSessionId;
  router.get('/', handle((_req, res) => {
    const rows = db().prepare(
      'SELECT h.* FROM message_hubs h JOIN hub_members m ON m.hub_id = h.id WHERE m.session_id = ? ORDER BY h.created_at'
    ).all(me(res)) as HubRow[];
    res.json({ hubs: rows.map((hub) => { const v = ownInstructionsOnly(hubView(hub, false), me(res)); const { posts: _posts, ...rest } = v; return rest; }) });
  }));
  router.post('/', handle((req, res) => {
    const self = getSession(me(res))!;
    const { name, goal, members, lead } = req.body ?? {};
    const others = members === undefined ? [] : list(members, 'members', 20);
    for (const id of others) {
      if (id !== self.id && !canManage(self.id, id)) {
        throw new HubError(`You can only add yourself and nodes you created. Ask the user to connect "${nameOf(id)}".`, 403);
      }
    }
    for (const id of others) if (id !== self.id) requireRunnable(id);
    const hub = createHub({ name, goal, tabId: self.tab_id ?? undefined, createdBySessionId: self.id, ...(hooks?.positionBeside(self) ?? {}) });
    try {
      addMember(hub.id, self.id);
      for (const id of others) addMember(hub.id, id);
      if (lead !== undefined && lead !== null) updateHub(hub.id, { leadSessionId: lead === 'me' ? self.id : lead });
    } catch (error) {
      deleteHub(hub.id);
      throw error;
    }
    try {
      onGraphEvent(recordGraphEvent({
        tab_id: self.tab_id ?? null, actor_session_id: self.id, actor_name: self.name,
        action: 'create_hub', target_id: hub.id, target_name: hub.name,
        summary: `created group chat "${hub.name}"${others.length > 0 ? ` with ${others.length + 1} members` : ''}`,
      }));
    } catch (error) {
      console.warn('[hubs] Could not record graph event:', error);
    }
    res.status(201).json(agentView(hubRow(hub.id)!, self.id));
  }));
  router.get('/:id', handle((req, res) => res.json(agentView(agentHub(param(req, 'id'), me(res)), me(res)))));
  router.post('/:id/members', handle((req, res) => {
    const hub = agentHub(param(req, 'id'), me(res));
    const sessionId = req.body?.sessionId;
    if (typeof sessionId !== 'string' || !canManage(me(res), sessionId)) {
      throw new HubError('You can only add nodes you created. Ask the user to connect others to the hub.', 403);
    }
    if (sessionId !== me(res)) requireRunnable(sessionId);
    addMember(hub.id, sessionId);
    res.status(201).json(agentView(hubRow(hub.id)!, me(res)));
  }));
  router.delete('/:id/members/me', handle((req, res) => {
    const hub = agentHub(param(req, 'id'), me(res));
    removeMember(hub.id, me(res));
    res.json({ ok: true });
  }));
  router.post('/:id/posts', handle((req, res) => {
    const hub = agentHub(param(req, 'id'), me(res));
    const post = postToHub(hub.id, me(res), { body: req.body?.body, to: req.body?.to });
    const after = hubRow(hub.id)!;
    res.status(201).json({ post: publicPost(post), status: after.status, pause_reason: after.pause_reason });
  }));
  router.post('/:id/wake', handle((req, res) => {
    const hub = agentHub(param(req, 'id'), me(res));
    const result = wakeMembers(hub.id, me(res), { message: req.body?.message, to: req.body?.to });
    const after = hubRow(hub.id)!;
    res.json({ ...result, status: after.status, pause_reason: after.pause_reason });
  }));
  router.post('/:id/tasks', handle((req, res) => {
    const hub = agentHub(param(req, 'id'), me(res));
    res.status(201).json({ task: publicTask(createTask(hub.id, me(res), req.body ?? {})) });
  }));
  router.post('/:id/tasks/:taskId/claim', handle((req, res) => {
    const hub = agentHub(param(req, 'id'), me(res));
    res.json({ task: publicTask(claimTask(hub.id, param(req, 'taskId'), me(res), req.body?.force === true)) });
  }));
  router.post('/:id/tasks/:taskId/release', handle((req, res) => {
    const hub = agentHub(param(req, 'id'), me(res));
    res.json({ task: publicTask(releaseTask(hub.id, param(req, 'taskId'), me(res))) });
  }));
  router.post('/:id/tasks/:taskId/done', handleAsync(async (req, res) => {
    const hub = agentHub(param(req, 'id'), me(res));
    const taskId = param(req, 'taskId');
    const { task } = checkCanFinish(hub.id, taskId, me(res));
    if (task.status !== 'done' && hub.is_team === 1 && hub.check_command && hooks?.runCheck) {
      if (checking.has(taskId)) throw new HubError('The quality check for this task is already running.', 409);
      checking.add(taskId);
      let result: { ok: boolean; output: string };
      try { result = await hooks.runCheck(hub.check_command, hub.project_dir, me(res)); } finally { checking.delete(taskId); }
      if (!result.ok) {
        const current = hubRow(hub.id);
        if (current) systemPost(current, `The quality check failed for "${task.title}" (${nameOf(me(res))}).`);
        changed();
        throw new HubError(`The quality check \`${hub.check_command}\` failed, so the task is not done. Fix it and mark it done again.\n${result.output}`, 409);
      }
    }
    res.json({ task: publicTask(finishTask(hub.id, taskId, me(res), req.body?.result)) });
  }));
  router.post('/:id/teammates', handle((req, res) => {
    const hub = agentHub(param(req, 'id'), me(res));
    const sessionId = spawnTeammate(hub.id, me(res), { name: req.body?.name, role: req.body?.role, instructions: req.body?.instructions });
    res.status(201).json({ session_id: sessionId, name: nameOf(sessionId) });
  }));
  router.post('/:id/tasks/:taskId/plan', handle((req, res) => {
    const hub = agentHub(param(req, 'id'), me(res));
    res.json({ task: publicTask(submitPlan(hub.id, param(req, 'taskId'), me(res), req.body?.plan)) });
  }));
  router.post('/:id/tasks/:taskId/plan/review', handle((req, res) => {
    const hub = agentHub(param(req, 'id'), me(res));
    res.json({ task: publicTask(reviewPlan(hub.id, param(req, 'taskId'), me(res), req.body?.approve, req.body?.feedback)) });
  }));
  router.post('/:id/members/:sessionId/shutdown', handle((req, res) => {
    const hub = agentHub(param(req, 'id'), me(res));
    requestShutdown(hub.id, me(res), param(req, 'sessionId'), req.body?.reason);
    res.json({ ok: true });
  }));
  router.post('/:id/shutdown/respond', handle((req, res) => {
    const hub = agentHub(param(req, 'id'), me(res));
    respondShutdown(hub.id, me(res), req.body?.accept, req.body?.reason);
    res.json({ ok: true });
  }));
  router.post('/:id/decisions', handle((req, res) => {
    const hub = agentHub(param(req, 'id'), me(res));
    res.status(201).json({ decision: pinDecision(hub.id, me(res), req.body?.text) });
  }));
  router.post('/:id/done', handle((req, res) => {
    const hub = agentHub(param(req, 'id'), me(res));
    res.json(memberDone(hub.id, me(res), req.body?.summary));
  }));
  return router;
}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

export function initHubs(config: HubHooks): void {
  hooks = config;
  setHubProvider({
    hubName: (id) => hubRow(id)?.name ?? null,
    promptSection: (sessionId, hubIds) => hubIds.flatMap((id) => [...boardLines(id, sessionId), '']),
    replyInHub: (from, reply: MessageRow, body) => publicPost(postToHub(reply.hub_id!, from, { body })),
    deliveryFinished: (sessionId, deliveryId) => {
      recordPasses(sessionId, deliveryId);
      // After the delivery's own status settles, see if the whole team went idle.
      const teams = teamsOf(sessionId);
      if (teams.length) setImmediate(() => { for (const id of teams) { try { teamIdleCheck(id); } catch (error) { console.error('[hubs] team idle check failed:', error); } } });
    },
    isMember: (sessionId) => !!db().prepare(
      "SELECT 1 FROM hub_members m JOIN message_hubs h ON h.id = m.hub_id WHERE m.session_id = ? AND h.status != 'closed' AND m.muted = 0 LIMIT 1"
    ).get(sessionId),
    state: listHubs,
  });
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = setInterval(() => { try { sweepHubs(); } catch (error) { console.error('[hubs] sweep failed:', error); } }, SWEEP_MS);
  sweepTimer.unref?.();
}

export function stopHubs(): void {
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = null;
  setHubProvider(null);
  hooks = null;
}
