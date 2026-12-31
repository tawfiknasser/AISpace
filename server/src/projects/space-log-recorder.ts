import type { NextFunction, Request, Response } from 'express';
import { getDb } from '../db/db';
import { recordSpaceLog, type SpaceLogCategory, type SpaceLogEntry, type SpaceLogEvent, type SpaceLogLevel } from './space-log';

/**
 * Writes the user's own changes into the space log. It watches the browser's
 * write requests: before the route runs it reads what is about to change
 * (names are gone after a delete), and when the route answers with success
 * it logs one plain line. Agent changes are already in agent_graph_events.
 * A failure here never affects the request.
 */

type Row = Record<string, any>;
type Before = Row | null;
type Rule = {
  method: string;
  path: RegExp;
  before?: (match: RegExpMatchArray, req: Request) => Before;
  /** Also runs for error answers when true (for launch failures). */
  onError?: boolean;
  after: (ctx: { match: RegExpMatchArray; req: Request; status: number; body: any; before: Before }) => SpaceLogEvent[] | SpaceLogEvent | null;
};

const PERMISSION_LABELS: Record<string, string> = {
  ask: 'Confirm sensitive actions',
  assisted: 'Automatic safety review',
  workspace_tools: 'Workspace access',
  workspace_tools_network: 'Workspace and internet',
  full_access: 'Full computer access',
};

const NODE_TYPES: Record<string, { table: string; label: string }> = {
  hubs: { table: 'message_hubs', label: 'group chat' },
  teams: { table: 'message_hubs', label: 'team' },
  queues: { table: 'work_queues', label: 'queue' },
  triggers: { table: 'triggers', label: 'trigger' },
  databases: { table: 'database_nodes', label: 'database' },
  functions: { table: 'function_nodes', label: 'function' },
  sources: { table: 'source_nodes', label: 'source' },
  'todo-lists': { table: 'todo_nodes', label: 'TODO list' },
};

const one = (sql: string, ...args: unknown[]): Row | null => (getDb().prepare(sql).get(...args) as Row | undefined) ?? null;
const session = (id: string) => one('SELECT id, name, tab_id, kind, container_id, permission_mode, model, machine_id FROM sessions WHERE id = ?', id);
const tab = (id: string | null | undefined) => (id ? one('SELECT id, name, folder_id, is_open, context FROM tabs WHERE id = ?', id) : null);
const container = (id: string | null | undefined) => (id ? one('SELECT id, name, kind, tab_id FROM containers WHERE id = ?', id) : null);
const docFolder = (id: string) => one('SELECT id, name, tab_id FROM doc_folders WHERE id = ?', id);
const q = (name: unknown) => `"${String(name ?? '')}"`;
const what = (row: Row | null) => (row?.kind === 'document' ? 'document' : 'session');
const errorText = (body: any) => (body && typeof body === 'object' ? [body.error, body.detail].filter(Boolean).join(': ') : '') || 'unknown error';

function link(id: string): Row | null {
  return one(
    `SELECT l.id, l.link_type, l.custom_name, s.name AS source_name, s.tab_id, t.name AS target_name, l.target_session_id
     FROM context_links l LEFT JOIN sessions s ON s.id = l.source_session_id LEFT JOIN sessions t ON t.id = l.target_session_id WHERE l.id = ?`, id,
  );
}
const linkType = (row: Row | null) => (row?.link_type === 'custom' ? `custom: ${row.custom_name}` : String(row?.link_type ?? 'link').replace('_', ' '));

function event(tabId: string | null | undefined, kind: string, category: SpaceLogCategory, summary: string, extra: Partial<SpaceLogEvent> = {}): SpaceLogEvent | null {
  if (!tabId) return null;
  return { tab_id: tabId, kind, category, summary, ...extra };
}

/** The id of a node the route just created, wherever the route put it in the answer. */
function createdId(body: any): string | null {
  if (!body || typeof body !== 'object') return null;
  if (typeof body.id === 'string') return body.id;
  for (const value of Object.values(body)) {
    if (value && typeof value === 'object' && typeof (value as Row).id === 'string') return (value as Row).id;
  }
  return null;
}

const RULES: Rule[] = [
  // --- Sessions -------------------------------------------------------------
  {
    method: 'POST', path: /^\/api\/sessions$/,
    after: ({ body }) => event(body?.tab_id, 'session_created', 'changes', `You created session ${q(body?.name)}`, { target_type: 'session', target_id: body?.id, target_name: body?.name }),
  },
  {
    method: 'DELETE', path: /^\/api\/sessions\/([^/]+)$/,
    before: (m) => session(m[1]),
    after: ({ before }) => event(before?.tab_id, `${what(before)}_deleted`, 'changes', `You deleted ${what(before)} ${q(before?.name)}`, { target_type: what(before), target_id: before?.id, target_name: before?.name }),
  },
  {
    method: 'PATCH', path: /^\/api\/sessions\/([^/]+)$/,
    before: (m) => session(m[1]),
    after: ({ before, match }) => {
      const now = session(match[1]);
      if (!before || !now) return null;
      const parts: string[] = [];
      if (now.name !== before.name) parts.push(`renamed ${what(now)} ${q(before.name)} to ${q(now.name)}`);
      if (now.permission_mode !== before.permission_mode) {
        parts.push(`set ${q(now.name)}'s permissions to ${PERMISSION_LABELS[now.permission_mode] ?? now.permission_mode}`);
      }
      if ((now.model ?? null) !== (before.model ?? null)) parts.push(`set ${q(now.name)}'s model to ${now.model ?? 'the default'}`);
      if ((now.machine_id ?? null) !== (before.machine_id ?? null)) {
        const machine = now.machine_id ? one('SELECT name FROM machines WHERE id = ?', now.machine_id) : null;
        parts.push(`moved ${q(now.name)} to ${machine ? `machine ${q(machine.name)}` : 'this computer'}`);
      }
      if (parts.length === 0) return null;
      return event(now.tab_id, 'session_updated', 'changes', `You ${parts.join(' and ')}`, { target_type: what(now), target_id: now.id, target_name: now.name });
    },
  },
  {
    method: 'PATCH', path: /^\/api\/sessions\/([^/]+)\/tab$/,
    before: (m) => session(m[1]),
    after: ({ before, match }) => {
      const now = session(match[1]);
      if (!before || !now || now.tab_id === before.tab_id) return null;
      const from = tab(before.tab_id);
      const to = tab(now.tab_id);
      const target = { target_type: what(now), target_id: now.id, target_name: now.name };
      return [
        event(before.tab_id, 'session_moved_out', 'changes', `You moved ${what(now)} ${q(now.name)} to space ${q(to?.name)}`, target),
        event(now.tab_id, 'session_moved_in', 'changes', `You moved ${what(now)} ${q(now.name)} here from space ${q(from?.name)}`, target),
      ].filter((entry): entry is SpaceLogEvent => entry !== null);
    },
  },
  {
    method: 'PATCH', path: /^\/api\/sessions\/([^/]+)\/container$/,
    before: (m) => session(m[1]),
    after: ({ before, match }) => {
      const now = session(match[1]);
      if (!before || !now || now.container_id === before.container_id) return null;
      const summary = now.container_id
        ? `You put ${q(now.name)} in container ${q(container(now.container_id)?.name)}`
        : `You took ${q(now.name)} out of container ${q(container(before.container_id)?.name)}`;
      return event(now.tab_id, 'container_membership', 'changes', summary, { level: 'info', target_type: what(now), target_id: now.id, target_name: now.name });
    },
  },
  {
    method: 'POST', path: /^\/api\/sessions\/([^/]+)\/fork$/,
    before: (m) => session(m[1]),
    after: ({ before, body }) => {
      const id = createdId(body);
      const fork = id ? session(id) : null;
      return event(fork?.tab_id ?? before?.tab_id, 'session_forked', 'changes', `You forked ${q(before?.name)} into ${q(fork?.name)}`, { target_type: 'session', target_id: fork?.id ?? null, target_name: fork?.name ?? null });
    },
  },
  {
    method: 'POST', path: /^\/api\/sessions\/([^/]+)\/plugins$/,
    before: (m) => session(m[1]),
    after: ({ before, req }) => event(before?.tab_id, 'plugin_attached', 'changes', `You attached plugin ${q(req.body?.name)} to ${q(before?.name)}`, { target_type: 'session', target_id: before?.id, target_name: before?.name }),
  },
  {
    method: 'DELETE', path: /^\/api\/sessions\/([^/]+)\/plugins$/,
    before: (m) => session(m[1]),
    after: ({ before, req }) => event(before?.tab_id, 'plugin_detached', 'changes', `You detached plugin ${q(req.body?.name)} from ${q(before?.name)}`, { target_type: 'session', target_id: before?.id, target_name: before?.name }),
  },
  {
    method: 'PUT', path: /^\/api\/sessions\/([^/]+)\/injectors$/,
    before: (m) => session(m[1]),
    after: ({ before, body }) => {
      const on = Array.isArray(body?.injectors) ? body.injectors.filter((i: any) => i?.enabled).map((i: any) => q(i.name)) : [];
      const summary = on.length ? `You set the injectors of ${q(before?.name)}: ${on.join(', ')}` : `You removed all injectors from ${q(before?.name)}`;
      return event(before?.tab_id, 'injectors_changed', 'changes', summary, { level: 'info', target_type: 'session', target_id: before?.id, target_name: before?.name });
    },
  },
  {
    method: 'POST', path: /^\/api\/sessions\/([^/]+)\/injectors\/send$/,
    before: (m) => session(m[1]),
    after: ({ before }) => event(before?.tab_id, 'injectors_sent', 'changes', `You sent the injectors to ${q(before?.name)} right away`, { target_type: 'session', target_id: before?.id, target_name: before?.name }),
  },
  // --- Document folders (map only) ------------------------------------------
  {
    method: 'POST', path: /^\/api\/doc-folders$/,
    after: ({ body }) => event(body?.tab_id, 'doc_folder_created', 'changes', `You made the folder ${q(body?.name)}`, { level: 'info', target_type: 'doc_folder', target_id: body?.id, target_name: body?.name }),
  },
  {
    method: 'PATCH', path: /^\/api\/doc-folders\/([^/]+)$/,
    before: (m) => docFolder(m[1]),
    after: ({ before, body }) => (before && body?.name && body.name !== before.name
      ? event(body.tab_id, 'doc_folder_renamed', 'changes', `You renamed the folder ${q(before.name)} to ${q(body.name)}`, { level: 'info', target_type: 'doc_folder', target_id: body.id, target_name: body.name })
      : null),
  },
  {
    method: 'DELETE', path: /^\/api\/doc-folders\/([^/]+)$/,
    before: (m) => docFolder(m[1]),
    after: ({ before }) => event(before?.tab_id, 'doc_folder_deleted', 'changes', `You removed the folder ${q(before?.name)}; its documents are back on the map`, { level: 'info', target_type: 'doc_folder', target_id: before?.id, target_name: before?.name }),
  },
  {
    method: 'POST', path: /^\/api\/doc-folders\/([^/]+)\/documents$/,
    after: ({ body, req }) => {
      const count = Array.isArray(req.body?.documentIds) ? req.body.documentIds.length : 0;
      return event(body?.tab_id, 'doc_folder_filed', 'changes', `You put ${count === 1 ? 'a document' : `${count} documents`} in the folder ${q(body?.name)}`, { level: 'info', target_type: 'doc_folder', target_id: body?.id, target_name: body?.name });
    },
  },
  {
    method: 'DELETE', path: /^\/api\/doc-folders\/documents\/([^/]+)$/,
    before: (m) => session(m[1]),
    after: ({ before, body }) => event(before?.tab_id, 'doc_folder_taken_out', 'changes', `You took ${q(before?.name)} out of the folder ${q(body?.folder?.name)}`, { level: 'info', target_type: 'document', target_id: before?.id, target_name: before?.name }),
  },
  {
    method: 'POST', path: /^\/api\/sessions\/([^/]+)\/doc-folder$/,
    before: (m) => session(m[1]),
    after: ({ before, body }) => event(before?.tab_id, 'doc_folder_gathered', 'changes', `You put the documents of ${q(before?.name)} in the folder ${q(body?.folder?.name)}`, { level: 'info', target_type: 'doc_folder', target_id: body?.folder?.id, target_name: body?.folder?.name }),
  },
  {
    method: 'POST', path: /^\/api\/sessions\/([^/]+)\/(open-terminal|open-copilot)$/,
    before: (m) => session(m[1]),
    onError: true,
    after: ({ before, status, body }) => {
      if (!before || before.kind === 'document') return null;
      const target = { target_type: 'session', target_id: before.id, target_name: before.name };
      if (status >= 400) {
        // A 409 here is AI Space politely saying "not now" (it is busy); it is not a launch failure.
        const level: SpaceLogLevel = status === 409 ? 'info' : 'error';
        return event(before.tab_id, 'launch_failed', 'sessions', `${q(before.name)} could not open`, { ...target, level, actor_type: 'system', actor_name: 'AI Space', detail: errorText(body) });
      }
      return event(before.tab_id, 'session_opened', 'sessions', `You opened ${q(before.name)}`, { ...target, level: 'info' });
    },
  },
  // --- Context links ----------------------------------------------------------
  {
    method: 'POST', path: /^\/api\/context-links$/,
    after: ({ body }) => {
      const row = body?.id ? link(body.id) : null;
      if (!row) return null;
      return event(row.tab_id, 'link_created', 'changes', `You linked ${q(row.source_name)} → ${q(row.target_name)} (${linkType(row)})`, { target_type: 'session', target_id: row.target_session_id, target_name: row.target_name });
    },
  },
  {
    method: 'PATCH', path: /^\/api\/context-links\/([^/]+)$/,
    before: (m) => link(m[1]),
    after: ({ before, match }) => {
      const row = link(match[1]);
      if (!row || (before && linkType(before) === linkType(row))) return null;
      return event(row.tab_id, 'link_changed', 'changes', `You changed the link ${q(row.source_name)} → ${q(row.target_name)} to ${linkType(row)}`, { target_type: 'session', target_id: row.target_session_id, target_name: row.target_name });
    },
  },
  {
    method: 'DELETE', path: /^\/api\/context-links\/([^/]+)$/,
    before: (m) => link(m[1]),
    after: ({ before }) => event(before?.tab_id, 'link_removed', 'changes', `You removed the link ${q(before?.source_name)} → ${q(before?.target_name)} (${linkType(before)})`, { target_type: 'session', target_id: before?.target_session_id, target_name: before?.target_name }),
  },
  // --- Containers -------------------------------------------------------------
  {
    method: 'POST', path: /^\/api\/containers$/,
    after: ({ body }) => event(body?.tab_id, 'container_created', 'changes', `You created ${body?.kind ?? 'context'} container ${q(body?.name)}`, { target_type: 'container', target_id: body?.id, target_name: body?.name }),
  },
  {
    method: 'PATCH', path: /^\/api\/containers\/([^/]+)$/,
    before: (m) => container(m[1]),
    after: ({ before, match }) => {
      const now = container(match[1]);
      if (!before || !now) return null;
      const parts: string[] = [];
      if (now.name !== before.name) parts.push(`renamed container ${q(before.name)} to ${q(now.name)}`);
      if (now.kind !== before.kind) parts.push(`made container ${q(now.name)} a ${now.kind} container`);
      if (parts.length === 0) return null;
      return event(now.tab_id, 'container_updated', 'changes', `You ${parts.join(' and ')}`, { target_type: 'container', target_id: now.id, target_name: now.name });
    },
  },
  {
    method: 'DELETE', path: /^\/api\/containers\/([^/]+)$/,
    before: (m) => container(m[1]),
    after: ({ before }) => event(before?.tab_id, 'container_deleted', 'changes', `You deleted container ${q(before?.name)}`, { target_type: 'container', target_id: before?.id, target_name: before?.name }),
  },
  {
    method: 'PATCH', path: /^\/api\/containers\/([^/]+)\/tab$/,
    before: (m) => container(m[1]),
    after: ({ before, match }) => {
      const now = container(match[1]);
      if (!before || !now || now.tab_id === before.tab_id) return null;
      return [
        event(before.tab_id, 'container_moved_out', 'changes', `You moved container ${q(now.name)} to space ${q(tab(now.tab_id)?.name)}`),
        event(now.tab_id, 'container_moved_in', 'changes', `You moved container ${q(now.name)} here from space ${q(tab(before.tab_id)?.name)}`),
      ].filter((entry): entry is SpaceLogEvent => entry !== null);
    },
  },
  // --- The space itself -------------------------------------------------------
  {
    method: 'POST', path: /^\/api\/tabs$/,
    after: ({ body }) => event(createdId(body), 'space_created', 'changes', `You created this space`),
  },
  {
    method: 'POST', path: /^\/api\/tabs\/([^/]+)\/copy$/,
    before: (m) => tab(m[1]),
    after: ({ before, body }) => event(createdId(body), 'space_copied', 'changes', `You created this space as a copy of ${q(before?.name)}`),
  },
  {
    method: 'POST', path: /^\/api\/tabs\/import$/,
    after: ({ body }) => event(createdId(body), 'space_imported', 'changes', 'You imported this space from a file'),
  },
  {
    method: 'POST', path: /^\/api\/patterns\/([^/]+)\/apply$/,
    after: ({ body }) => event(createdId(body), 'pattern_applied', 'changes',
      `You added the ${q(body?.pattern ?? 'agentic')} pattern${body?.started ? ' and started it' : ''}`),
  },
  {
    method: 'POST', path: /^\/api\/tabs\/([^/]+)\/export$/,
    after: ({ match }) => event(match[1], 'space_exported', 'changes', 'You exported this space to a file'),
  },
  {
    method: 'PATCH', path: /^\/api\/tabs\/([^/]+)$/,
    before: (m) => tab(m[1]),
    after: ({ before, match }) => {
      const now = tab(match[1]);
      if (!before || !now || now.name === before.name) return null;
      return event(now.id, 'space_renamed', 'changes', `You renamed this space from ${q(before.name)} to ${q(now.name)}`);
    },
  },
  {
    method: 'PUT', path: /^\/api\/tabs\/([^/]+)\/context$/,
    before: (m) => tab(m[1]),
    after: ({ before, match }) => {
      const now = tab(match[1]);
      if (!now || (before?.context ?? '') === (now.context ?? '')) return null;
      return event(now.id, 'space_brief', 'changes', now.context ? 'You updated the space brief' : 'You cleared the space brief', { level: 'info' });
    },
  },
  {
    method: 'PUT', path: /^\/api\/tabs\/([^/]+)\/open$/,
    before: (m) => tab(m[1]),
    after: ({ before, match }) => {
      const now = tab(match[1]);
      if (!before || !now || now.is_open === before.is_open) return null;
      return event(now.id, now.is_open ? 'space_opened' : 'space_closed', 'changes', now.is_open ? 'You pinned this space to the tab bar' : 'You unpinned this space from the tab bar', { level: 'info' });
    },
  },
  {
    method: 'PUT', path: /^\/api\/tabs\/([^/]+)\/folder$/,
    before: (m) => tab(m[1]),
    after: ({ before, match }) => {
      const now = tab(match[1]);
      if (!before || !now || (now.folder_id ?? null) === (before.folder_id ?? null)) return null;
      const galaxy = now.folder_id ? one('SELECT name FROM tab_folders WHERE id = ?', now.folder_id) : null;
      return event(now.id, 'space_galaxy', 'changes', galaxy ? `You moved this space to galaxy ${q(galaxy.name)}` : 'You took this space out of its galaxy', { level: 'info' });
    },
  },
  {
    method: 'PUT', path: /^\/api\/tabs\/([^/]+)\/(repos|skills|agents|injectors)$/,
    after: ({ match }) => {
      const label = match[2] === 'repos' ? 'repositories' : match[2] === 'skills' ? 'skills' : match[2] === 'injectors' ? 'injectors' : 'agent pool';
      return event(tab(match[1])?.id, `space_${match[2]}`, 'changes', `You changed the space's ${label}`, { level: 'info' });
    },
  },
  // --- Documents --------------------------------------------------------------
  {
    method: 'POST', path: /^\/api\/documents$/,
    after: ({ body }) => event(body?.session?.tab_id, 'document_created', 'changes', `You created document ${q(body?.session?.name)}`, { target_type: 'document', target_id: body?.session?.id, target_name: body?.session?.name }),
  },
  // --- Scheduled agents -------------------------------------------------------
  {
    method: 'PUT', path: /^\/api\/scheduled-agents\/([^/]+)\/space$/,
    before: (m) => one('SELECT id, name, tab_id FROM scheduled_agents WHERE id = ?', m[1]),
    after: ({ before, match }) => {
      const now = one('SELECT id, name, tab_id FROM scheduled_agents WHERE id = ?', match[1]);
      if (!before || !now || (now.tab_id ?? null) === (before.tab_id ?? null)) return null;
      const target = { target_type: 'scheduled_agent', target_id: now.id, target_name: now.name };
      return [
        event(before.tab_id, 'agent_disconnected', 'changes', `You took scheduled agent ${q(now.name)} out of this space`, target),
        event(now.tab_id, 'agent_connected', 'changes', `You connected scheduled agent ${q(now.name)} to this space`, target),
      ].filter((entry): entry is SpaceLogEvent => entry !== null);
    },
  },
  {
    method: 'POST', path: /^\/api\/scheduled-agents\/([^/]+)\/enabled$/,
    after: ({ match }) => {
      const now = one('SELECT id, name, tab_id, enabled FROM scheduled_agents WHERE id = ?', match[1]);
      if (!now) return null;
      return event(now.tab_id, 'agent_enabled', 'changes', `You ${now.enabled ? 'turned on' : 'paused'} scheduled agent ${q(now.name)}`, { target_type: 'scheduled_agent', target_id: now.id, target_name: now.name });
    },
  },
  {
    method: 'DELETE', path: /^\/api\/scheduled-agents\/([^/]+)$/,
    before: (m) => one('SELECT id, name, tab_id FROM scheduled_agents WHERE id = ?', m[1]),
    after: ({ before }) => event(before?.tab_id, 'agent_deleted', 'changes', `You deleted scheduled agent ${q(before?.name)}`, { target_type: 'scheduled_agent', target_id: before?.id, target_name: before?.name }),
  },
  // --- Group chats, queues, triggers, databases, functions --------------------
  {
    method: 'POST', path: /^\/api\/(hubs|teams|queues|triggers|databases|functions|sources|todo-lists)$/,
    after: ({ match, body }) => {
      const type = NODE_TYPES[match[1]];
      const id = createdId(body);
      const row = id ? one(`SELECT id, name, tab_id FROM ${type.table} WHERE id = ?`, id) : null;
      return event(row?.tab_id, `${type.label.replace(' ', '_')}_created`, 'changes', `You created ${type.label} ${q(row?.name)}`, { target_type: type.label, target_id: row?.id, target_name: row?.name });
    },
  },
  {
    method: 'PATCH', path: /^\/api\/(hubs|teams|queues|triggers|databases|functions|sources|todo-lists)\/([^/]+)$/,
    before: (m) => one(`SELECT * FROM ${NODE_TYPES[m[1]].table} WHERE id = ?`, m[2]),
    after: ({ match, before }) => {
      const type = NODE_TYPES[match[1]];
      const now = one(`SELECT * FROM ${type.table} WHERE id = ?`, match[2]);
      if (!before || !now) return null;
      const parts: string[] = [];
      if (now.name !== before.name) parts.push(`renamed ${type.label} ${q(before.name)} to ${q(now.name)}`);
      if ('enabled' in now && now.enabled !== before.enabled) parts.push(`${now.enabled ? 'turned on' : 'turned off'} ${type.label} ${q(now.name)}`);
      if ('paused' in now && now.paused !== before.paused) parts.push(`${now.paused ? 'paused' : 'resumed'} ${type.label} ${q(now.name)}`);
      if (parts.length === 0) return null;
      return event(now.tab_id, `${type.label.replace(' ', '_')}_updated`, 'changes', `You ${parts.join(' and ')}`, { target_type: type.label, target_id: now.id, target_name: now.name });
    },
  },
  {
    method: 'DELETE', path: /^\/api\/(hubs|teams|queues|triggers|databases|functions|sources|todo-lists)\/([^/]+)$/,
    before: (m) => one(`SELECT id, name, tab_id FROM ${NODE_TYPES[m[1]].table} WHERE id = ?`, m[2]),
    after: ({ match, before }) => {
      const type = NODE_TYPES[match[1]];
      return event(before?.tab_id, `${type.label.replace(' ', '_')}_deleted`, 'changes', `You deleted ${type.label} ${q(before?.name)}`, { target_type: type.label, target_id: before?.id, target_name: before?.name });
    },
  },
];

/** Express middleware that records the user's changes in the space log. */
export function spaceLogRecorder(onLogged: (tabId: string, entry: SpaceLogEntry) => void = () => {}) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const path = req.path;
    if (!path.startsWith('/api/') || path.startsWith('/api/agent/')) return next();
    let rule: Rule | undefined;
    let match: RegExpMatchArray | null = null;
    for (const candidate of RULES) {
      if (candidate.method !== req.method) continue;
      match = path.match(candidate.path);
      if (match) { rule = candidate; break; }
    }
    if (!rule || !match) return next();
    let before: Before = null;
    try {
      before = rule.before ? rule.before(match, req) : null;
    } catch (error: any) {
      console.error('[space-log] Could not read before a change:', error?.message ?? error);
    }
    let body: any;
    const json = res.json.bind(res);
    res.json = (value: any) => { body = value; return json(value); };
    const found = { rule, match };
    res.on('finish', () => {
      const ok = res.statusCode >= 200 && res.statusCode < 300;
      if (!ok && !(found.rule.onError && res.statusCode >= 400)) return;
      try {
        const result = found.rule.after({ match: found.match, req, status: res.statusCode, body, before });
        const events = (Array.isArray(result) ? result : [result]).filter((entry): entry is SpaceLogEvent => !!entry);
        for (const entry of events) onLogged(entry.tab_id, recordSpaceLog(entry));
      } catch (error: any) {
        console.error('[space-log] Could not record a change:', error?.message ?? error);
      }
    });
    next();
  };
}
