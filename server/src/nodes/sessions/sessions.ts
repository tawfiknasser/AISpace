import fs from 'fs';
import { claudeConversationExists } from '../../cli/claude-history';
import { cliDefaults } from '../../cli/cli-defaults';
import path from 'path';
import { getDb } from '../../db/db';
import { findFreeSpot } from '../../projects/map-space';
import { v4 as uuid } from 'uuid';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { getCopilotSession } from '../../cli/copilot-store';
import { getReposForSession } from '../../projects/repos';
import type { ContextLink } from '../../relationships/context';
import { copySessionPlugins, getSessionPlugins, type SessionPluginRef } from '../../instructions/plugins';
import { copySessionInjectors, getSessionInjectors, type InjectorRef } from '../../instructions/injectors';

const run = promisify(execFile);

export type SessionStatus = 'idle' | 'running' | 'waiting';
export type TerminalRuntimeState = 'inactive' | 'starting' | 'running' | 'waiting';

export interface Session {
  id: string;
  kind?: 'session' | 'document';
  name: string;
  status: SessionStatus;
  shell: string;
  /** Which coding CLI runs this session. copilot_session_id holds that CLI's conversation id. */
  cli?: SessionCli;
  copilot_session_id: string | null;
  copilot_workspace_id: string | null;
  copilot_app_managed: number;
  terminal_window_id: number | null;
  terminal_runtime_state: TerminalRuntimeState;
  terminal_launch_generation: number;
  terminal_launch_started_at: string | null;
  terminal_runtime_id: string | null;
  terminal_process_id: number | null;
  terminal_process_started_at: string | null;
  permission_mode: PermissionMode;
  no_ask_user: number;
  active_permission_mode: PermissionMode | null;
  active_no_ask_user: number | null;
  active_plugin_keys: string | null;
  /** Remote machine that runs this session's background work; null runs here. */
  machine_id?: string | null;
  /** JSON list of extra folders this session's Copilot may use (for example a scheduled agent's folder). */
  allowed_dirs?: string | null;
  /** Copilot model for this session's wakes and terminal; null uses Copilot's default. */
  model?: string | null;
  /** Copilot reasoning effort; null uses the model's default. */
  reasoning_effort?: string | null;
  /** 1 when the user muted this session's status-change notifications. */
  notifications_muted?: number;
  /** Card size the user picked on the map; null is the default (medium). */
  card_size?: string | null;
  /** Card background color the user picked on the map; null is the default. */
  card_color?: string | null;
  container_id: string | null;
  tab_id: string | null;
  /** Set on the hidden session that is a space scheduled agent's identity (its links and token). */
  scheduled_agent_id?: string | null;
  position_x: number;
  position_y: number;
  created_at: string;
  updated_at: string;
}

export const SESSION_CLIS = ['copilot', 'claude'] as const;
export type SessionCli = typeof SESSION_CLIS[number];

export function isSessionCli(value: unknown): value is SessionCli {
  return typeof value === 'string' && (SESSION_CLIS as readonly string[]).includes(value);
}

export function sessionCli(session: Pick<Session, 'cli'> | null | undefined): SessionCli {
  return session?.cli === 'claude' ? 'claude' : 'copilot';
}

/**
 * Whether the session's CLI can no longer change. A Claude session gets its
 * conversation id before Claude runs, so it counts only once Claude saved it.
 */
export function isCliLocked(session: Pick<Session, 'cli' | 'copilot_session_id'>): boolean {
  if (!session.copilot_session_id) return false;
  return sessionCli(session) === 'claude' ? claudeConversationExists(session.copilot_session_id) : true;
}

export type PermissionMode =
  | 'ask'
  | 'assisted'
  | 'workspace_tools'
  | 'workspace_tools_network'
  | 'full_access';

export interface CreateSessionOptions {
  name: string;
  posX?: number;
  posY?: number;
  tabId?: string;
  permissionMode?: PermissionMode;
  noAskUser?: boolean;
  cli?: SessionCli;
}

export interface SessionPermissionSettings {
  permissionMode: PermissionMode;
  noAskUser: boolean;
  /** Plugin keys passed to this launch with --plugin-dir. */
  pluginKeys?: string[];
}

export interface SessionTerminalLaunchIdentity {
  runtimeId?: string | null;
  windowId?: number | null;
  startedAt?: string;
}

export interface SessionTerminalProcessIdentity {
  processId: number;
  startedAt: string;
}

export type SessionTerminalWindowAttachment =
  | { ok: true; session: SessionWithAgents }
  | {
      ok: false;
      reason: 'not_found' | 'stale_generation' | 'window_in_use';
      conflictingSessionId?: string;
    };

export interface DuplicateTerminalWindowBinding {
  windowId: number;
  sessionIds: string[];
}

export interface ReviewActivity {
  review_id: string;
  action: 'revision' | 'comments' | null;
  model: string | null;
  started_at: string | null;
}

export interface DocumentSourceSummary {
  path: string;
  mode: 'working' | 'remote';
  repo: string | null;
  branch: string | null;
  commit: string | null;
  synced_at: string | null;
  error: string | null;
}

export interface SessionWithAgents extends Session {
  /** Set once the session's first conversation exists; its CLI can no longer change. */
  cli_locked?: boolean;
  document?: { version: number; preview: string; line_count: number; source?: DocumentSourceSummary | null };
  /** Set while an AI review reply or revision is running for this node. */
  review_activity?: ReviewActivity | null;
  agents: SessionAgent[];
  plugins: SessionPluginRef[];
  /** Injectors attached to this session, in order. */
  injectors: InjectorRef[];
  /** Plugins the running terminal was launched with; null when unknown or inactive. */
  active_plugins: string[] | null;
  branch: string | null;
  branch_source: SessionBranchSource | null;
  branch_repository: string | null;
  branch_repo_path: string | null;
  /** Set on a project's captain session, which reads the whole space. */
  captain?: boolean;
}

export type SessionBranchSource = 'copilot' | 'linked_repo';

export interface SessionBranchInfo {
  name: string;
  source: SessionBranchSource;
  repository: string | null;
  repo_path: string | null;
}

export interface SessionAgent {
  agent_id: string;
  agent_name: string;
  agent_color: string;
  agent_description: string | null;
  agent_persona: string | null;
  agent_focus: string | null;
  agent_style: string | null;
  agent_is_merged: number;
  role: 'primary' | 'sub';
  status: 'idle' | 'running' | 'waiting';
}

export type ForkedContextLink = ContextLink;

export interface ForkSessionResult {
  session: SessionWithAgents;
  links: ForkedContextLink[];
  affectedTargetIds: string[];
  inheritedSourceHistory: boolean;
}

interface ForkOptions {
  sourceCopilotSessionId?: string | null;
  sourceMaxTurnIndex?: number | null;
}

const SESSION_COLUMNS =
  'id, kind, name, status, shell, cli, copilot_session_id, copilot_workspace_id, copilot_app_managed, terminal_window_id, terminal_runtime_state, terminal_launch_generation, terminal_launch_started_at, terminal_runtime_id, terminal_process_id, terminal_process_started_at, permission_mode, no_ask_user, active_permission_mode, active_no_ask_user, active_plugin_keys, machine_id, allowed_dirs, model, reasoning_effort, notifications_muted, card_size, card_color, scheduled_agent_id, container_id, tab_id, position_x, position_y, created_at, updated_at';

export const TERMINAL_STARTUP_GRACE_MS = 20_000;

export function hasManagedTerminalRuntime(
  session: Pick<Session, 'copilot_app_managed' | 'terminal_runtime_state'>
): boolean {
  return session.copilot_app_managed === 0 && session.terminal_runtime_state !== 'inactive';
}

export function isTerminalStartupGraceActive(
  session: Pick<Session, 'terminal_runtime_state' | 'terminal_launch_started_at'>,
  nowMs = Date.now()
): boolean {
  if (session.terminal_runtime_state !== 'starting' || !session.terminal_launch_started_at) {
    return false;
  }
  const startedAt = Date.parse(session.terminal_launch_started_at);
  return Number.isFinite(startedAt) && nowMs - startedAt < TERMINAL_STARTUP_GRACE_MS;
}

const sessionBranchCache = new Map<string, SessionBranchInfo | null>();
const sessionBranchRefreshGeneration = new Map<string, number>();
const localRepoBranchCache = new Map<string, {
  expiresAt: number;
  value: string | null;
  pending?: Promise<string | null>;
}>();
const LOCAL_REPO_BRANCH_CACHE_MS = 5000;
const GIT_BRANCH_TIMEOUT_MS = 2000;

function branchFields(info: SessionBranchInfo | null) {
  return {
    branch: info?.name ?? null,
    branch_source: info?.source ?? null,
    branch_repository: info?.repository ?? null,
    branch_repo_path: info?.repo_path ?? null,
  };
}

function withSessionDetails(session: Session): SessionWithAgents {
  const row = session.kind === 'document' ? getDb().prepare(`
    SELECT version, substr(content, 1, 180) AS preview,
      length(content) - length(replace(content, char(10), '')) + 1 AS line_count,
      source_path, source_mode, source_repo, source_branch, source_commit, source_synced_at, source_error
    FROM markdown_documents WHERE session_id = ?
  `).get(session.id) as (Omit<NonNullable<SessionWithAgents['document']>, 'source'> & {
    source_path: string | null; source_mode: 'working' | 'remote' | null; source_repo: string | null;
    source_branch: string | null; source_commit: string | null; source_synced_at: string | null; source_error: string | null;
  }) | undefined : undefined;
  const document = row ? {
    version: row.version, preview: row.preview, line_count: row.line_count,
    source: row.source_path ? {
      path: row.source_path, mode: row.source_mode ?? 'working', repo: row.source_repo, branch: row.source_branch,
      commit: row.source_commit, synced_at: row.source_synced_at, error: row.source_error,
    } : null,
  } : undefined;
  const review_activity = (getDb().prepare(`
    SELECT r.id AS review_id, rr.active_action AS action, run.model AS model, run.started_at AS started_at
    FROM session_reviews r
    JOIN session_review_rounds rr ON rr.review_id = r.id AND rr.state = 'running'
    LEFT JOIN session_review_runs run ON run.round_id = rr.id AND run.state = 'running'
    WHERE r.session_id = ? LIMIT 1
  `).get(session.id) as ReviewActivity | undefined) ?? null;
  return {
    ...session,
    ...(document ? { document } : {}),
    review_activity,
    ...branchFields(sessionBranchCache.get(session.id) ?? null),
    agents: getSessionAgents(session.id),
    plugins: getSessionPlugins(session.id),
    injectors: getSessionInjectors(session.id),
    active_plugins: parsePluginKeys(session.active_plugin_keys),
    ...(session.kind !== 'document' && isCliLocked(session) ? { cli_locked: true } : {}),
    ...(session.kind !== 'document' && getDb().prepare('SELECT 1 FROM tab_captains WHERE session_id = ?').get(session.id)
      ? { captain: true } : {}),
  };
}

function parsePluginKeys(value: string | null): string[] | null {
  if (value === null) return null;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((key) => typeof key === 'string') : null;
  } catch {
    return null;
  }
}

function normalizeBranch(value: string | null | undefined): string | null {
  const branch = value?.trim();
  if (!branch || branch === 'HEAD') return null;
  return branch;
}

async function readLocalRepoBranch(repoPath: string): Promise<string | null> {
  const cached = localRepoBranchCache.get(repoPath);
  const now = Date.now();
  if (cached) {
    if (cached.pending) return cached.pending;
    if (cached.expiresAt > now) return cached.value;
  }

  const pending = run(
    'git',
    ['-C', repoPath, 'symbolic-ref', '--quiet', '--short', 'HEAD'],
    { encoding: 'utf8', timeout: GIT_BRANCH_TIMEOUT_MS, maxBuffer: 32 * 1024 }
  )
    .then(({ stdout }) => normalizeBranch(stdout))
    .catch(() => null)
    .then((value) => {
      localRepoBranchCache.set(repoPath, {
        value,
        expiresAt: Date.now() + LOCAL_REPO_BRANCH_CACHE_MS,
      });
      return value;
    });

  localRepoBranchCache.set(repoPath, { value: cached?.value ?? null, expiresAt: 0, pending });
  return pending;
}

async function resolveBranchForSession(session: Session): Promise<SessionBranchInfo | null> {
  if (session.kind === 'document') return null;
  if (session.copilot_session_id) {
    const copilot = getCopilotSession(session.copilot_session_id);
    const branch = normalizeBranch(copilot?.branch);
    if (branch) {
      return {
        name: branch,
        source: 'copilot',
        repository: copilot?.repository ?? null,
        repo_path: null,
      };
    }
  }

  for (const repo of getReposForSession(session.id)) {
    if (repo.source !== 'local') continue;
    const branch = await readLocalRepoBranch(repo.repo_path);
    if (!branch) continue;
    return {
      name: branch,
      source: 'linked_repo',
      repository: repo.remote_url || repo.name || null,
      repo_path: repo.repo_path,
    };
  }

  return null;
}

function sameBranch(a: SessionBranchInfo | null, b: SessionBranchInfo | null): boolean {
  return (
    a?.name === b?.name &&
    a?.source === b?.source &&
    a?.repository === b?.repository &&
    a?.repo_path === b?.repo_path
  );
}

export async function refreshSessionBranchInfo(sessionId: string): Promise<{
  session: SessionWithAgents | null;
  changed: boolean;
}> {
  const generation = (sessionBranchRefreshGeneration.get(sessionId) ?? 0) + 1;
  sessionBranchRefreshGeneration.set(sessionId, generation);
  const db = getDb();
  const session = db
    .prepare(`SELECT ${SESSION_COLUMNS} FROM sessions WHERE id = ?`)
    .get(sessionId) as Session | undefined;

  if (!session) {
    const changed = sessionBranchCache.delete(sessionId);
    return { session: null, changed };
  }

  const previous = sessionBranchCache.get(sessionId) ?? null;
  const hadPrevious = sessionBranchCache.has(sessionId);
  const next = await resolveBranchForSession(session);
  if (sessionBranchRefreshGeneration.get(sessionId) !== generation) {
    return { session: getSession(sessionId), changed: false };
  }
  if (!getSession(sessionId)) {
    sessionBranchCache.delete(sessionId);
    sessionBranchRefreshGeneration.delete(sessionId);
    return { session: null, changed: false };
  }
  const changed = !sameBranch(previous, next) && (hadPrevious || next !== null);
  sessionBranchCache.set(sessionId, next);

  return { session: getSession(sessionId), changed };
}

export function clearSessionBranchInfo(sessionId: string): void {
  sessionBranchRefreshGeneration.set(
    sessionId,
    (sessionBranchRefreshGeneration.get(sessionId) ?? 0) + 1
  );
  sessionBranchCache.delete(sessionId);
}

export function getAllSessions(): SessionWithAgents[] {
  const db = getDb();
  const sessions = db
    .prepare(`SELECT ${SESSION_COLUMNS} FROM sessions ORDER BY created_at DESC`)
    .all() as Session[];

  return sessions.map(withSessionDetails);
}

export function getSession(id: string): SessionWithAgents | null {
  const db = getDb();
  const session = db
    .prepare(`SELECT ${SESSION_COLUMNS} FROM sessions WHERE id = ?`)
    .get(id) as Session | undefined;
  if (!session) return null;
  return withSessionDetails(session);
}

/** Token is deliberately excluded from API payloads; read it explicitly. */
export function getSessionToken(id: string): string | null {
  const db = getDb();
  const row = db.prepare('SELECT token FROM sessions WHERE id = ?').get(id) as
    | { token: string | null }
    | undefined;
  return row?.token ?? null;
}

/** Resolve the session that owns an agent token. */
export function getSessionByToken(token: string): SessionWithAgents | null {
  const db = getDb();
  const row = db.prepare('SELECT id FROM sessions WHERE token = ?').get(token) as
    | { id: string }
    | undefined;
  if (!row) return null;
  return getSession(row.id);
}

function getSessionAgents(sessionId: string): SessionAgent[] {
  const db = getDb();
  return db.prepare(`
    SELECT sa.agent_id,
           a.name as agent_name,
           a.color as agent_color,
           a.description as agent_description,
           a.persona as agent_persona,
           a.focus as agent_focus,
           a.style as agent_style,
           a.is_merged as agent_is_merged,
           sa.role, sa.status
    FROM session_agents sa
    JOIN agents a ON sa.agent_id = a.id
    WHERE sa.session_id = ?
  `).all(sessionId) as SessionAgent[];
}

export function createSession(
  nameOrOptions: string | CreateSessionOptions,
  posX?: number,
  posY?: number,
  tabId?: string
): SessionWithAgents {
  const db = getDb();
  const options: CreateSessionOptions = typeof nameOrOptions === 'string'
    ? { name: nameOrOptions, posX, posY, tabId }
    : nameOrOptions;
  const defaults = cliDefaults();
  const cli = options.cli ?? defaults.cli;
  const id = uuid();
  const x = options.posX ?? 100 + Math.random() * 400;
  const y = options.posY ?? 100 + Math.random() * 300;

  const tab =
    options.tabId ?? (db.prepare('SELECT id FROM tabs WHERE is_general = 1').get() as { id: string }).id;

  db.prepare(
    `INSERT INTO sessions
      (id, name, position_x, position_y, token, tab_id, permission_mode, no_ask_user, cli)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    options.name,
    x,
    y,
    uuid(),
    tab,
    options.permissionMode ?? 'ask',
    options.noAskUser ? 1 : 0,
    cli
  );
  if (cli === 'claude' && defaults.projectDirs.length) setSessionAllowedDirs(id, defaults.projectDirs);

  return getSession(id)!;
}

/**
 * Branch a session's control-plane state into a fresh Copilot session.
 *
 * Runtime identity is deliberately not copied: the fork gets its own token,
 * terminal and Copilot conversation. Configuration and graph relationships are
 * copied atomically so clients never observe a half-forked session.
 */
export function forkSession(sourceId: string, options: ForkOptions = {}): ForkSessionResult | null {
  const db = getDb();
  const source = getSession(sourceId);
  if (!source) return null;
  if (source.kind === 'document') throw new Error('Markdown documents cannot be forked as CLI sessions');

  const result = db.transaction((): ForkSessionResult => {
    const id = uuid();
    const baseName = `${source.name} (Fork)`;
    let name = baseName;
    let suffix = 2;
    const nameExists = db.prepare(
      'SELECT 1 FROM sessions WHERE tab_id IS ? AND name = ?'
    );
    while (nameExists.get(source.tab_id, name)) {
      name = `${baseName} ${suffix++}`;
    }

    // Beside the source, clear of every other card, inside the source's container if it has one.
    const position = findFreeSpot({
      tabId: source.tab_id,
      near: { x: source.position_x + 300, y: source.position_y },
      containerId: source.container_id,
      kind: source.kind === 'document' ? 'document' : 'session',
    }) ?? { posX: source.position_x + 300, posY: source.position_y };

    db.prepare(
      `INSERT INTO sessions
        (id, name, status, shell, cli, permission_mode, no_ask_user,
         container_id, tab_id, position_x, position_y, token)
       VALUES (?, ?, 'idle', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      name,
      source.shell,
      sessionCli(source),
      source.permission_mode,
      source.no_ask_user,
      source.container_id,
      source.tab_id,
      position.posX,
      position.posY,
      uuid()
    );

    db.prepare(
      `INSERT INTO session_agents (session_id, agent_id, role, status)
       SELECT ?, agent_id, role, 'idle'
       FROM session_agents
       WHERE session_id = ?`
    ).run(id, sourceId);

    db.prepare(
      `INSERT INTO allowed_subagents (session_id, agent_type)
       SELECT ?, agent_type
       FROM allowed_subagents
       WHERE session_id = ?`
    ).run(id, sourceId);

    copySessionPlugins(sourceId, id);
    copySessionInjectors(sourceId, id);
    db.prepare(
      `INSERT OR IGNORE INTO session_disabled_skills (session_id, skill_name)
       SELECT ?, skill_name FROM session_disabled_skills WHERE session_id = ?`
    ).run(id, sourceId);

    const sourceContainer = source.container_id
      ? db.prepare('SELECT kind FROM containers WHERE id = ?').get(source.container_id) as { kind: string } | undefined
      : undefined;
    const isolated = sourceContainer?.kind === 'boundary';
    const existingLinks = isolated ? [] : db.prepare(
      `SELECT source_session_id, target_session_id, link_type,
              source_copilot_session_id, max_turn_index, is_fork_origin, custom_name, custom_definition
       FROM context_links
       WHERE (source_session_id = ? OR target_session_id = ?)
         AND is_fork_origin = 0`
    ).all(sourceId, sourceId) as Omit<ForkedContextLink, 'id' | 'created_at'>[];

    const insertLink = db.prepare(
      `INSERT INTO context_links
        (id, source_session_id, target_session_id, link_type,
         source_copilot_session_id, max_turn_index, is_fork_origin, custom_name, custom_definition)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const linkIds: string[] = [];

    for (const link of existingLinks) {
      const linkId = uuid();
      insertLink.run(
        linkId,
        link.source_session_id === sourceId ? id : link.source_session_id,
        link.target_session_id === sourceId ? id : link.target_session_id,
        link.link_type,
        link.source_copilot_session_id,
        link.max_turn_index,
        link.is_fork_origin,
        link.custom_name,
        link.custom_definition
      );
      linkIds.push(linkId);
    }

    // A normal fork starts with the source conversation as its branch point.
    // Boundary containers prohibit all inherited session history.
    if (!isolated) {
      const sourceLinkId = uuid();
      insertLink.run(
        sourceLinkId,
        sourceId,
        id,
        'full_history',
        options.sourceCopilotSessionId ?? null,
        options.sourceMaxTurnIndex ?? null,
        1,
        '',
        ''
      );
      linkIds.push(sourceLinkId);
    }

    const placeholders = linkIds.map(() => '?').join(', ');
    const links = linkIds.length
      ? db.prepare(
          `SELECT id, source_session_id, target_session_id, link_type,
                  source_copilot_session_id, max_turn_index, is_fork_origin, created_at, custom_name, custom_definition
           FROM context_links
           WHERE id IN (${placeholders})`
        ).all(...linkIds) as ForkedContextLink[]
      : [];

    return {
      session: getSession(id)!,
      links,
      affectedTargetIds: [...new Set(links.map((link) => link.target_session_id))],
      inheritedSourceHistory: !isolated,
    };
  })();

  return result;
}

export function updateSession(id: string, updates: Partial<Pick<Session, 'name' | 'status' | 'position_x' | 'position_y' | 'copilot_session_id' | 'cli' | 'permission_mode' | 'no_ask_user' | 'model' | 'reasoning_effort' | 'notifications_muted' | 'card_size' | 'card_color'>>): SessionWithAgents | null {
  const db = getDb();
  const fields: string[] = [];
  const values: any[] = [];

  if (updates.name !== undefined) { fields.push('name = ?'); values.push(updates.name); }
  if (updates.status !== undefined) { fields.push('status = ?'); values.push(updates.status); }
  if (updates.copilot_session_id !== undefined) { fields.push('copilot_session_id = ?'); values.push(updates.copilot_session_id); }
  if (updates.cli !== undefined) { fields.push('cli = ?'); values.push(updates.cli); }
  if (updates.permission_mode !== undefined) { fields.push('permission_mode = ?'); values.push(updates.permission_mode); }
  if (updates.no_ask_user !== undefined) { fields.push('no_ask_user = ?'); values.push(updates.no_ask_user); }
  if (updates.position_x !== undefined) { fields.push('position_x = ?'); values.push(updates.position_x); }
  if (updates.position_y !== undefined) { fields.push('position_y = ?'); values.push(updates.position_y); }
  if (updates.model !== undefined) { fields.push('model = ?'); values.push(updates.model || null); }
  if (updates.reasoning_effort !== undefined) { fields.push('reasoning_effort = ?'); values.push(updates.reasoning_effort || null); }
  if (updates.notifications_muted !== undefined) { fields.push('notifications_muted = ?'); values.push(updates.notifications_muted ? 1 : 0); }
  // Card look is not activity, so it leaves updated_at (shown as "last active") alone.
  const lookOnly = fields.length === 0;
  if (updates.card_size !== undefined) { fields.push('card_size = ?'); values.push(updates.card_size); }
  if (updates.card_color !== undefined) { fields.push('card_color = ?'); values.push(updates.card_color); }

  if (fields.length === 0) return getSession(id);

  if (!lookOnly) fields.push("updated_at = datetime('now')");
  values.push(id);

  db.prepare(`UPDATE sessions SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  return getSession(id);
}

export const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

/** Why a model or reasoning effort is not usable, or null. Empty values and null mean "Copilot's default". */
export function modelSettingsError(model: unknown, effort: unknown): string | null {
  if (model !== undefined && model !== null && model !== '') {
    if (typeof model !== 'string' || model.length > 100 || !/^[\w.\-:]+$/.test(model)) return 'That model name is not valid.';
  }
  if (effort !== undefined && effort !== null && effort !== '') {
    if (typeof effort !== 'string' || !(REASONING_EFFORTS as readonly string[]).includes(effort)) {
      return `Reasoning effort must be one of: ${REASONING_EFFORTS.join(', ')}.`;
    }
  }
  return null;
}

/** Copilot flags for the session's chosen model and effort. */
export function copilotModelArgs(session: Pick<Session, 'model' | 'reasoning_effort'> | null | undefined): string[] {
  if (!session) return [];
  return [
    ...(session.model ? ['--model', session.model] : []),
    ...(session.reasoning_effort ? ['--reasoning-effort', session.reasoning_effort] : []),
  ];
}

export function setSessionAllowedDirs(id: string, dirs: readonly string[]): SessionWithAgents | null {
  getDb().prepare("UPDATE sessions SET allowed_dirs = ?, updated_at = datetime('now') WHERE id = ?")
    .run(dirs.length ? JSON.stringify(dirs) : null, id);
  return getSession(id);
}

/** Extra folders passed to this computer's Copilot with --add-dir; folders that no longer exist are skipped. */
export function sessionAllowedDirs(session: Pick<Session, 'allowed_dirs' | 'machine_id'>): string[] {
  if (session.machine_id || !session.allowed_dirs) return [];
  try {
    const dirs = JSON.parse(session.allowed_dirs);
    return Array.isArray(dirs)
      ? dirs.filter((dir): dir is string => typeof dir === 'string' && path.isAbsolute(dir) && fs.existsSync(dir))
      : [];
  } catch { return []; }
}

export function markSessionTerminalStarted(
  id: string,
  launchedWith?: SessionPermissionSettings,
  identity: SessionTerminalLaunchIdentity = {}
): SessionWithAgents | null {
  const db = getDb();
  const startedAt = identity.startedAt ?? new Date().toISOString();
  const result = db.prepare(`
    UPDATE sessions
    SET status = 'running',
        terminal_window_id = ?,
        terminal_runtime_state = 'starting',
        terminal_launch_generation = terminal_launch_generation + 1,
        terminal_launch_started_at = ?,
        terminal_runtime_id = ?,
        terminal_process_id = NULL,
        terminal_process_started_at = NULL,
        active_permission_mode = COALESCE(?, permission_mode),
        active_no_ask_user = COALESCE(?, no_ask_user),
        active_plugin_keys = ?,
        updated_at = datetime('now')
    WHERE id = ?
  `).run(
    identity.windowId ?? null,
    startedAt,
    identity.runtimeId ?? null,
    launchedWith?.permissionMode ?? null,
    launchedWith === undefined ? null : launchedWith.noAskUser ? 1 : 0,
    launchedWith?.pluginKeys ? JSON.stringify(launchedWith.pluginKeys) : null,
    id
  );
  return result.changes === 0 ? null : getSession(id);
}

/** Attach a macOS Terminal window only to the launch generation that created it. */
export function recordSessionTerminalWindow(
  id: string,
  generation: number,
  windowId: number
): SessionTerminalWindowAttachment {
  if (!Number.isSafeInteger(windowId) || windowId <= 0) {
    throw new Error('Invalid Terminal window id.');
  }

  const db = getDb();
  const result = db.prepare(
    `UPDATE sessions
     SET terminal_window_id = ?,
         updated_at = datetime('now')
     WHERE id = ?
       AND terminal_launch_generation = ?
       AND terminal_runtime_state = 'starting'
       AND NOT EXISTS (
         SELECT 1
         FROM sessions AS owner
         WHERE owner.id != ?
           AND owner.terminal_window_id = ?
           AND owner.terminal_runtime_state != 'inactive'
       )`
  ).run(windowId, id, generation, id, windowId);

  if (result.changes > 0) {
    const session = getSession(id);
    return session
      ? { ok: true, session }
      : { ok: false, reason: 'not_found' };
  }

  const conflicting = db.prepare(
    `SELECT id
     FROM sessions
     WHERE id != ?
       AND terminal_window_id = ?
       AND terminal_runtime_state != 'inactive'
     LIMIT 1`
  ).get(id, windowId) as { id: string } | undefined;
  if (conflicting) {
    return {
      ok: false,
      reason: 'window_in_use',
      conflictingSessionId: conflicting.id,
    };
  }

  const current = db.prepare(
    'SELECT terminal_launch_generation, terminal_runtime_state FROM sessions WHERE id = ?'
  ).get(id) as Pick<Session, 'terminal_launch_generation' | 'terminal_runtime_state'> | undefined;
  return current
    ? { ok: false, reason: 'stale_generation' }
    : { ok: false, reason: 'not_found' };
}

function hasActiveFlowExecution(sessionId: string): boolean {
  return Boolean(getDb().prepare(
    `SELECT 1
     FROM agent_flow_node_runs nr
     JOIN agent_flow_runs r ON r.id = nr.run_id
     WHERE nr.session_id = ?
       AND nr.status = 'running'
       AND r.status IN ('running', 'paused')
     UNION ALL
     SELECT 1 FROM message_deliveries WHERE session_id = ? AND status = 'running'
     LIMIT 1`
  ).get(sessionId, sessionId));
}

function derivedSessionStatus(
  terminalState: TerminalRuntimeState,
  flowActive: boolean
): SessionStatus {
  if (flowActive || terminalState === 'starting' || terminalState === 'running') {
    return 'running';
  }
  return terminalState === 'waiting' ? 'waiting' : 'idle';
}

/**
 * Reconcile the public session status from independently tracked native-terminal
 * and headless flow runtimes.
 */
export function syncSessionRuntimeStatus(id: string): SessionWithAgents | null {
  const db = getDb();
  const current = db.prepare(
    'SELECT terminal_runtime_state FROM sessions WHERE id = ?'
  ).get(id) as { terminal_runtime_state: TerminalRuntimeState } | undefined;
  if (!current) return null;
  const status = derivedSessionStatus(
    current.terminal_runtime_state,
    hasActiveFlowExecution(id)
  );
  db.prepare(
    `UPDATE sessions SET status = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(status, id);
  db.prepare('UPDATE session_agents SET status = ? WHERE session_id = ?').run(status, id);
  return getSession(id);
}

/** Persist the exact process identity for the current Windows launch generation. */
export function recordSessionTerminalProcess(
  id: string,
  generation: number,
  identity: SessionTerminalProcessIdentity
): SessionWithAgents | null {
  const result = getDb().prepare(
    `UPDATE sessions
     SET terminal_process_id = ?,
         terminal_process_started_at = ?,
         updated_at = datetime('now')
     WHERE id = ?
       AND terminal_launch_generation = ?
       AND terminal_runtime_state != 'inactive'
       AND (
         terminal_process_id IS NOT ?
         OR terminal_process_started_at IS NOT ?
       )`
  ).run(
    identity.processId,
    identity.startedAt,
    id,
    generation,
    identity.processId,
    identity.startedAt
  );
  return result.changes === 0 ? null : getSession(id);
}

/** Record a live observation without allowing stale polls to mutate a relaunch. */
export function markSessionTerminalObserved(
  id: string,
  generation: number,
  status: Exclude<TerminalRuntimeState, 'inactive' | 'starting'>
): SessionWithAgents | null {
  const result = getDb().prepare(
    `UPDATE sessions
     SET terminal_runtime_state = ?,
         updated_at = datetime('now')
     WHERE id = ?
       AND terminal_launch_generation = ?
       AND terminal_runtime_state != 'inactive'
       AND terminal_runtime_state != ?`
  ).run(status, id, generation, status);
  return result.changes === 0 ? null : syncSessionRuntimeStatus(id);
}

/** Keep the canvas session while detaching the exact native runtime generation. */
export function markSessionTerminalClosed(
  id: string,
  generation?: number
): SessionWithAgents | null {
  const db = getDb();
  const result = db.prepare(`
    UPDATE sessions
    SET terminal_window_id = NULL,
        terminal_runtime_state = 'inactive',
        terminal_launch_started_at = NULL,
        terminal_runtime_id = NULL,
        terminal_process_id = NULL,
        terminal_process_started_at = NULL,
        active_permission_mode = NULL,
        active_no_ask_user = NULL,
        active_plugin_keys = NULL,
        updated_at = datetime('now')
    WHERE id = ?
      AND (? IS NULL OR terminal_launch_generation = ?)
  `).run(id, generation ?? null, generation ?? null);
  return result.changes === 0 ? null : syncSessionRuntimeStatus(id);
}

/**
 * Detach every session in an ambiguous persisted window-id group.
 *
 * Guessing an owner could make focus, title polling, or termination affect an
 * unrelated terminal. The native windows stay open; only unsafe ownership is
 * cleared so each canvas session can be launched again.
 */
export function detachDuplicateTerminalWindowBindings(): DuplicateTerminalWindowBinding[] {
  const db = getDb();
  const duplicateWindowIds = db.prepare(
    `SELECT terminal_window_id AS windowId
     FROM sessions
     WHERE terminal_window_id IS NOT NULL
       AND terminal_runtime_state != 'inactive'
     GROUP BY terminal_window_id
     HAVING COUNT(*) > 1`
  ).all() as Array<{ windowId: number }>;

  return duplicateWindowIds.map(({ windowId }) => {
    const bindings = db.prepare(
      `SELECT id, terminal_launch_generation
       FROM sessions
       WHERE terminal_window_id = ?
         AND terminal_runtime_state != 'inactive'
       ORDER BY id`
    ).all(windowId) as Array<{
      id: string;
      terminal_launch_generation: number;
    }>;

    for (const binding of bindings) {
      markSessionTerminalClosed(binding.id, binding.terminal_launch_generation);
    }
    return {
      windowId,
      sessionIds: bindings.map((binding) => binding.id),
    };
  });
}

/** Clear macOS launches interrupted before Terminal returned a window identity. */
export function detachIncompleteMacTerminalLaunches(): string[] {
  const db = getDb();
  const incomplete = db.prepare(
    `SELECT id, terminal_launch_generation
     FROM sessions
     WHERE terminal_runtime_state = 'starting'
       AND terminal_window_id IS NULL
       AND terminal_runtime_id IS NULL
     ORDER BY id`
  ).all() as Array<{
    id: string;
    terminal_launch_generation: number;
  }>;

  for (const launch of incomplete) {
    markSessionTerminalClosed(launch.id, launch.terminal_launch_generation);
  }
  return incomplete.map((launch) => launch.id);
}

export type SessionRuntimeStopper = (session: SessionWithAgents) => Promise<void>;

export interface SessionTerminationSuccess {
  ok: true;
  sessionId: string;
  closedManagedTerminal: boolean;
}

export interface SessionTerminationFailure {
  ok: false;
  sessionId: string;
  error: 'not_found' | 'unmanaged_live_session' | 'runtime_stop_failed';
  detail: string;
  runtimeStopped: boolean;
}

export type SessionTerminationResult =
  | SessionTerminationSuccess
  | SessionTerminationFailure;

/**
 * Stop a session's managed runtime without deleting its durable record.
 *
 * Database deletion is deliberately separate so project close can stop every
 * runtime first and then remove all project records in one transaction.
 */
export async function terminateSessionRuntime(
  id: string,
  stopRuntime: SessionRuntimeStopper
): Promise<SessionTerminationResult> {
  const session = getSession(id);
  if (!session) {
    return {
      ok: false,
      sessionId: id,
      error: 'not_found',
      detail: 'Session no longer exists.',
      runtimeStopped: false,
    };
  }

  const managedRuntime = hasManagedTerminalRuntime(session);
  if (session.status !== 'idle' && !managedRuntime) {
    return {
      ok: false,
      sessionId: id,
      error: 'unmanaged_live_session',
      detail:
        `"${session.name}" is live but has no tracked native runtime to stop safely. ` +
        'Stop it in its managing application or move it to General.',
      runtimeStopped: false,
    };
  }

  try {
    if (managedRuntime) await stopRuntime(session);
  } catch (error) {
    return {
      ok: false,
      sessionId: id,
      error: 'runtime_stop_failed',
      detail:
        `Could not terminate "${session.name}": ` +
        (error instanceof Error ? error.message : 'runtime shutdown failed'),
      runtimeStopped: false,
    };
  }

  if (!markSessionTerminalClosed(id, session.terminal_launch_generation)) {
    const current = getSession(id);
    if (current) {
      return {
        ok: false,
        sessionId: id,
        error: 'runtime_stop_failed',
        detail:
          `"${session.name}" started a newer runtime while termination was in progress. ` +
          'The newer runtime was left untouched; retry if it should also be stopped.',
        runtimeStopped: managedRuntime,
      };
    }
    return {
      ok: false,
      sessionId: id,
      error: 'not_found',
      detail: `"${session.name}" disappeared while it was being terminated.`,
      runtimeStopped: managedRuntime,
    };
  }

  return {
    ok: true,
    sessionId: id,
    closedManagedTerminal: managedRuntime,
  };
}

export function deleteSession(id: string): boolean {
  const db = getDb();
  const result = db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  clearSessionBranchInfo(id);
  return result.changes > 0;
}

export function assignAgent(sessionId: string, agentId: string, role: 'primary' | 'sub' = 'primary'): void {
  const db = getDb();
  db.prepare(
    'INSERT OR REPLACE INTO session_agents (session_id, agent_id, role) VALUES (?, ?, ?)'
  ).run(sessionId, agentId, role);
}

export function unassignAgent(sessionId: string, agentId: string): void {
  const db = getDb();
  db.prepare('DELETE FROM session_agents WHERE session_id = ? AND agent_id = ?').run(sessionId, agentId);
}

export function updateAgentStatus(sessionId: string, agentId: string, status: 'idle' | 'running' | 'waiting'): void {
  const db = getDb();
  db.prepare('UPDATE session_agents SET status = ? WHERE session_id = ? AND agent_id = ?').run(status, sessionId, agentId);
}

/** Mirror the session's live status onto its assigned agents. */
export function syncAgentStatuses(sessionId: string, status: 'idle' | 'running' | 'waiting'): void {
  const db = getDb();
  db.prepare('UPDATE session_agents SET status = ? WHERE session_id = ?').run(status, sessionId);
}
