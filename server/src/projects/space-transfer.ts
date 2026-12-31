import fs from 'fs';
import os from 'os';
import path from 'path';
import vm from 'vm';
import { randomBytes, randomUUID } from 'crypto';
import { getDb } from '../db/db';
import { getTab, type TabWithCounts } from './tabs';
import { backupDatabase, databasesDir, readSchema } from '../nodes/databases/databases';
import { findRemoteDatabaseByName } from '../nodes/databases/remote-databases';
import { DEFAULT_CODE } from '../nodes/functions';
import { createAgent as createRoleAgent } from '../agents/agents';
import { createSkill } from '../instructions/skills';
import {
  MAX_ATTACHED_INJECTORS, MAX_INJECTOR_BODY, MAX_INJECTOR_NAME, createInjector, getSessionInjectors, getTabInjectors,
  setSessionInjectors, setTabInjectors,
} from '../instructions/injectors';
import { listDocFolders, parseFolderSnapshots, restoreDocFolders, snapshotDocFolders, type FolderSnapshot } from '../nodes/documents/doc-folders';
import { parseTodoListSnapshots, restoreTodoLists, snapshotTodoLists, type TodoListSnapshot } from '../nodes/todo-lists';
import { parseSourceSnapshots, restoreSources, snapshotSources, type SourceSnapshot } from '../nodes/sources';
import { createAgent as createScheduledAgent, validateAgentInput } from '../automation/scheduled-agents';
import { CARD_COLORS, CARD_SIZES } from '../nodes/node-style';
import { normalizeConfig, type TriggerKind } from '../nodes/triggers';

/**
 * A space as a portable file: what is on the map and how it is wired, so
 * someone else can import it on their own machine. It never carries anything
 * private or machine-specific: no Copilot session ids, tokens, transcripts,
 * shared context, group chat posts, run history, repos, worktrees or folders.
 * Every id in the file is a local key ("s1", "q2"); the import makes new ids.
 */

export const SPACE_FILE_FORMAT = 'ai-space/space';
export const SPACE_FILE_VERSION = 1;
/** One database copy may be at most this big inside a file. */
export const MAX_DATABASE_EXPORT_BYTES = 20 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 64 * 1024;
const MAX_NODES = 500;
const MAX_TEXT = 100_000;

export class SpaceTransferError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// The file format
// ---------------------------------------------------------------------------

type Xy = { x: number; y: number };
type CardStyle = { card_size: string | null; card_color: string | null };

type InjectorChoice = { id: string; enabled: boolean };

export interface SpaceFileSession extends Xy, CardStyle {
  key: string;
  name: string;
  kind: 'session' | 'document';
  container: string | null;
  permission_mode: string;
  no_ask_user: boolean;
  /** Which coding CLI runs it. Missing in older files, which means Copilot. */
  cli?: 'copilot' | 'claude';
  model: string | null;
  reasoning_effort: string | null;
  notifications_muted: boolean;
  agents: { id: string; role: 'primary' | 'sub' }[];
  allowed_subagents: string[];
  plugins: { source: string; url: string | null; plugin: string }[];
  /** Injectors in order; ids point into SpaceFile.injectors. Missing in older files. */
  injectors?: InjectorChoice[];
  /** Markdown content of a document, when its data was included. */
  document?: string;
}

export interface SpaceFile {
  format: typeof SPACE_FILE_FORMAT;
  version: typeof SPACE_FILE_VERSION;
  exported_at: string;
  space: {
    name: string;
    brief: string | null;
    agent_pool_mode: 'all' | 'selected';
    agents: string[];
    skills: string[];
    /** Injectors every session on the space gets. Missing in older files. */
    injectors?: InjectorChoice[];
  };
  agents: { id: string; name: string; description: string | null; color: string; persona: string | null; focus: string | null; style: string | null }[];
  skills: { id: string; name: string; description: string | null; content: string | null }[];
  /** The injectors the space and its sessions use. Missing in older files. */
  injectors?: { id: string; name: string; body: string }[];
  containers: (Xy & { key: string; name: string; kind: string; custom_definition: string; color: string; width: number; height: number })[];
  sessions: SpaceFileSession[];
  links: { source: string; target: string; type: string; custom_name: string; custom_definition: string }[];
  flows: {
    name: string;
    goal: string;
    nodes: { key: string; session: string; name: string; role: string; instructions: string; approval_required: boolean; max_retries: number }[];
    edges: { source: string; target: string; trigger: string }[];
  }[];
  hubs: (Xy & CardStyle & {
    key: string; name: string; goal: string; is_team: boolean; require_plan: boolean;
    max_rounds: number; max_messages: number; max_minutes: number; color: string | null; lead: string | null;
    members: { session: string; role: string; instructions: string }[];
  })[];
  queues: (Xy & CardStyle & {
    key: string; name: string; description: string; paused: boolean; auto_wake: boolean; lease_minutes: number; max_attempts: number;
    links: { session: string; role: 'producer' | 'worker' }[];
    /** Open items, when the queue's data was included. */
    items?: { title: string; body: string }[];
  })[];
  triggers: (Xy & CardStyle & {
    key: string; name: string; kind: string; config: Record<string, unknown>; instructions: string; max_per_hour: number;
    targets: { kind: 'session' | 'queue'; key: string }[];
  })[];
  databases: (Xy & CardStyle & {
    key: string; name: string; description: string;
    links: { session: string; access: 'read' | 'write' }[];
    /** The SQLite file, base64, when the database's data was included. */
    data?: string;
    /** A remote database node: only which connection it used, by name. Never the host, user or password. */
    remote?: { engine: 'postgres' | 'mysql' | 'sqlserver'; connection: string | null };
  })[];
  functions: (Xy & CardStyle & {
    key: string; name: string; description: string; input_schema: string;
    links: string[];
    /** The function's code, when its data was included. */
    code?: string;
  })[];
  /** Map folders that hold documents. Missing in older files. */
  doc_folders?: FolderSnapshot[];
  /** External source nodes (links and notes only). Missing in older files. */
  sources?: SourceSnapshot[];
  todo_lists?: TodoListSnapshot[];
  scheduled_agents: (Partial<Xy> & {
    key: string; name: string; description: string; instructions: string;
    schedule: { kind: string; intervalMinutes: number | null; time: string | null; days: number[] };
    permission_mode: string; model: string | null; notify_mode: string; avatar: string | null; tags: string[]; dynamic_schedule: boolean;
  })[];
}

// ---------------------------------------------------------------------------
// What can be exported
// ---------------------------------------------------------------------------

export type ExportNodeKind = 'session' | 'document' | 'container' | 'hub' | 'queue' | 'trigger' | 'database' | 'function' | 'agent';

export interface ExportNode {
  id: string;
  kind: ExportNodeKind;
  name: string;
  /** What "include data" adds for this node, or null when it has none. */
  data: { label: string; bytes: number; default: boolean; tooBig?: boolean } | null;
}

export interface ExportChoices {
  space: { id: string; name: string; brief_bytes: number };
  nodes: ExportNode[];
}

const db = () => getDb();
type Row = Record<string, any>;
const all = (sql: string, ...args: unknown[]) => db().prepare(sql).all(...args) as Row[];
const one = (sql: string, ...args: unknown[]) => (db().prepare(sql).get(...args) as Row | undefined) ?? null;
const bytes = (value: string | null | undefined) => Buffer.byteLength(value ?? '', 'utf8');

function requireTab(tabId: string): TabWithCounts {
  const tab = getTab(tabId);
  if (!tab) throw new SpaceTransferError('Space not found.', 404);
  return tab;
}

function captainIds(tabId: string): Set<string> {
  // Hidden sessions (captains and scheduled agents' identities) are recreated, not exported.
  return new Set(all(`SELECT session_id FROM tab_captains WHERE tab_id = ?
    UNION SELECT id FROM sessions WHERE tab_id = ? AND scheduled_agent_id IS NOT NULL`, tabId, tabId).map((row) => row.session_id as string));
}

function databaseFileSize(id: string): number {
  try {
    return fs.statSync(path.join(databasesDir(), `${id}.sqlite`)).size;
  } catch {
    return 0;
  }
}

/** Every node of the space the user can choose to export, and what data each has. */
export function listExportChoices(tabId: string): ExportChoices {
  const tab = requireTab(tabId);
  const captains = captainIds(tabId);
  const nodes: ExportNode[] = [];
  for (const row of all('SELECT id, name, kind FROM sessions WHERE tab_id = ? ORDER BY created_at, id', tabId)) {
    if (captains.has(row.id)) continue;
    if (row.kind === 'document') {
      const doc = one('SELECT content FROM markdown_documents WHERE session_id = ?', row.id);
      nodes.push({ id: row.id, kind: 'document', name: row.name, data: { label: 'Markdown', bytes: bytes(doc?.content), default: true } });
    } else {
      nodes.push({ id: row.id, kind: 'session', name: row.name, data: null });
    }
  }
  for (const row of all('SELECT id, name FROM containers WHERE tab_id = ? ORDER BY created_at, id', tabId)) {
    nodes.push({ id: row.id, kind: 'container', name: row.name, data: null });
  }
  for (const row of all('SELECT id, name FROM message_hubs WHERE tab_id = ? ORDER BY created_at, id', tabId)) {
    nodes.push({ id: row.id, kind: 'hub', name: row.name, data: null });
  }
  for (const row of all('SELECT id, name FROM work_queues WHERE tab_id = ? ORDER BY created_at, id', tabId)) {
    const open = one(
      "SELECT COUNT(*) AS n, COALESCE(SUM(length(title) + length(body)), 0) AS size FROM queue_items WHERE queue_id = ? AND status IN ('waiting', 'taken')",
      row.id,
    )!;
    nodes.push({ id: row.id, kind: 'queue', name: row.name, data: open.n > 0 ? { label: `${open.n} open item${open.n === 1 ? '' : 's'}`, bytes: open.size, default: false } : null });
  }
  for (const row of all('SELECT id, name, kind, config FROM triggers WHERE tab_id = ? ORDER BY created_at, id', tabId)) {
    const setup = triggerSetup(row.config);
    const size = Object.values(setup).reduce((sum: number, value) => sum + bytes(String(value)), 0);
    nodes.push({
      id: row.id, kind: 'trigger', name: row.name,
      data: size > 0 ? { label: TRIGGER_SETUP_LABEL[row.kind as string] ?? 'Setup', bytes: size, default: false } : null,
    });
  }
  for (const row of all('SELECT id, name, row_count, kind FROM database_nodes WHERE tab_id = ? ORDER BY created_at, id', tabId)) {
    if (row.kind === 'remote') {
      nodes.push({ id: row.id, kind: 'database', name: row.name, data: null });
      continue;
    }
    const size = databaseFileSize(row.id);
    nodes.push({
      id: row.id, kind: 'database', name: row.name,
      data: { label: `Tables and rows (${row.row_count} row${row.row_count === 1 ? '' : 's'})`, bytes: size, default: false, ...(size > MAX_DATABASE_EXPORT_BYTES ? { tooBig: true } : {}) },
    });
  }
  for (const row of all('SELECT id, name, code FROM function_nodes WHERE tab_id = ? ORDER BY created_at, id', tabId)) {
    nodes.push({ id: row.id, kind: 'function', name: row.name, data: { label: 'Code', bytes: bytes(row.code), default: true } });
  }
  for (const row of all('SELECT id, name FROM scheduled_agents WHERE tab_id = ? ORDER BY created_at, id', tabId)) {
    nodes.push({ id: row.id, kind: 'agent', name: row.name, data: null });
  }
  return { space: { id: tab.id, name: tab.name, brief_bytes: bytes(tab.context) }, nodes };
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export interface ExportOptions {
  /** Node ids to leave out of the file. */
  exclude?: string[];
  /** Node ids whose data goes into the file. Unset: each node's default. */
  withData?: string[];
  /** Include the space brief (its shared context text). Default false. */
  brief?: boolean;
}

/** A path under the home folder becomes "~/...", so the file does not carry the user name. */
/** Trigger settings that belong to one computer (folders, repo, command text); exported only when asked. */
const TRIGGER_SETUP_FIELDS = ['path', 'cwd', 'repo', 'command'] as const;
const TRIGGER_SETUP_LABEL: Record<string, string> = { file: 'Watched path', command: 'Command and folder', github_pr: 'Repository' };

function triggerSetup(config: string | null): Record<string, unknown> {
  let parsed: Record<string, unknown> = {};
  try { parsed = JSON.parse(config ?? '{}') ?? {}; } catch { /* unreadable settings have no setup */ }
  const setup: Record<string, unknown> = {};
  for (const field of TRIGGER_SETUP_FIELDS) if (typeof parsed[field] === 'string' && parsed[field]) setup[field] = parsed[field];
  return setup;
}

function portablePath(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const home = os.homedir();
  if (value === home) return '~';
  return value.startsWith(home + path.sep) ? `~/${value.slice(home.length + 1).split(path.sep).join('/')}` : value;
}

/** Only a git URL goes into the file, without any user name or token in it. */
function portableGitUrl(kind: string, location: string): string | null {
  if (kind !== 'git') return null;
  try {
    const url = new URL(location);
    url.username = '';
    url.password = '';
    return url.toString();
  } catch {
    return /^[\w.-]+@[\w.-]+:/.test(location) ? location : null;
  }
}

const xy = (row: Row): Xy => ({ x: Number(row.position_x) || 0, y: Number(row.position_y) || 0 });
const style = (row: Row): CardStyle => ({ card_size: row.card_size ?? null, card_color: row.card_color ?? null });

/** A folder whose documents were all left out would arrive empty, so it is left out too. */
function exportedFolders(tabId: string, keys: Map<string, string>): FolderSnapshot[] {
  const folders = listDocFolders().filter((folder) => folder.tab_id === tabId);
  const snapshots = snapshotDocFolders(tabId, (id) => keys.get(id));
  return snapshots.filter((snapshot, index) => snapshot.document_keys.length > 0 || folders[index].document_ids.length === 0);
}

export async function exportSpace(tabId: string, options: ExportOptions = {}): Promise<SpaceFile> {
  const tab = requireTab(tabId);
  const choices = listExportChoices(tabId);
  const excluded = new Set(options.exclude ?? []);
  const chosen = choices.nodes.filter((node) => !excluded.has(node.id));
  const withData = options.withData
    ? new Set(options.withData)
    : new Set(chosen.filter((node) => node.data?.default).map((node) => node.id));
  const included = (kind: ExportNodeKind) => chosen.filter((node) => node.kind === kind).map((node) => node.id);
  const dataFor = (id: string) => withData.has(id) && !excluded.has(id);

  const keys = new Map<string, string>();
  const keyOf = (prefix: string, ids: string[]) => ids.forEach((id, index) => keys.set(id, `${prefix}${index + 1}`));
  const containerIds = included('container');
  const sessionIds = chosen.filter((node) => node.kind === 'session' || node.kind === 'document').map((node) => node.id);
  const hubIds = included('hub');
  const queueIds = included('queue');
  const triggerIds = included('trigger');
  const databaseIds = included('database');
  const functionIds = included('function');
  const agentIds = included('agent');
  keyOf('c', containerIds);
  keyOf('s', sessionIds);
  keyOf('h', hubIds);
  keyOf('q', queueIds);
  keyOf('t', triggerIds);
  keyOf('d', databaseIds);
  keyOf('f', functionIds);
  keyOf('a', agentIds);
  const sessionSet = new Set(sessionIds);

  const usedAgentIds = new Set<string>(tab.agent_ids);
  const tabInjectors = getTabInjectors(tab.id).map((ref) => ({ id: ref.id, enabled: ref.enabled }));
  const usedInjectorIds = new Set<string>(tabInjectors.map((ref) => ref.id));
  const sessions: SpaceFileSession[] = sessionIds.map((id) => {
    const row = one('SELECT * FROM sessions WHERE id = ?', id)!;
    const agents = all('SELECT agent_id, role FROM session_agents WHERE session_id = ? ORDER BY assigned_at, agent_id', id)
      .map((agent) => ({ id: agent.agent_id as string, role: agent.role as 'primary' | 'sub' }));
    agents.forEach((agent) => usedAgentIds.add(agent.id));
    const session: SpaceFileSession = {
      key: keys.get(id)!,
      name: row.name,
      kind: row.kind === 'document' ? 'document' : 'session',
      container: row.container_id ? keys.get(row.container_id) ?? null : null,
      ...xy(row),
      ...style(row),
      permission_mode: row.permission_mode,
      no_ask_user: row.no_ask_user === 1,
      ...(row.cli === 'claude' ? { cli: 'claude' as const } : {}),
      model: row.model ?? null,
      reasoning_effort: row.reasoning_effort ?? null,
      notifications_muted: row.notifications_muted === 1,
      agents,
      allowed_subagents: all('SELECT agent_type FROM allowed_subagents WHERE session_id = ? ORDER BY agent_type', id).map((r) => r.agent_type as string),
      plugins: all(
        `SELECT p.plugin_name, s.kind, s.name, s.location FROM session_plugins p JOIN plugin_sources s ON s.id = p.source_id
         WHERE p.session_id = ? ORDER BY p.attached_at, p.plugin_name`, id,
      ).map((plugin) => ({ source: plugin.name, url: portableGitUrl(plugin.kind, plugin.location), plugin: plugin.plugin_name })),
      injectors: getSessionInjectors(id).map((ref) => ({ id: ref.id, enabled: ref.enabled })),
    };
    session.injectors!.forEach((ref) => usedInjectorIds.add(ref.id));
    if (session.kind === 'document' && dataFor(id)) {
      session.document = (one('SELECT content FROM markdown_documents WHERE session_id = ?', id)?.content as string | undefined) ?? '';
    }
    return session;
  });

  const placeholders = (ids: string[]) => ids.map(() => '?').join(', ') || 'NULL';
  const links = sessionIds.length === 0 ? [] : all(
    `SELECT source_session_id, target_session_id, link_type, custom_name, custom_definition FROM context_links
     WHERE source_session_id IN (${placeholders(sessionIds)}) AND target_session_id IN (${placeholders(sessionIds)})
     ORDER BY created_at, id`, ...sessionIds, ...sessionIds,
  ).map((link) => ({
    source: keys.get(link.source_session_id)!,
    target: keys.get(link.target_session_id)!,
    type: link.link_type,
    custom_name: link.custom_name,
    custom_definition: link.custom_definition,
  }));

  const flows = all('SELECT id, name, goal FROM agent_flows WHERE tab_id = ? ORDER BY created_at, id', tabId).flatMap((flow) => {
    const nodes = all('SELECT * FROM agent_flow_nodes WHERE flow_id = ? ORDER BY created_at, id', flow.id).filter((node) => sessionSet.has(node.session_id));
    if (nodes.length === 0) return [];
    const nodeKeys = new Map(nodes.map((node, index) => [node.id as string, `n${index + 1}`]));
    return [{
      name: flow.name,
      goal: flow.goal,
      nodes: nodes.map((node) => ({
        key: nodeKeys.get(node.id)!,
        session: keys.get(node.session_id)!,
        name: node.name,
        role: node.role,
        instructions: node.instructions,
        approval_required: node.approval_required === 1,
        max_retries: node.max_retries,
      })),
      edges: all('SELECT source_node_id, target_node_id, trigger FROM agent_flow_edges WHERE flow_id = ? ORDER BY created_at, id', flow.id)
        .filter((edge) => nodeKeys.has(edge.source_node_id) && nodeKeys.has(edge.target_node_id))
        .map((edge) => ({ source: nodeKeys.get(edge.source_node_id)!, target: nodeKeys.get(edge.target_node_id)!, trigger: edge.trigger })),
    }];
  });

  const hubs = hubIds.map((id) => {
    const hub = one('SELECT * FROM message_hubs WHERE id = ?', id)!;
    return {
      key: keys.get(id)!, name: hub.name, goal: hub.goal, ...xy(hub), ...style(hub),
      is_team: hub.is_team === 1, require_plan: hub.require_plan === 1,
      max_rounds: hub.max_rounds, max_messages: hub.max_messages, max_minutes: hub.max_minutes,
      color: hub.color ?? null,
      lead: hub.lead_session_id && sessionSet.has(hub.lead_session_id) ? keys.get(hub.lead_session_id)! : null,
      members: all('SELECT session_id, role, instructions FROM hub_members WHERE hub_id = ? ORDER BY joined_at, session_id', id)
        .filter((member) => sessionSet.has(member.session_id))
        .map((member) => ({ session: keys.get(member.session_id)!, role: member.role, instructions: member.instructions })),
    };
  });

  const queues = queueIds.map((id) => {
    const queue = one('SELECT * FROM work_queues WHERE id = ?', id)!;
    const result: SpaceFile['queues'][number] = {
      key: keys.get(id)!, name: queue.name, description: queue.description, ...xy(queue), ...style(queue),
      paused: queue.paused === 1, auto_wake: queue.auto_wake === 1, lease_minutes: queue.lease_minutes, max_attempts: queue.max_attempts,
      links: all('SELECT session_id, role FROM queue_links WHERE queue_id = ? ORDER BY created_at, session_id', id)
        .filter((link) => sessionSet.has(link.session_id))
        .map((link) => ({ session: keys.get(link.session_id)!, role: link.role })),
    };
    if (dataFor(id)) {
      result.items = all("SELECT title, body FROM queue_items WHERE queue_id = ? AND status IN ('waiting', 'taken') ORDER BY created_at, rowid", id)
        .map((item) => ({ title: item.title, body: item.body }));
    }
    return result;
  });

  const triggers = triggerIds.map((id) => {
    const trigger = one('SELECT * FROM triggers WHERE id = ?', id)!;
    let config: Record<string, unknown> = {};
    try { config = JSON.parse(trigger.config) ?? {}; } catch { /* an unreadable config exports as empty */ }
    if (dataFor(id)) {
      for (const field of ['path', 'cwd']) if (field in config) config[field] = portablePath(config[field]);
    } else {
      for (const field of TRIGGER_SETUP_FIELDS) delete config[field];
    }
    return {
      key: keys.get(id)!, name: trigger.name, kind: trigger.kind, config, instructions: trigger.instructions,
      max_per_hour: trigger.max_per_hour, ...xy(trigger), ...style(trigger),
      targets: all('SELECT target_id, target_kind FROM trigger_targets WHERE trigger_id = ? ORDER BY created_at', id)
        .filter((target) => keys.has(target.target_id) && (target.target_kind === 'queue' ? queueIds.includes(target.target_id) : sessionSet.has(target.target_id)))
        .map((target) => ({ kind: target.target_kind as 'session' | 'queue', key: keys.get(target.target_id)! })),
    };
  });

  const databases: SpaceFile['databases'] = [];
  for (const id of databaseIds) {
    const node = one('SELECT * FROM database_nodes WHERE id = ?', id)!;
    const entry: SpaceFile['databases'][number] = {
      key: keys.get(id)!, name: node.name, description: node.description, ...xy(node), ...style(node),
      links: all('SELECT session_id, access FROM database_links WHERE database_id = ? ORDER BY created_at, session_id', id)
        .filter((link) => sessionSet.has(link.session_id))
        .map((link) => ({ session: keys.get(link.session_id)!, access: link.access })),
    };
    if (node.kind === 'remote') {
      const connection = node.remote_id ? one('SELECT name, engine FROM remote_databases WHERE id = ?', node.remote_id) : null;
      entry.remote = { engine: connection?.engine ?? 'postgres', connection: connection?.name ?? null };
    } else if (dataFor(id)) {
      const copy = await backupDatabase(id);
      try {
        const content = fs.readFileSync(copy);
        if (content.length > MAX_DATABASE_EXPORT_BYTES) {
          throw new SpaceTransferError(`The database "${node.name}" is too big to put in a file (over ${MAX_DATABASE_EXPORT_BYTES / 1024 / 1024} MB). Export it without its data.`, 413);
        }
        entry.data = content.toString('base64');
      } finally {
        fs.rmSync(copy, { force: true });
      }
    }
    databases.push(entry);
  }

  const functions = functionIds.map((id) => {
    const fn = one('SELECT * FROM function_nodes WHERE id = ?', id)!;
    return {
      key: keys.get(id)!, name: fn.name, description: fn.description, input_schema: fn.input_schema, ...xy(fn), ...style(fn),
      links: all('SELECT session_id FROM function_links WHERE function_id = ? ORDER BY created_at, session_id', id)
        .filter((link) => sessionSet.has(link.session_id))
        .map((link) => keys.get(link.session_id)!),
      ...(dataFor(id) ? { code: fn.code as string } : {}),
    };
  });

  const scheduledAgents = agentIds.map((id) => {
    const agent = one('SELECT * FROM scheduled_agents WHERE id = ?', id)!;
    const list = (value: string, fallback: unknown[]) => { try { return JSON.parse(value) ?? fallback; } catch { return fallback; } };
    return {
      key: keys.get(id)!, name: agent.name, description: agent.description, instructions: agent.instructions,
      schedule: { kind: agent.schedule_kind, intervalMinutes: agent.interval_minutes ?? null, time: agent.time_of_day ?? null, days: list(agent.days, [0, 1, 2, 3, 4, 5, 6]) },
      permission_mode: agent.permission_mode, model: agent.model ?? null, notify_mode: agent.notify_mode,
      avatar: agent.avatar ?? null, tags: list(agent.tags, []), dynamic_schedule: agent.dynamic_schedule === 1,
      ...(agent.position_x != null && agent.position_y != null ? { x: agent.position_x, y: agent.position_y } : {}),
    };
  });

  const agentRows = [...usedAgentIds].map((id) => one('SELECT id, name, description, color, persona, focus, style FROM agents WHERE id = ?', id)).filter((row): row is Row => !!row);
  const skillRows = tab.skill_ids.map((id) => one('SELECT id, name, description, content FROM skills WHERE id = ?', id)).filter((row): row is Row => !!row);

  return {
    format: SPACE_FILE_FORMAT,
    version: SPACE_FILE_VERSION,
    exported_at: new Date().toISOString(),
    space: {
      name: tab.name,
      brief: options.brief ? tab.context ?? null : null,
      agent_pool_mode: tab.agent_pool_mode,
      agents: tab.agent_ids,
      skills: skillRows.map((row) => row.id),
      injectors: tabInjectors,
    },
    agents: agentRows.map((row) => ({ id: row.id, name: row.name, description: row.description, color: row.color, persona: row.persona, focus: row.focus, style: row.style })),
    skills: skillRows.map((row) => ({ id: row.id, name: row.name, description: row.description, content: row.content })),
    injectors: [...usedInjectorIds].map((id) => one('SELECT id, name, body FROM injectors WHERE id = ?', id))
      .filter((row): row is Row => !!row)
      .map((row) => ({ id: row.id, name: row.name, body: row.body })),
    containers: containerIds.map((id) => {
      const row = one('SELECT * FROM containers WHERE id = ?', id)!;
      return { key: keys.get(id)!, name: row.name, kind: row.kind, custom_definition: row.custom_definition, color: row.color, ...xy(row), width: row.width, height: row.height };
    }),
    sessions,
    links,
    flows,
    hubs,
    queues,
    triggers,
    databases,
    functions,
    doc_folders: exportedFolders(tabId, keys),
    sources: snapshotSources(tabId, (id) => keys.get(id)),
    todo_lists: snapshotTodoLists(tabId, (id) => keys.get(id)),
    scheduled_agents: scheduledAgents,
  };
}

// ---------------------------------------------------------------------------
// Reading a file (checks and clean-up)
// ---------------------------------------------------------------------------

const PERMISSION_MODES = ['ask', 'assisted', 'workspace_tools', 'workspace_tools_network', 'full_access'];
const CONTAINER_KINDS = ['context', 'boundary', 'skills', 'agent_pool', 'history', 'custom'];
const LINK_TYPES = ['full_history', 'summary', 'boundary', 'worktree', 'custom'];
const FLOW_ROLES = ['intake', 'orchestrator', 'worker', 'reviewer', 'qa', 'custom'];
const FLOW_TRIGGERS = ['success', 'reject', 'failure'];
const TRIGGER_KINDS = ['webhook', 'file', 'github_pr', 'command'];

const isObject = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
const list = (value: unknown): any[] => (Array.isArray(value) ? value : []);
const str = (value: unknown, max = MAX_TEXT, fallback = ''): string => (typeof value === 'string' ? value.slice(0, max) : fallback);
const optStr = (value: unknown, max = MAX_TEXT): string | null => (typeof value === 'string' && value ? value.slice(0, max) : null);
const num = (value: unknown, fallback = 0): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const int = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.min(max, Math.max(min, n));
};
const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(value as T) ? (value as T) : fallback);
const modelName = (value: unknown): string | null => (typeof value === 'string' && /^[\w.\-:]{1,100}$/.test(value) ? value : null);
const cardSize = (value: unknown) => ((CARD_SIZES as readonly string[]).includes(value as string) && value !== 'medium' ? (value as string) : null);
const cardColor = (value: unknown) => ((CARD_COLORS as readonly string[]).includes(value as string) ? (value as string) : null);
const hexColor = (value: unknown, fallback: string) => (typeof value === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(value) ? value : fallback);
const key = (value: unknown): string | null => (typeof value === 'string' && /^[\w-]{1,40}$/.test(value) ? value : null);

export interface SpaceFileSummary {
  name: string;
  exported_at: string | null;
  counts: Record<'sessions' | 'documents' | 'containers' | 'links' | 'flows' | 'hubs' | 'queues' | 'triggers' | 'databases' | 'functions' | 'scheduled_agents' | 'injectors' | 'doc_folders' | 'sources' | 'todo_lists', number>;
  data: { documents: number; functions: number; databases: number; queue_items: number; brief: boolean };
  notes: string[];
}

/**
 * Check a parsed file and return a clean copy: unknown fields dropped, every
 * value within limits, and references to missing keys removed (with a note).
 */
function injectorChoices(value: unknown): InjectorChoice[] {
  const seen = new Set<string>();
  return list(value).flatMap((item) => {
    if (!isObject(item) || typeof item.id !== 'string' || item.id.length > 200 || seen.has(item.id)) return [];
    seen.add(item.id);
    return [{ id: item.id, enabled: item.enabled !== false }];
  }).slice(0, MAX_ATTACHED_INJECTORS);
}

export function readSpaceFile(value: unknown): { file: SpaceFile; notes: string[] } {
  if (!isObject(value)) throw new SpaceTransferError('This is not an AI Space file.');
  if (value.format !== SPACE_FILE_FORMAT) throw new SpaceTransferError('This is not an AI Space space file.');
  if (value.version !== SPACE_FILE_VERSION) {
    throw new SpaceTransferError(`This file was made by a newer AI Space (file version ${String(value.version)}). Update AI Space and try again.`);
  }
  const notes: string[] = [];
  const drop = (what: string) => notes.push(what);
  const space = isObject(value.space) ? value.space : {};
  const seen = new Set<string>();
  const unique = (raw: unknown, what: string): string | null => {
    const k = key(raw);
    if (!k || seen.has(k)) { drop(`Skipped a ${what} with a missing or repeated key.`); return null; }
    seen.add(k);
    return k;
  };

  const containers = list(value.containers).slice(0, MAX_NODES).flatMap((c) => {
    if (!isObject(c)) return [];
    const k = unique(c.key, 'box');
    if (!k) return [];
    let kind = oneOf(c.kind, CONTAINER_KINDS, 'context');
    const custom = str(c.custom_definition, 4000);
    if (kind === 'custom' && !custom.trim()) kind = 'context';
    return [{
      key: k, name: str(c.name, 200) || 'Box', kind, custom_definition: custom, color: hexColor(c.color, '#6366f1'),
      x: num(c.x), y: num(c.y), width: Math.max(80, num(c.width, 520)), height: Math.max(60, num(c.height, 360)),
    }];
  });
  const containerKeys = new Set(containers.map((c) => c.key));

  const sessions: SpaceFileSession[] = list(value.sessions).slice(0, MAX_NODES).flatMap((s) => {
    if (!isObject(s)) return [];
    const k = unique(s.key, 'session');
    if (!k) return [];
    const kind = s.kind === 'document' ? 'document' : 'session';
    const session: SpaceFileSession = {
      key: k, name: str(s.name, 200) || (kind === 'document' ? 'Document' : 'Session'), kind,
      container: typeof s.container === 'string' && containerKeys.has(s.container) ? s.container : null,
      x: num(s.x), y: num(s.y), card_size: cardSize(s.card_size), card_color: cardColor(s.card_color),
      permission_mode: oneOf(s.permission_mode, PERMISSION_MODES, 'ask'),
      no_ask_user: s.no_ask_user === true,
      ...(s.cli === 'claude' && kind === 'session' ? { cli: 'claude' as const } : {}),
      model: modelName(s.model),
      reasoning_effort: modelName(s.reasoning_effort),
      notifications_muted: s.notifications_muted === true,
      agents: list(s.agents).flatMap((a) => (isObject(a) && typeof a.id === 'string' && a.id.length <= 200
        ? [{ id: a.id, role: a.role === 'sub' ? 'sub' as const : 'primary' as const }] : [])),
      allowed_subagents: [...new Set(list(s.allowed_subagents).filter((t): t is string => typeof t === 'string' && t.length > 0 && t.length <= 200))],
      plugins: list(s.plugins).flatMap((p) => (isObject(p) && typeof p.plugin === 'string' && typeof p.source === 'string'
        ? [{ source: str(p.source, 200), url: optStr(p.url, 2000), plugin: str(p.plugin, 200) }] : [])),
      injectors: injectorChoices(s.injectors),
    };
    if (kind === 'document' && s.document !== undefined) {
      if (typeof s.document === 'string' && bytes(s.document) <= MAX_DOCUMENT_BYTES) session.document = s.document;
      else drop(`The document "${session.name}" was too big and comes in empty.`);
    }
    return [session];
  });
  const sessionKeys = new Set(sessions.map((s) => s.key));
  const workerKeys = new Set(sessions.filter((s) => s.kind === 'session').map((s) => s.key));

  const linkSeen = new Set<string>();
  const links = list(value.links).flatMap((l) => {
    if (!isObject(l) || !sessionKeys.has(l.source) || !sessionKeys.has(l.target) || l.source === l.target) return [];
    let type = oneOf(l.type, LINK_TYPES, 'summary');
    const customName = str(l.custom_name, 120);
    const customDefinition = str(l.custom_definition, 4000);
    if (type === 'custom' && (!customName.trim() || !customDefinition.trim())) type = 'summary';
    const id = `${l.source}>${l.target}>${type}>${type === 'custom' ? customName.toLowerCase() : ''}`;
    if (linkSeen.has(id)) return [];
    linkSeen.add(id);
    return [{ source: l.source as string, target: l.target as string, type, custom_name: type === 'custom' ? customName : '', custom_definition: type === 'custom' ? customDefinition : '' }];
  });

  const flows = list(value.flows).slice(0, 100).flatMap((f) => {
    if (!isObject(f)) return [];
    const nodeKeys = new Set<string>();
    const flowSessions = new Set<string>();
    const nodes = list(f.nodes).flatMap((n) => {
      const k = isObject(n) ? key(n.key) : null;
      if (!k || nodeKeys.has(k) || !workerKeys.has(n.session) || flowSessions.has(n.session)) return [];
      nodeKeys.add(k);
      flowSessions.add(n.session);
      return [{
        key: k, session: n.session as string, name: str(n.name, 200) || 'Step', role: oneOf(n.role, FLOW_ROLES, 'worker'),
        instructions: str(n.instructions, 20_000), approval_required: n.approval_required === true, max_retries: int(n.max_retries, 0, 10, 0),
      }];
    });
    if (nodes.length === 0) return [];
    const edgeSeen = new Set<string>();
    const edges = list(f.edges).flatMap((e) => {
      if (!isObject(e) || !nodeKeys.has(e.source) || !nodeKeys.has(e.target) || e.source === e.target) return [];
      const trigger = oneOf(e.trigger, FLOW_TRIGGERS, 'success');
      const id = `${e.source}>${e.target}>${trigger}`;
      if (edgeSeen.has(id)) return [];
      edgeSeen.add(id);
      return [{ source: e.source as string, target: e.target as string, trigger }];
    });
    return [{ name: str(f.name, 200) || 'Flow', goal: str(f.goal, 20_000) || 'Imported flow', nodes, edges }];
  });

  const hubs = list(value.hubs).slice(0, 50).flatMap((h) => {
    if (!isObject(h)) return [];
    const k = unique(h.key, 'group chat');
    if (!k) return [];
    const memberSeen = new Set<string>();
    const members = list(h.members).flatMap((m) => {
      if (!isObject(m) || !workerKeys.has(m.session) || memberSeen.has(m.session)) return [];
      memberSeen.add(m.session);
      return [{ session: m.session as string, role: str(m.role, 400), instructions: str(m.instructions, 4000) }];
    });
    return [{
      key: k, name: str(h.name, 120) || 'Group chat', goal: str(h.goal, 4000), x: num(h.x), y: num(h.y),
      card_size: cardSize(h.card_size), card_color: cardColor(h.card_color),
      is_team: h.is_team === true, require_plan: h.require_plan === true,
      max_rounds: int(h.max_rounds, 1, 50, 8), max_messages: int(h.max_messages, 1, 500, 50), max_minutes: int(h.max_minutes, 1, 24 * 60, 60),
      color: typeof h.color === 'string' && h.color.length <= 40 ? h.color : null,
      lead: typeof h.lead === 'string' && memberSeen.has(h.lead) ? h.lead : null,
      members,
    }];
  });

  const queues = list(value.queues).slice(0, 50).flatMap((q) => {
    if (!isObject(q)) return [];
    const k = unique(q.key, 'queue');
    if (!k) return [];
    const linkSeenQ = new Set<string>();
    const result: SpaceFile['queues'][number] = {
      key: k, name: str(q.name, 120) || 'Queue', description: str(q.description, 4000), x: num(q.x), y: num(q.y),
      card_size: cardSize(q.card_size), card_color: cardColor(q.card_color),
      paused: q.paused === true, auto_wake: q.auto_wake !== false,
      lease_minutes: int(q.lease_minutes, 1, 24 * 60, 60), max_attempts: int(q.max_attempts, 1, 20, 3),
      links: list(q.links).flatMap((l) => {
        if (!isObject(l) || !workerKeys.has(l.session)) return [];
        const role = l.role === 'producer' ? 'producer' as const : 'worker' as const;
        if (linkSeenQ.has(`${l.session}:${role}`)) return [];
        linkSeenQ.add(`${l.session}:${role}`);
        return [{ session: l.session as string, role }];
      }),
    };
    if (q.items !== undefined) {
      result.items = list(q.items).slice(0, 1000).flatMap((item) => (isObject(item) && typeof item.title === 'string' && item.title.trim()
        ? [{ title: item.title.slice(0, 300), body: str(item.body, 8000) }] : []));
    }
    return [result];
  });
  const queueKeys = new Set(queues.map((q) => q.key));

  const triggers = list(value.triggers).slice(0, 50).flatMap((t) => {
    if (!isObject(t) || !TRIGGER_KINDS.includes(t.kind)) return [];
    const k = unique(t.key, 'trigger');
    if (!k) return [];
    const raw = isObject(t.config) ? t.config : {};
    let config: Record<string, unknown>;
    try {
      config = { ...normalizeConfig(t.kind as TriggerKind, raw) };
    } catch (error) {
      config = { ...normalizeConfig(t.kind as TriggerKind, {}) };
      drop(`The trigger "${str(t.name, 120) || 'Trigger'}" settings were not valid (${error instanceof Error ? error.message : 'unknown'}), so they were cleared.`);
    }
    const targetSeen = new Set<string>();
    return [{
      key: k, name: str(t.name, 120) || 'Trigger', kind: t.kind as string, config, instructions: str(t.instructions, 4000),
      max_per_hour: int(t.max_per_hour, 1, 120, 12), x: num(t.x), y: num(t.y),
      card_size: cardSize(t.card_size), card_color: cardColor(t.card_color),
      targets: list(t.targets).flatMap((target) => {
        if (!isObject(target) || targetSeen.has(target.key)) return [];
        const ok = target.kind === 'queue' ? queueKeys.has(target.key) : workerKeys.has(target.key);
        if (!ok) return [];
        targetSeen.add(target.key);
        return [{ kind: target.kind === 'queue' ? 'queue' as const : 'session' as const, key: target.key as string }];
      }),
    }];
  });

  const databases = list(value.databases).slice(0, 50).flatMap((d) => {
    if (!isObject(d)) return [];
    const k = unique(d.key, 'database');
    if (!k) return [];
    const linkSeenD = new Set<string>();
    const result: SpaceFile['databases'][number] = {
      key: k, name: str(d.name, 120) || 'Database', description: str(d.description, 4000), x: num(d.x), y: num(d.y),
      card_size: cardSize(d.card_size), card_color: cardColor(d.card_color),
      links: list(d.links).flatMap((l) => {
        if (!isObject(l) || !workerKeys.has(l.session) || linkSeenD.has(l.session)) return [];
        linkSeenD.add(l.session);
        return [{ session: l.session as string, access: l.access === 'write' ? 'write' as const : 'read' as const }];
      }),
    };
    if (isObject(d.remote)) {
      const engine = ['postgres', 'mysql', 'sqlserver'].includes(d.remote.engine as string) ? d.remote.engine as 'postgres' | 'mysql' | 'sqlserver' : 'postgres';
      result.remote = { engine, connection: str(d.remote.connection, 80) || null };
    } else if (typeof d.data === 'string' && d.data) {
      if (d.data.length > Math.ceil(MAX_DATABASE_EXPORT_BYTES / 3) * 4 + 4) drop(`The database "${result.name}" data was too big and was left out.`);
      else result.data = d.data;
    }
    return [result];
  });

  const functions = list(value.functions).slice(0, 100).flatMap((f) => {
    if (!isObject(f)) return [];
    const k = unique(f.key, 'function');
    if (!k) return [];
    const result: SpaceFile['functions'][number] = {
      key: k, name: str(f.name, 120) || 'Function', description: str(f.description, 4000), input_schema: str(f.input_schema, 20_000),
      x: num(f.x), y: num(f.y), card_size: cardSize(f.card_size), card_color: cardColor(f.card_color),
      links: [...new Set(list(f.links).filter((s): s is string => typeof s === 'string' && workerKeys.has(s)))],
    };
    if (typeof f.code === 'string' && f.code.trim()) {
      if (f.code.length > 100_000) drop(`The function "${result.name}" code was too long and was left out.`);
      else result.code = f.code;
    }
    return [result];
  });

  const scheduledAgents = list(value.scheduled_agents).slice(0, 50).flatMap((a) => {
    if (!isObject(a)) return [];
    const k = unique(a.key, 'scheduled agent');
    if (!k) return [];
    const schedule = isObject(a.schedule) ? a.schedule : {};
    return [{
      key: k, name: str(a.name, 80), description: str(a.description, 300), instructions: str(a.instructions, MAX_TEXT),
      schedule: {
        kind: str(schedule.kind, 20), intervalMinutes: typeof schedule.intervalMinutes === 'number' ? schedule.intervalMinutes : null,
        time: optStr(schedule.time, 10), days: list(schedule.days).filter((d): d is number => typeof d === 'number'),
      },
      permission_mode: str(a.permission_mode, 40), model: modelName(a.model), notify_mode: str(a.notify_mode, 20),
      avatar: optStr(a.avatar, 200_000), tags: list(a.tags).filter((t): t is string => typeof t === 'string').slice(0, 20),
      dynamic_schedule: a.dynamic_schedule === true,
      ...(typeof a.x === 'number' && typeof a.y === 'number' && Number.isFinite(a.x) && Number.isFinite(a.y) ? { x: a.x, y: a.y } : {}),
    }];
  });

  const agents = list(value.agents).slice(0, 200).flatMap((a) => (isObject(a) && typeof a.id === 'string' && typeof a.name === 'string' && a.name.trim()
    ? [{ id: a.id.slice(0, 200), name: a.name.slice(0, 200), description: optStr(a.description, 4000), color: hexColor(a.color, '#6366f1'),
      persona: optStr(a.persona, 20_000), focus: optStr(a.focus, 4000), style: optStr(a.style, 4000) }] : []));
  const injectors = list(value.injectors).slice(0, 200).flatMap((i) => (isObject(i) && typeof i.id === 'string' && i.id.length <= 200
    && typeof i.name === 'string' && i.name.trim() && typeof i.body === 'string' && i.body.trim()
    ? [{ id: i.id, name: i.name.replace(/\s+/g, ' ').trim().slice(0, MAX_INJECTOR_NAME), body: i.body.slice(0, MAX_INJECTOR_BODY) }] : []));
  const skills = list(value.skills).slice(0, 200).flatMap((s) => (isObject(s) && typeof s.id === 'string' && typeof s.name === 'string' && s.name.trim()
    ? [{ id: s.id.slice(0, 200), name: s.name.slice(0, 200), description: optStr(s.description, 4000), content: optStr(s.content, 200_000) }] : []));

  const file: SpaceFile = {
    format: SPACE_FILE_FORMAT,
    version: SPACE_FILE_VERSION,
    exported_at: str(value.exported_at, 40),
    space: {
      name: str(space.name, 200).trim() || 'Imported space',
      brief: optStr(space.brief, 200_000),
      agent_pool_mode: space.agent_pool_mode === 'all' ? 'all' : 'selected',
      agents: list(space.agents).filter((id): id is string => typeof id === 'string').slice(0, 200),
      skills: list(space.skills).filter((id): id is string => typeof id === 'string').slice(0, 200),
      injectors: injectorChoices(space.injectors),
    },
    agents, skills, injectors, containers, sessions, links, flows, hubs, queues, triggers, databases, functions,
    doc_folders: parseFolderSnapshots(value.doc_folders),
    sources: parseSourceSnapshots(value.sources),
    todo_lists: parseTodoListSnapshots(value.todo_lists),
    scheduled_agents: scheduledAgents,
  };
  return { file, notes };
}

export function summarizeSpaceFile(value: unknown): SpaceFileSummary {
  const { file, notes } = readSpaceFile(value);
  const elevated = file.sessions.filter((s) => s.kind === 'session' && (s.permission_mode === 'full_access' || s.permission_mode === 'workspace_tools_network'));
  const extra = [...notes];
  if (elevated.length > 0) {
    extra.push(`${elevated.length} session${elevated.length === 1 ? '' : 's'} will start with wide permissions (internet or full computer access): ${elevated.map((s) => `"${s.name}"`).join(', ')}.`);
  }
  if (file.triggers.length > 0) extra.push('Triggers come in turned off. Check them, then turn them on.');
  if (file.scheduled_agents.length > 0) extra.push('Scheduled agents come in turned off. Check them, then turn them on.');
  return {
    name: file.space.name,
    exported_at: file.exported_at || null,
    counts: {
      sessions: file.sessions.filter((s) => s.kind === 'session').length,
      documents: file.sessions.filter((s) => s.kind === 'document').length,
      containers: file.containers.length,
      links: file.links.length,
      flows: file.flows.length,
      hubs: file.hubs.length,
      queues: file.queues.length,
      triggers: file.triggers.length,
      databases: file.databases.length,
      functions: file.functions.length,
      scheduled_agents: file.scheduled_agents.length,
      injectors: file.injectors?.length ?? 0,
      doc_folders: file.doc_folders?.length ?? 0,
      sources: file.sources?.length ?? 0,
      todo_lists: file.todo_lists?.length ?? 0,
    },
    data: {
      documents: file.sessions.filter((s) => s.document !== undefined).length,
      functions: file.functions.filter((f) => f.code !== undefined).length,
      databases: file.databases.filter((d) => d.data !== undefined).length,
      queue_items: file.queues.reduce((sum, q) => sum + (q.items?.length ?? 0), 0),
      brief: !!file.space.brief,
    },
    notes: extra,
  };
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

export interface ImportResult {
  tab: TabWithCounts;
  sessionIds: string[];
  flowIds: string[];
  hubIds: string[];
  queueIds: string[];
  createdAgents: number;
  createdSkills: number;
  scheduledAgentIds: string[];
  notes: string[];
}

function compiles(code: string): boolean {
  try {
    // Compile only; nothing runs here.
    new vm.Script(code, { filename: 'function.js' });
    return true;
  } catch {
    return false;
  }
}

function toolSlug(name: string): string {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 50) || 'function';
}

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1');

const PLACE_GAP = 420;
const POSITIONED_TABLES = ['sessions', 'message_hubs', 'work_queues', 'triggers', 'database_nodes', 'function_nodes', 'scheduled_agents', 'doc_folders', 'source_nodes', 'todo_nodes'];

/** Move every node of the file so it sits to the right of what the space already shows. */
function placeBesideSpace(tabId: string, file: SpaceFile): void {
  let maxX = -Infinity;
  let minY = Infinity;
  for (const table of POSITIONED_TABLES) {
    const row = one(`SELECT MAX(position_x) AS x, MIN(position_y) AS y FROM ${table} WHERE tab_id = ? AND position_x IS NOT NULL`, tabId);
    if (row?.x != null) maxX = Math.max(maxX, row.x as number);
    if (row?.y != null) minY = Math.min(minY, row.y as number);
  }
  const boxes = one('SELECT MAX(position_x + width) AS x, MIN(position_y) AS y FROM containers WHERE tab_id = ?', tabId);
  if (boxes?.x != null) maxX = Math.max(maxX, (boxes.x as number) - PLACE_GAP + 80);
  if (boxes?.y != null) minY = Math.min(minY, boxes.y as number);
  if (!Number.isFinite(maxX)) return;

  const points: { x: number; y: number }[] = [
    ...file.containers, ...file.sessions, ...file.hubs, ...file.queues, ...file.triggers, ...file.databases, ...file.functions,
  ];
  const agents = file.scheduled_agents.filter((agent): agent is typeof agent & Xy => agent.x !== undefined && agent.y !== undefined);
  const folders = [...(file.doc_folders ?? []), ...(file.sources ?? []), ...(file.todo_lists ?? [])];
  const xs = [...points.map((p) => p.x), ...agents.map((a) => a.x), ...folders.map((f) => f.position_x)];
  const ys = [...points.map((p) => p.y), ...agents.map((a) => a.y), ...folders.map((f) => f.position_y)];
  if (xs.length === 0) return;
  const dx = maxX + PLACE_GAP - Math.min(...xs);
  const dy = Number.isFinite(minY) ? minY - Math.min(...ys) : 0;
  for (const point of [...points, ...agents]) { point.x += dx; point.y += dy; }
  for (const folder of folders) { folder.position_x += dx; folder.position_y += dy; }
}

/**
 * Make a new space from a file, or add the file's nodes to an existing space
 * (intoTabId). Everything gets new ids; nothing starts running.
 */
export async function importSpace(
  value: unknown,
  options: { name?: unknown; folderId?: string | null; intoTabId?: string } = {},
): Promise<ImportResult> {
  const { file, notes } = readSpaceFile(value);
  const into = options.intoTabId ? requireTab(options.intoTabId) : null;
  if (into) placeBesideSpace(into.id, file);
  const name = (typeof options.name === 'string' && options.name.trim() ? options.name.trim() : file.space.name).slice(0, 200);
  const folderId = options.folderId ?? null;
  if (folderId !== null && !one('SELECT 1 AS ok FROM tab_folders WHERE id = ?', folderId)) {
    throw new SpaceTransferError('Galaxy not found.');
  }
  const timestamp = () => new Date().toISOString();

  const created = db().transaction(() => {
    const tabId = into ? into.id : randomUUID();
    const ids = new Map<string, string>();
    if (!into) {
      const position = (one('SELECT COALESCE(MAX(position), 0) + 1 AS value FROM tabs')!.value as number);
      db().prepare(
        `INSERT INTO tabs (id, name, position, context, agent_pool_mode, folder_id) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(tabId, name, position, file.space.brief, file.space.agent_pool_mode, folderId);
    }

    // Roles (agents) and skills: reuse what this machine has, add what it lacks.
    let createdAgents = 0;
    const agentIds = new Map<string, string>();
    const resolveAgent = (id: string): string | null => {
      if (agentIds.has(id)) return agentIds.get(id)!;
      let local = one('SELECT id FROM agents WHERE id = ?', id)?.id as string | undefined;
      const definition = file.agents.find((agent) => agent.id === id);
      if (!local && definition) {
        local = one('SELECT id FROM agents WHERE name = ? COLLATE NOCASE ORDER BY is_builtin DESC LIMIT 1', definition.name)?.id as string | undefined;
        if (!local) {
          local = createRoleAgent({
            name: definition.name, description: definition.description, color: definition.color,
            persona: definition.persona, focus: definition.focus, style: definition.style,
          }).id;
          createdAgents++;
        }
      }
      agentIds.set(id, local ?? '');
      return local ?? null;
    };
    const insertTabAgent = db().prepare('INSERT OR IGNORE INTO tab_agents (tab_id, agent_id) VALUES (?, ?)');
    // A space that offers every role needs no list. Adding into a space with a chosen list adds only
    // the roles the new sessions use, so roles the user removed from it stay removed.
    if (!into || into.agent_pool_mode === 'selected') {
      const poolIds = into ? [...new Set(file.sessions.flatMap((s) => s.agents.map((agent) => agent.id)))] : file.space.agents;
      for (const id of poolIds) {
        const local = resolveAgent(id);
        if (local) insertTabAgent.run(tabId, local);
      }
    }
    let createdSkills = 0;
    const insertTabSkill = db().prepare('INSERT OR IGNORE INTO tab_skills (tab_id, skill_id) VALUES (?, ?)');
    for (const id of file.space.skills) {
      const definition = file.skills.find((skill) => skill.id === id);
      let local = one('SELECT id FROM skills WHERE id = ?', id)?.id as string | undefined;
      if (!local && definition) {
        local = one('SELECT id FROM skills WHERE name = ? COLLATE NOCASE LIMIT 1', definition.name)?.id as string | undefined;
        if (!local) {
          local = createSkill({ name: definition.name, description: definition.description, content: definition.content }).id;
          createdSkills++;
        }
      }
      if (local) insertTabSkill.run(tabId, local);
    }

    // Injectors: reuse one with the same name and text, else add it (renamed if the name is taken).
    const injectorIds = new Map<string, string | null>();
    const createdInjectors: string[] = [];
    const resolveInjector = (id: string): string | null => {
      if (injectorIds.has(id)) return injectorIds.get(id)!;
      const definition = file.injectors?.find((injector) => injector.id === id);
      let local: string | null = null;
      if (definition) {
        const same = one('SELECT id, body FROM injectors WHERE name = ? COLLATE NOCASE LIMIT 1', definition.name);
        if (same && same.body === definition.body.trim()) local = same.id as string;
        else {
          let name = definition.name;
          for (let n = 2; one('SELECT 1 AS hit FROM injectors WHERE name = ? COLLATE NOCASE', name); n++) {
            name = `${definition.name.slice(0, MAX_INJECTOR_NAME - 6)} (${n})`;
          }
          try {
            local = createInjector({ name, body: definition.body }).id;
            createdInjectors.push(name);
          } catch (error) {
            notes.push(`Skipped the injector "${definition.name}": ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }
      injectorIds.set(id, local);
      return local;
    };
    const attachInjectors = (choices: InjectorChoice[] | undefined) => (choices ?? [])
      .map((choice) => ({ id: resolveInjector(choice.id), enabled: choice.enabled }))
      .filter((choice): choice is InjectorChoice => !!choice.id);
    if (!into) setTabInjectors(tabId, attachInjectors(file.space.injectors));

    const insertContainer = db().prepare(
      `INSERT INTO containers (id, name, kind, custom_definition, color, position_x, position_y, width, height, tab_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const c of file.containers) {
      const id = randomUUID();
      ids.set(c.key, id);
      insertContainer.run(id, c.name, c.kind, c.custom_definition, c.color, c.x, c.y, c.width, c.height, tabId);
    }

    const insertSession = db().prepare(
      `INSERT INTO sessions (id, name, status, kind, token, permission_mode, no_ask_user, model, reasoning_effort,
         notifications_muted, card_size, card_color, container_id, tab_id, position_x, position_y, cli)
       VALUES (?, ?, 'idle', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertDocument = db().prepare(
      'INSERT INTO markdown_documents (session_id, content, created_at, updated_at) VALUES (?, ?, ?, ?)'
    );
    const insertSessionAgent = db().prepare(
      `INSERT OR IGNORE INTO session_agents (session_id, agent_id, role, status) VALUES (?, ?, ?, 'idle')`
    );
    const insertAllowed = db().prepare('INSERT OR IGNORE INTO allowed_subagents (session_id, agent_type) VALUES (?, ?)');
    const insertPlugin = db().prepare('INSERT OR IGNORE INTO session_plugins (session_id, source_id, plugin_name) VALUES (?, ?, ?)');
    const missingPlugins = new Set<string>();
    const sessionIds: string[] = [];
    for (const s of file.sessions) {
      const id = randomUUID();
      ids.set(s.key, id);
      sessionIds.push(id);
      insertSession.run(
        id, s.name, s.kind, randomUUID(), s.permission_mode, s.no_ask_user ? 1 : 0, s.model, s.reasoning_effort,
        s.notifications_muted ? 1 : 0, s.card_size, s.card_color, s.container ? ids.get(s.container) ?? null : null,
        tabId, s.x, s.y, s.cli === 'claude' ? 'claude' : 'copilot',
      );
      if (s.kind === 'document') {
        insertDocument.run(id, s.document ?? '', timestamp(), timestamp());
        continue;
      }
      for (const agent of s.agents) {
        const local = resolveAgent(agent.id);
        if (local) insertSessionAgent.run(id, local, agent.role);
      }
      for (const type of s.allowed_subagents) insertAllowed.run(id, type);
      const injectors = attachInjectors(s.injectors);
      if (injectors.length > 0) setSessionInjectors(id, injectors);
      for (const plugin of s.plugins) {
        const source = (plugin.url
          ? one("SELECT id FROM plugin_sources WHERE kind = 'git' AND location = ?", plugin.url)
          : null) ?? one('SELECT id FROM plugin_sources WHERE name = ? COLLATE NOCASE LIMIT 1', plugin.source);
        if (source) insertPlugin.run(id, source.id, plugin.plugin);
        else missingPlugins.add(`${plugin.plugin} (from ${plugin.url ?? plugin.source})`);
      }
    }
    restoreDocFolders(tabId, file.doc_folders ?? [], (key) => ids.get(key));
    restoreSources(tabId, file.sources ?? [], (key) => ids.get(key));
    restoreTodoLists(tabId, file.todo_lists ?? [], (key) => ids.get(key));
    if (createdInjectors.length > 0) {
      notes.push(`Added ${createdInjectors.length === 1 ? 'an injector' : `${createdInjectors.length} injectors`}: ${createdInjectors.map((name) => `"${name}"`).join(', ')}.`);
    }
    if (missingPlugins.size > 0) {
      notes.push(`Add these plugins in Plugins, then attach them again: ${[...missingPlugins].join(', ')}.`);
    }

    const insertLink = db().prepare(
      `INSERT OR IGNORE INTO context_links (id, source_session_id, target_session_id, link_type, custom_name, custom_definition)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const link of file.links) {
      insertLink.run(randomUUID(), ids.get(link.source), ids.get(link.target), link.type, link.custom_name, link.custom_definition);
    }

    const flowIds: string[] = [];
    for (const flow of file.flows) {
      const flowId = randomUUID();
      flowIds.push(flowId);
      db().prepare(`INSERT INTO agent_flows (id, tab_id, name, goal, status) VALUES (?, ?, ?, ?, 'draft')`).run(flowId, tabId, flow.name, flow.goal);
      const nodeIds = new Map<string, string>();
      for (const node of flow.nodes) {
        const nodeId = randomUUID();
        nodeIds.set(node.key, nodeId);
        db().prepare(
          `INSERT INTO agent_flow_nodes (id, flow_id, session_id, name, role, instructions, approval_required, max_retries)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(nodeId, flowId, ids.get(node.session), node.name, node.role, node.instructions, node.approval_required ? 1 : 0, node.max_retries);
      }
      for (const edge of flow.edges) {
        db().prepare(
          'INSERT OR IGNORE INTO agent_flow_edges (id, flow_id, source_node_id, target_node_id, trigger) VALUES (?, ?, ?, ?, ?)'
        ).run(randomUUID(), flowId, nodeIds.get(edge.source), nodeIds.get(edge.target), edge.trigger);
      }
    }

    const hubIds: string[] = [];
    for (const hub of file.hubs) {
      const id = randomUUID();
      hubIds.push(id);
      const at = timestamp();
      db().prepare(
        `INSERT INTO message_hubs (id, tab_id, name, goal, position_x, position_y, max_rounds, max_messages, max_minutes,
           budget_started_at, created_at, updated_at, is_team, require_plan, color, card_size, card_color, lead_session_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, tabId, hub.name, hub.goal, hub.x, hub.y, hub.max_rounds, hub.max_messages, hub.max_minutes, at, at, at,
        hub.is_team ? 1 : 0, hub.require_plan ? 1 : 0, hub.color, hub.card_size, hub.card_color, hub.lead ? ids.get(hub.lead) ?? null : null);
      for (const member of hub.members) {
        db().prepare('INSERT INTO hub_members (hub_id, session_id, joined_at, role, instructions) VALUES (?, ?, ?, ?, ?)')
          .run(id, ids.get(member.session), at, member.role, member.instructions);
      }
    }

    const queueIds: string[] = [];
    for (const queue of file.queues) {
      const id = randomUUID();
      ids.set(queue.key, id);
      queueIds.push(id);
      const at = timestamp();
      const items = queue.items ?? [];
      // A queue with work in it waits for the user, so importing never wakes anyone.
      const paused = queue.paused || items.length > 0;
      if (items.length > 0 && !queue.paused) notes.push(`The queue "${queue.name}" comes in paused because it has items. Resume it when you are ready.`);
      db().prepare(
        `INSERT INTO work_queues (id, tab_id, name, description, position_x, position_y, paused, auto_wake, lease_minutes, max_attempts,
           card_size, card_color, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, tabId, queue.name, queue.description, queue.x, queue.y, paused ? 1 : 0, queue.auto_wake ? 1 : 0,
        queue.lease_minutes, queue.max_attempts, queue.card_size, queue.card_color, at, at);
      for (const link of queue.links) {
        db().prepare('INSERT OR IGNORE INTO queue_links (queue_id, session_id, role, created_at) VALUES (?, ?, ?, ?)')
          .run(id, ids.get(link.session), link.role, at);
      }
      for (const item of items) {
        db().prepare(
          `INSERT INTO queue_items (id, queue_id, title, body, added_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'Import', ?, ?)`
        ).run(randomUUID(), id, item.title, item.body, at, at);
      }
    }

    for (const trigger of file.triggers) {
      const id = randomUUID();
      const at = timestamp();
      // Triggers can watch files or run commands, so they always come in off.
      db().prepare(
        `INSERT INTO triggers (id, tab_id, name, kind, config, instructions, enabled, secret, max_per_hour, position_x, position_y,
           card_size, card_color, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, tabId, trigger.name, trigger.kind, JSON.stringify(trigger.config), trigger.instructions, randomBytes(24).toString('hex'),
        trigger.max_per_hour, trigger.x, trigger.y, trigger.card_size, trigger.card_color, at, at);
      for (const target of trigger.targets) {
        db().prepare('INSERT OR IGNORE INTO trigger_targets (trigger_id, target_id, target_kind, created_at) VALUES (?, ?, ?, ?)')
          .run(id, ids.get(target.key), target.kind, at);
      }
    }

    const databaseFiles: { id: string; name: string; data: string }[] = [];
    for (const database of file.databases) {
      const id = randomUUID();
      const at = timestamp();
      let remoteId: string | null = null;
      if (database.remote) {
        remoteId = database.remote.connection ? findRemoteDatabaseByName(database.remote.connection, database.remote.engine)?.id ?? null : null;
        if (!remoteId) {
          notes.push(`The remote database node "${database.name}" needs a connection${database.remote.connection ? ` (it used "${database.remote.connection}")` : ''}. Add it in Machines, then choose it in the node's panel.`);
        }
      }
      db().prepare(
        `INSERT INTO database_nodes (id, tab_id, kind, remote_id, name, description, position_x, position_y, card_size, card_color, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, tabId, database.remote ? 'remote' : 'local', remoteId, database.name, database.description, database.x, database.y, database.card_size, database.card_color, at, at);
      for (const link of database.links) {
        db().prepare('INSERT OR IGNORE INTO database_links (database_id, session_id, access, created_at) VALUES (?, ?, ?, ?)')
          .run(id, ids.get(link.session), link.access, at);
      }
      if (database.data) databaseFiles.push({ id, name: database.name, data: database.data });
    }

    const toolNames = new Set<string>(all('SELECT tool_name FROM function_nodes WHERE tab_id = ?', tabId).map((row) => row.tool_name as string));
    for (const fn of file.functions) {
      const id = randomUUID();
      const at = timestamp();
      let code = fn.code ?? DEFAULT_CODE;
      if (!compiles(code)) {
        notes.push(`The function "${fn.name}" code did not compile, so it starts with the default code.`);
        code = DEFAULT_CODE;
      }
      const base = `fn_${toolSlug(fn.name)}`;
      let tool = base;
      for (let index = 2; toolNames.has(tool); index++) tool = `${base}_${index}`;
      toolNames.add(tool);
      db().prepare(
        `INSERT INTO function_nodes (id, tab_id, name, tool_name, description, code, input_schema, version, position_x, position_y,
           card_size, card_color, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`
      ).run(id, tabId, fn.name, tool, fn.description, code, fn.input_schema, fn.x, fn.y, fn.card_size, fn.card_color, at, at);
      for (const session of fn.links) {
        db().prepare('INSERT OR IGNORE INTO function_links (function_id, session_id, created_at) VALUES (?, ?, ?)').run(id, ids.get(session), at);
      }
    }

    const scheduledAgentIds: string[] = [];
    for (const agent of file.scheduled_agents) {
      try {
        // Scheduled agents run on their own, so they always come in off.
        const input = validateAgentInput({
          name: agent.name, description: agent.description, instructions: agent.instructions, schedule: agent.schedule,
          enabled: false, permissionMode: agent.permission_mode, model: agent.model, notifyMode: agent.notify_mode,
          avatar: agent.avatar, tags: agent.tags, dynamicSchedule: agent.dynamic_schedule, tabId,
        });
        const row = createScheduledAgent(input);
        if (agent.x !== undefined && agent.y !== undefined) {
          db().prepare('UPDATE scheduled_agents SET position_x = ?, position_y = ? WHERE id = ?').run(agent.x, agent.y, row.id);
        }
        scheduledAgentIds.push(row.id);
      } catch (error) {
        notes.push(`Skipped the scheduled agent "${agent.name || 'unnamed'}": ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    return { tabId, sessionIds, flowIds, hubIds, queueIds, createdAgents, createdSkills, scheduledAgentIds, databaseFiles };
  })();

  // Database files are written after the rows exist; a bad file leaves an empty database.
  for (const database of created.databaseFiles) {
    const target = path.join(databasesDir(), `${database.id}.sqlite`);
    try {
      const content = Buffer.from(database.data, 'base64');
      if (content.length < 100 || !content.subarray(0, SQLITE_HEADER.length).equals(SQLITE_HEADER)) {
        throw new Error('not a SQLite database');
      }
      fs.mkdirSync(databasesDir(), { recursive: true });
      fs.writeFileSync(target, content, { mode: 0o600 });
      await readSchema(database.id);
    } catch (error) {
      for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(target + suffix, { force: true });
      notes.push(`The database "${database.name}" data could not be read, so it starts empty (${error instanceof Error ? error.message : String(error)}).`);
    }
  }

  return {
    tab: getTab(created.tabId)!,
    sessionIds: created.sessionIds,
    flowIds: created.flowIds,
    hubIds: created.hubIds,
    queueIds: created.queueIds,
    createdAgents: created.createdAgents,
    createdSkills: created.createdSkills,
    scheduledAgentIds: created.scheduledAgentIds,
    notes,
  };
}

/** A safe file name for a space. */
export function spaceFileName(name: string): string {
  const safe = name.normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'space';
  return `${safe}.aispace.json`;
}
