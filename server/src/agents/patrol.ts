import type { RequestHandler } from 'express';
import { getDb } from '../db/db';
import { pidAlive, parseStoredTime } from '../system/maintenance';
import { readCliActivity, type ActivityEvent } from '../nodes/sessions/session-activity';
import type { SessionWithAgents } from '../nodes/sessions/sessions';
import { sessionCli } from '../cli/session-cli';

/**
 * The patrol ship's quality check for one node on the map. Every check reads
 * what AI Space already knows (the session row, its messages and its CLI's
 * activity log); nothing is sent to an AI model.
 */
export type PatrolState = 'pass' | 'warn' | 'fail';
export type PatrolVerdict = 'healthy' | 'attention' | 'problem';

export interface PatrolCheck {
  id: string;
  label: string;
  state: PatrolState;
  detail: string;
}

export interface PatrolReport {
  session_id: string;
  name: string;
  kind: 'session' | 'document';
  verdict: PatrolVerdict;
  summary: string;
  checks: PatrolCheck[];
  checked_at: string;
}

export const PATROL_CHECK_IDS = ['terminal', 'waiting', 'progress', 'tools', 'errors', 'messages', 'settings', 'source'] as const;
export type PatrolCheckId = typeof PATROL_CHECK_IDS[number];
export type PatrolSpeed = 'slow' | 'normal' | 'fast';

export interface PatrolLimits {
  launchStuckMin: number;
  waitingLongMin: number;
  silentRunningMin: number;
  queuedLongMin: number;
  errorWindowHours: number;
  recentTools: number;
}

/** How the patrol works on one project tab. */
export interface PatrolSettings {
  checks: Record<PatrolCheckId, boolean>;
  limits: PatrolLimits;
  speed: PatrolSpeed;
  /** How long the ship stays over each node. */
  stopSeconds: number;
  /** Nodes the ship never visits. */
  skip: string[];
}

export const DEFAULT_PATROL_SETTINGS: PatrolSettings = {
  checks: { terminal: true, waiting: true, progress: true, tools: true, errors: true, messages: true, settings: true, source: true },
  limits: { launchStuckMin: 3, waitingLongMin: 15, silentRunningMin: 20, queuedLongMin: 15, errorWindowHours: 2, recentTools: 30 },
  speed: 'normal',
  stopSeconds: 2,
  skip: [],
};

const LIMIT_RANGES: Record<keyof PatrolLimits, [number, number]> = {
  launchStuckMin: [1, 120],
  waitingLongMin: [1, 1440],
  silentRunningMin: [1, 1440],
  queuedLongMin: [1, 1440],
  errorWindowHours: [1, 72],
  recentTools: [5, 200],
};

const DELIVERY_WINDOW_MS = 24 * 60 * 60_000;

function clampNumber(value: unknown, [min, max]: [number, number], fallback: number): number {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback;
}

/** Fills gaps with defaults and keeps every value in range, so stored or sent settings are always usable. */
export function normalizePatrolSettings(raw: unknown): PatrolSettings {
  const input = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const checksIn = input.checks && typeof input.checks === 'object' ? input.checks as Record<string, unknown> : {};
  const limitsIn = input.limits && typeof input.limits === 'object' ? input.limits as Record<string, unknown> : {};
  const checks = { ...DEFAULT_PATROL_SETTINGS.checks };
  for (const id of PATROL_CHECK_IDS) if (typeof checksIn[id] === 'boolean') checks[id] = checksIn[id] as boolean;
  const limits = { ...DEFAULT_PATROL_SETTINGS.limits };
  for (const key of Object.keys(LIMIT_RANGES) as (keyof PatrolLimits)[]) {
    limits[key] = clampNumber(limitsIn[key], LIMIT_RANGES[key], DEFAULT_PATROL_SETTINGS.limits[key]);
  }
  const speed: PatrolSpeed = input.speed === 'slow' || input.speed === 'fast' ? input.speed : 'normal';
  const skip = Array.isArray(input.skip)
    ? [...new Set(input.skip.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 100))].slice(0, 500)
    : [];
  return { checks, limits, speed, stopSeconds: clampNumber(input.stopSeconds, [1, 60], DEFAULT_PATROL_SETTINGS.stopSeconds), skip };
}

export function readPatrolSettings(tabId: string | null | undefined): PatrolSettings {
  if (!tabId) return normalizePatrolSettings(null);
  const row = getDb().prepare('SELECT settings FROM tab_patrol_settings WHERE tab_id = ?').get(tabId) as { settings: string } | undefined;
  if (!row) return normalizePatrolSettings(null);
  try {
    return normalizePatrolSettings(JSON.parse(row.settings));
  } catch {
    return normalizePatrolSettings(null);
  }
}

export function savePatrolSettings(tabId: string, raw: unknown): PatrolSettings {
  const settings = normalizePatrolSettings(raw);
  getDb().prepare(
    `INSERT INTO tab_patrol_settings (tab_id, settings, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(tab_id) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at`,
  ).run(tabId, JSON.stringify(settings));
  return settings;
}

type PatrolSession = Pick<SessionWithAgents,
  | 'id' | 'name' | 'kind' | 'status' | 'terminal_runtime_state' | 'terminal_process_id' | 'terminal_launch_started_at'
  | 'machine_id' | 'permission_mode' | 'active_permission_mode' | 'no_ask_user' | 'active_no_ask_user'
  | 'plugins' | 'active_plugins' | 'updated_at' | 'document'>;

export interface PatrolInput {
  session: PatrolSession;
  now: number;
  /** When the current status started (ms), or null when unknown. */
  statusSince: number | null;
  /** null when the terminal process is not tracked here (remote, app-managed or closed). */
  processAlive: boolean | null;
  /** The CLI's activity, oldest first; null when there is no readable log. */
  activity: Pick<ActivityEvent, 'kind' | 'state' | 'timestamp' | 'title'>[] | null;
  failedDeliveries: { count: number; lastError: string | null };
  queuedMessages: { count: number; oldest: number | null };
}

export function ago(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return 'less than a minute';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value) => b.includes(value));
}

function sessionChecks(input: PatrolInput, limits: PatrolLimits): PatrolCheck[] {
  const { session, now, activity } = input;
  const checks: PatrolCheck[] = [];
  const runtime = session.terminal_runtime_state;
  const open = runtime === 'running' || runtime === 'waiting' || runtime === 'starting';

  const launchedAt = parseStoredTime(session.terminal_launch_started_at);
  if (open && input.processAlive === false) {
    checks.push({ id: 'terminal', label: 'Terminal', state: 'fail', detail: 'The terminal process has ended, but the map still shows it as open.' });
  } else if (runtime === 'starting' && launchedAt && now - launchedAt > limits.launchStuckMin * 60_000) {
    checks.push({ id: 'terminal', label: 'Terminal', state: 'fail', detail: `Still starting after ${ago(now - launchedAt)}. The launch looks stuck.` });
  } else {
    checks.push({ id: 'terminal', label: 'Terminal', state: 'pass', detail: open ? 'The terminal is open.' : 'No terminal open (that is fine while idle).' });
  }

  const since = input.statusSince ?? parseStoredTime(session.updated_at);
  if (session.status === 'waiting') {
    const waited = since ? now - since : 0;
    checks.push(waited > limits.waitingLongMin * 60_000
      ? { id: 'waiting', label: 'Waiting for you', state: 'warn', detail: `It has waited for your answer for ${ago(waited)}.` }
      : { id: 'waiting', label: 'Waiting for you', state: 'pass', detail: since ? `Waiting for ${ago(waited)}.` : 'Waiting for your answer.' });
  }

  const times = (activity ?? []).map((event) => Date.parse(event.timestamp)).filter(Number.isFinite);
  const lastActivity = times.length ? Math.max(...times) : null;
  if (session.status === 'running') {
    if (lastActivity !== null && now - lastActivity > limits.silentRunningMin * 60_000) {
      checks.push({ id: 'progress', label: 'Progress', state: 'warn', detail: `Running, but nothing new for ${ago(now - lastActivity)}. It may be stuck.` });
    } else {
      checks.push({ id: 'progress', label: 'Progress', state: 'pass', detail: lastActivity !== null ? `Last step ${ago(now - lastActivity)} ago.` : 'Running.' });
    }
  }

  if (activity) {
    const tools = activity.filter((event) => event.kind === 'tool' && (event.state === 'completed' || event.state === 'failed')).slice(-limits.recentTools);
    const failed = tools.filter((event) => event.state === 'failed').length;
    if (!tools.length) {
      checks.push({ id: 'tools', label: 'Tool calls', state: 'pass', detail: 'No recent tool calls.' });
    } else {
      const ratio = failed / tools.length;
      const state: PatrolState = failed >= 5 && ratio >= 0.5 ? 'fail' : failed >= 3 || ratio >= 0.25 ? 'warn' : 'pass';
      checks.push({ id: 'tools', label: 'Tool calls', state, detail: `${tools.length - failed} of the last ${tools.length} tool calls worked.` });
    }

    const errors = activity.filter((event) => event.kind === 'process' && event.state === 'failed'
      && now - Date.parse(event.timestamp) <= limits.errorWindowHours * 3_600_000);
    const span = limits.errorWindowHours === 1 ? 'the last hour' : `the last ${limits.errorWindowHours} hours`;
    if (errors.length) {
      const last = errors[errors.length - 1];
      checks.push({
        id: 'errors', label: 'Errors', state: errors.length >= 3 ? 'fail' : 'warn',
        detail: `${errors.length} error${errors.length === 1 ? '' : 's'} in ${span} (latest: ${last.title}, ${ago(now - Date.parse(last.timestamp))} ago).`,
      });
    } else {
      checks.push({ id: 'errors', label: 'Errors', state: 'pass', detail: `No errors in ${span}.` });
    }
  }

  const { failedDeliveries, queuedMessages } = input;
  const queuedFor = queuedMessages.oldest ? now - queuedMessages.oldest : 0;
  if (failedDeliveries.count) {
    checks.push({
      id: 'messages', label: 'Messages', state: 'warn',
      detail: `${failedDeliveries.count} message deliver${failedDeliveries.count === 1 ? 'y' : 'ies'} failed today${failedDeliveries.lastError ? `: ${failedDeliveries.lastError.slice(0, 140)}` : '.'}`,
    });
  } else if (queuedMessages.count && queuedFor > limits.queuedLongMin * 60_000) {
    checks.push({ id: 'messages', label: 'Messages', state: 'warn', detail: `${queuedMessages.count} message${queuedMessages.count === 1 ? ' has' : 's have'} waited ${ago(queuedFor)} to be delivered.` });
  } else {
    checks.push({ id: 'messages', label: 'Messages', state: 'pass', detail: queuedMessages.count ? `${queuedMessages.count} message${queuedMessages.count === 1 ? '' : 's'} on the way.` : 'Messages are flowing.' });
  }

  if (open) {
    const drift: string[] = [];
    if (session.active_permission_mode && session.active_permission_mode !== session.permission_mode) drift.push('permissions');
    if (session.active_no_ask_user !== null && session.active_no_ask_user !== undefined && session.active_no_ask_user !== session.no_ask_user) drift.push('questions setting');
    if (session.active_plugins && !sameSet(session.active_plugins, session.plugins.map((plugin) => plugin.key))) drift.push('plugins');
    checks.push(drift.length
      ? { id: 'settings', label: 'Settings', state: 'warn', detail: `Restart the terminal to use the new ${drift.join(' and ')}.` }
      : { id: 'settings', label: 'Settings', state: 'pass', detail: 'The terminal uses the current settings.' });
  }
  return checks;
}

function documentChecks(session: PatrolSession): PatrolCheck[] {
  const source = session.document?.source;
  if (!source) return [{ id: 'document', label: 'Document', state: 'pass', detail: 'The document is saved.' }];
  return [source.error
    ? { id: 'source', label: 'File sync', state: 'fail', detail: `Cannot follow ${source.path}: ${source.error}` }
    : { id: 'source', label: 'File sync', state: 'pass', detail: `Follows ${source.path}.` }];
}

/** Pure: turns what is known about a node into a report. */
export function inspectSession(input: PatrolInput, settings: PatrolSettings = DEFAULT_PATROL_SETTINGS): PatrolReport {
  const isDocument = input.session.kind === 'document';
  const checks = (isDocument ? documentChecks(input.session) : sessionChecks(input, settings.limits))
    .filter((check) => settings.checks[check.id as PatrolCheckId] !== false);
  const fail = checks.find((check) => check.state === 'fail');
  const warn = checks.find((check) => check.state === 'warn');
  const verdict: PatrolVerdict = fail ? 'problem' : warn ? 'attention' : 'healthy';
  return {
    session_id: input.session.id,
    name: input.session.name,
    kind: isDocument ? 'document' : 'session',
    verdict,
    summary: (fail ?? warn)?.detail ?? (!checks.length ? 'All checks are turned off in Patrol settings.' : isDocument ? 'The document looks good.' : 'All checks passed.'),
    checks,
    checked_at: new Date(input.now).toISOString(),
  };
}

export async function patrolSession(
  session: SessionWithAgents,
  readActivity: typeof readCliActivity = readCliActivity,
  now = Date.now(),
  settings: PatrolSettings = readPatrolSettings(session.tab_id),
): Promise<PatrolReport> {
  const db = getDb();
  const status = db.prepare(
    `SELECT occurred_at FROM session_activity_events
      WHERE session_id = ? AND kind = 'status' AND state = ?
      ORDER BY occurred_at DESC LIMIT 1`,
  ).get(session.id, session.status) as { occurred_at: string } | undefined;
  const failed = db.prepare(
    `SELECT COUNT(*) AS count, (SELECT error FROM message_deliveries WHERE session_id = ? AND status = 'failed' ORDER BY started_at DESC LIMIT 1) AS last_error
       FROM message_deliveries WHERE session_id = ? AND status = 'failed' AND started_at >= ?`,
  ).get(session.id, session.id, new Date(now - DELIVERY_WINDOW_MS).toISOString()) as { count: number; last_error: string | null };
  const queued = db.prepare(
    `SELECT COUNT(*) AS count, MIN(created_at) AS oldest FROM session_messages
      WHERE to_session_id = ? AND status = 'queued'`,
  ).get(session.id) as { count: number; oldest: string | null };
  const tracked = !session.machine_id && session.terminal_process_id && session.terminal_runtime_state !== 'inactive';
  let activity: PatrolInput['activity'] = null;
  if (session.kind !== 'document' && session.copilot_session_id) {
    const read = await readActivity(session.copilot_session_id, sessionCli(session));
    if (read.status !== 'unavailable') activity = read.events;
  }
  return inspectSession({
    session,
    now,
    statusSince: status ? parseStoredTime(status.occurred_at) || null : null,
    processAlive: tracked ? pidAlive(session.terminal_process_id) : null,
    activity,
    failedDeliveries: { count: failed.count, lastError: failed.last_error },
    queuedMessages: { count: queued.count, oldest: queued.oldest ? parseStoredTime(queued.oldest) || null : null },
  }, settings);
}

export function createPatrolHandler(getSession: (id: string) => SessionWithAgents | null): RequestHandler {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = typeof req.params.id === 'string' ? getSession(req.params.id) : null;
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    try {
      res.json(await patrolSession(session));
    } catch {
      res.status(503).json({ error: 'Could not check this session. Please retry.' });
    }
  };
}

/** GET and PUT /api/tabs/:id/patrol-settings */
export function createPatrolSettingsHandlers(): { get: RequestHandler; put: RequestHandler } {
  const tabExists = (id: unknown) => typeof id === 'string' && !!getDb().prepare('SELECT 1 FROM tabs WHERE id = ?').get(id);
  return {
    get: (req, res) => {
      if (!tabExists(req.params.id)) return void res.status(404).json({ error: 'Project not found' });
      res.json(readPatrolSettings(req.params.id as string));
    },
    put: (req, res) => {
      if (!tabExists(req.params.id)) return void res.status(404).json({ error: 'Project not found' });
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        return void res.status(400).json({ error: 'Send the patrol settings as a JSON object.' });
      }
      res.json(savePatrolSettings(req.params.id as string, req.body));
    },
  };
}
