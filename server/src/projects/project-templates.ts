import { parseFolderSnapshots, restoreDocFolders, snapshotDocFolders, type FolderSnapshot } from '../nodes/documents/doc-folders';
import { parseTodoListSnapshots, restoreTodoLists, snapshotTodoLists, type TodoListSnapshot } from '../nodes/todo-lists';
import { parseSourceSnapshots, restoreSources, snapshotSources, type SourceSnapshot } from '../nodes/sources';
import { existingInjectorChoices, getSessionInjectors, getTabInjectors, setSessionInjectors, setTabInjectors } from '../instructions/injectors';
import { v4 as uuid } from 'uuid';
import { getDb } from '../db/db';
import { getTab, type AgentPoolMode, type TabWithCounts } from './tabs';
import type { PermissionMode } from '../nodes/sessions/sessions';

const PERMISSION_MODES: PermissionMode[] = [
  'ask',
  'assisted',
  'workspace_tools',
  'workspace_tools_network',
  'full_access',
];

interface SnapshotSession {
  document?: string;
  key: string;
  name: string;
  shell: string;
  permission_mode: PermissionMode;
  no_ask_user: number;
  /** Missing in templates saved before Claude Code support (means Copilot). */
  cli?: 'copilot' | 'claude';
  position_x: number;
  position_y: number;
  container_key: string | null;
  agents: { agent_id: string; role: 'primary' | 'sub' }[];
  allowed_subagents: string[];
  /** Missing in templates saved before injectors. */
  injectors?: { id: string; enabled: boolean }[];
}

interface SnapshotContainer {
  key: string;
  name: string;
  kind: string;
  custom_definition: string;
  color: string;
  position_x: number;
  position_y: number;
  width: number;
  height: number;
}

interface SnapshotLink {
  source_key: string;
  target_key: string;
  link_type: string;
  custom_name: string;
  custom_definition: string;
}

interface SnapshotFlow {
  key: string;
  name: string;
  goal: string;
  nodes: {
    key: string;
    session_key: string;
    name: string;
    role: string;
    instructions: string;
    approval_required: number;
    max_retries: number;
  }[];
  edges: {
    source_node_key: string;
    target_node_key: string;
    trigger: string;
  }[];
}

interface ProjectSnapshotBody {
  context: string | null;
  agent_ids: string[];
  skill_ids: string[];
  repo_ids: string[];
  injectors?: { id: string; enabled: boolean }[];
  /** Missing in templates saved before document folders. */
  doc_folders?: FolderSnapshot[];
  /** Missing in templates saved before source nodes. */
  sources?: SourceSnapshot[];
  todo_lists?: TodoListSnapshot[];
  containers: SnapshotContainer[];
  sessions: SnapshotSession[];
  links: SnapshotLink[];
  flows: SnapshotFlow[];
}

interface ProjectSnapshot extends ProjectSnapshotBody {
  version: 3;
  agent_pool_mode: AgentPoolMode;
}

export interface ProjectTemplate {
  id: string;
  name: string;
  source_tab_name: string;
  session_count: number;
  container_count: number;
  flow_count: number;
  created_at: string;
  updated_at: string;
}

interface ProjectTemplateRow {
  id: string;
  name: string;
  source_tab_name: string;
  snapshot_json: string;
  created_at: string;
  updated_at: string;
}

export interface ProjectCloneResult {
  tab: TabWithCounts;
  sessionIds: string[];
  containerIds: string[];
  flowIds: string[];
  mappings: {
    sessions: Record<string, string>;
    containers: Record<string, string>;
    flows: Record<string, string>;
  };
}

export class ProjectTemplateError extends Error {
  constructor(
    message: string,
    public readonly code: 'not_found' | 'invalid_snapshot' | 'name_conflict'
  ) {
    super(message);
  }
}

function parseSnapshot(json: string): ProjectSnapshot {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new ProjectTemplateError('The saved template is not valid JSON.', 'invalid_snapshot');
  }
  const snapshot = value as Partial<ProjectSnapshotBody> & {
    version?: unknown;
    agent_pool_mode?: unknown;
  };
  if (
    (snapshot.version !== 1 && snapshot.version !== 2 && snapshot.version !== 3) ||
    !Array.isArray(snapshot.agent_ids) ||
    !Array.isArray(snapshot.skill_ids) ||
    !Array.isArray(snapshot.repo_ids) ||
    !Array.isArray(snapshot.sessions) ||
    !Array.isArray(snapshot.containers) ||
    !Array.isArray(snapshot.links) ||
    !Array.isArray(snapshot.flows) ||
    (snapshot.context !== null && typeof snapshot.context !== 'string')
  ) {
    throw new ProjectTemplateError('The saved template uses an unsupported format.', 'invalid_snapshot');
  }
  if (
    snapshot.version !== 1 &&
    snapshot.agent_pool_mode !== 'all' &&
    snapshot.agent_pool_mode !== 'selected'
  ) {
    throw new ProjectTemplateError('The saved template uses an unsupported format.', 'invalid_snapshot');
  }
  if (
    snapshot.version === 3 &&
    snapshot.sessions.some((session) => {
      const candidate = session as Partial<SnapshotSession>;
      return (
        !PERMISSION_MODES.includes(candidate.permission_mode as PermissionMode) ||
        (candidate.no_ask_user !== 0 && candidate.no_ask_user !== 1)
      );
    })
  ) {
    throw new ProjectTemplateError('The saved template uses an unsupported permission configuration.', 'invalid_snapshot');
  }

  const body = snapshot as ProjectSnapshotBody;
  return {
    ...body,
    version: 3,
    sessions: body.sessions.map((session) => {
      const legacy = session as SnapshotSession & {
        permission_mode?: PermissionMode;
        no_ask_user?: number;
      };
      return {
        ...legacy,
        permission_mode: PERMISSION_MODES.includes(legacy.permission_mode as PermissionMode)
          ? legacy.permission_mode as PermissionMode
          : 'ask',
        no_ask_user: legacy.no_ask_user === 1 ? 1 : 0,
      };
    }),
    // Version 1 used an empty list as an implicit full-roster selection.
    agent_pool_mode: snapshot.version === 1
      ? (body.agent_ids.length === 0 ? 'all' : 'selected')
      : snapshot.agent_pool_mode as AgentPoolMode,
  };
}

function summarize(row: ProjectTemplateRow): ProjectTemplate {
  const snapshot = parseSnapshot(row.snapshot_json);
  return {
    id: row.id,
    name: row.name,
    source_tab_name: row.source_tab_name,
    session_count: snapshot.sessions.length,
    container_count: snapshot.containers.length,
    flow_count: snapshot.flows.length,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function listProjectTemplates(): ProjectTemplate[] {
  const rows = getDb().prepare(
    `SELECT id, name, source_tab_name, snapshot_json, created_at, updated_at
     FROM project_templates ORDER BY name COLLATE NOCASE`
  ).all() as ProjectTemplateRow[];
  return rows.map(summarize);
}

function captureProject(tabId: string): { sourceTabName: string; snapshot: ProjectSnapshot } {
  const db = getDb();
  const tab = getTab(tabId);
  if (!tab) throw new ProjectTemplateError('Project tab not found.', 'not_found');

  const containers = db.prepare(
    `SELECT id, name, kind, custom_definition, color, position_x, position_y, width, height
     FROM containers WHERE tab_id = ? ORDER BY created_at, id`
  ).all(tabId) as (Omit<SnapshotContainer, 'key'> & { id: string })[];
  const containerKeys = new Map(containers.map((container, index) => [container.id, `container-${index + 1}`]));

  const sessions = db.prepare(
    `SELECT id, name, shell, permission_mode, no_ask_user, cli,
            position_x, position_y, container_id
     FROM sessions WHERE tab_id = ? ORDER BY created_at, id`
  ).all(tabId) as {
    id: string;
    name: string;
    shell: string;
    permission_mode: PermissionMode;
    no_ask_user: number;
    cli: string | null;
    position_x: number;
    position_y: number;
    container_id: string | null;
  }[];
  const sessionKeys = new Map(sessions.map((session, index) => [session.id, `session-${index + 1}`]));

  const links = db.prepare(
    `SELECT source_session_id, target_session_id, link_type, custom_name, custom_definition
     FROM context_links
     WHERE source_session_id IN (SELECT id FROM sessions WHERE tab_id = ?)
       AND target_session_id IN (SELECT id FROM sessions WHERE tab_id = ?)
     ORDER BY created_at, id`
  ).all(tabId, tabId) as {
    source_session_id: string;
    target_session_id: string;
    link_type: string;
    custom_name: string;
    custom_definition: string;
  }[];

  const flows = db.prepare(
    `SELECT id, name, goal FROM agent_flows WHERE tab_id = ? ORDER BY created_at, id`
  ).all(tabId) as { id: string; name: string; goal: string }[];

  const snapshot: ProjectSnapshot = {
    version: 3,
    context: tab.context,
    agent_pool_mode: tab.agent_pool_mode,
    agent_ids: tab.agent_ids,
    skill_ids: tab.skill_ids,
    repo_ids: tab.repo_ids,
    injectors: getTabInjectors(tabId).map(({ id, enabled }) => ({ id, enabled })),
    containers: containers.map(({ id, ...container }) => ({
      ...container,
      key: containerKeys.get(id)!,
    })),
    sessions: sessions.map((session) => ({
      document: (db.prepare('SELECT content FROM markdown_documents WHERE session_id = ?').get(session.id) as { content: string } | undefined)?.content,
      key: sessionKeys.get(session.id)!,
      name: session.name,
      shell: session.shell,
      permission_mode: session.permission_mode,
      no_ask_user: session.no_ask_user,
      ...(session.cli === 'claude' ? { cli: 'claude' as const } : {}),
      position_x: session.position_x,
      position_y: session.position_y,
      container_key: session.container_id ? containerKeys.get(session.container_id) ?? null : null,
      agents: db.prepare(
        `SELECT agent_id, role FROM session_agents WHERE session_id = ? ORDER BY assigned_at, agent_id`
      ).all(session.id) as SnapshotSession['agents'],
      allowed_subagents: (
        db.prepare(
          'SELECT agent_type FROM allowed_subagents WHERE session_id = ? ORDER BY agent_type'
        ).all(session.id) as { agent_type: string }[]
      ).map((row) => row.agent_type),
      injectors: getSessionInjectors(session.id).map(({ id, enabled }) => ({ id, enabled })),
    })),
    doc_folders: snapshotDocFolders(tabId, (id) => sessionKeys.get(id)),
    sources: snapshotSources(tabId, (id) => sessionKeys.get(id)),
    todo_lists: snapshotTodoLists(tabId, (id) => sessionKeys.get(id)),
    links: links.map((link) => ({
      source_key: sessionKeys.get(link.source_session_id)!,
      target_key: sessionKeys.get(link.target_session_id)!,
      link_type: link.link_type,
      custom_name: link.custom_name,
      custom_definition: link.custom_definition,
    })),
    flows: flows.map((flow, flowIndex) => {
      const nodes = db.prepare(
        `SELECT id, session_id, name, role, instructions, approval_required, max_retries
         FROM agent_flow_nodes WHERE flow_id = ? ORDER BY created_at, id`
      ).all(flow.id) as {
        id: string;
        session_id: string;
        name: string;
        role: string;
        instructions: string;
        approval_required: number;
        max_retries: number;
      }[];
      const nodeKeys = new Map(nodes.map((node, index) => [node.id, `node-${index + 1}`]));
      const edges = db.prepare(
        `SELECT source_node_id, target_node_id, trigger
         FROM agent_flow_edges WHERE flow_id = ? ORDER BY created_at, id`
      ).all(flow.id) as {
        source_node_id: string;
        target_node_id: string;
        trigger: string;
      }[];
      return {
        key: `flow-${flowIndex + 1}`,
        name: flow.name,
        goal: flow.goal,
        nodes: nodes.map(({ id, session_id, ...node }) => ({
          ...node,
          key: nodeKeys.get(id)!,
          session_key: sessionKeys.get(session_id)!,
        })),
        edges: edges.map((edge) => ({
          source_node_key: nodeKeys.get(edge.source_node_id)!,
          target_node_key: nodeKeys.get(edge.target_node_id)!,
          trigger: edge.trigger,
        })),
      };
    }),
  };
  return { sourceTabName: tab.name, snapshot };
}

export function saveProjectTemplate(tabId: string, name: string): ProjectTemplate {
  const db = getDb();
  const normalizedName = name.trim();
  if (!normalizedName) {
    throw new ProjectTemplateError('Template name cannot be empty.', 'invalid_snapshot');
  }
  const { sourceTabName, snapshot } = captureProject(tabId);
  const id = uuid();
  try {
    db.transaction(() => {
      db.prepare(
        `INSERT INTO project_templates (id, name, source_tab_name, snapshot_json)
         VALUES (?, ?, ?, ?)`
      ).run(id, normalizedName, sourceTabName, JSON.stringify(snapshot));
    })();
  } catch (error: any) {
    if (error?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      throw new ProjectTemplateError('A project template with that name already exists.', 'name_conflict');
    }
    throw error;
  }
  const row = db.prepare(
    `SELECT id, name, source_tab_name, snapshot_json, created_at, updated_at
     FROM project_templates WHERE id = ?`
  ).get(id) as ProjectTemplateRow;
  return summarize(row);
}

export function deleteProjectTemplate(id: string): boolean {
  return getDb().prepare('DELETE FROM project_templates WHERE id = ?').run(id).changes > 0;
}

function instantiateProject(name: string, snapshot: ProjectSnapshot): ProjectCloneResult {
  const db = getDb();
  const normalizedName = name.trim();
  if (!normalizedName) {
    throw new ProjectTemplateError('Project name cannot be empty.', 'invalid_snapshot');
  }
  const tabId = uuid();
  const sessionIds: Record<string, string> = {};
  const containerIds: Record<string, string> = {};
  const flowIds: Record<string, string> = {};
  const nodeIds: Record<string, string> = {};

  const nextPosition = (
    db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS value FROM tabs').get() as { value: number }
  ).value;
  db.prepare(
    `INSERT INTO tabs (id, name, position, context, agent_pool_mode)
     VALUES (?, ?, ?, ?, ?)`
  ).run(tabId, normalizedName, nextPosition, snapshot.context, snapshot.agent_pool_mode);

  const attachExisting = (
    table: 'tab_agents' | 'tab_skills' | 'tab_repos',
    idColumn: 'agent_id' | 'skill_id' | 'repo_id',
    sourceTable: 'agents' | 'skills' | 'repos',
    ids: string[]
  ) => {
    const insert = db.prepare(
      `INSERT INTO ${table} (tab_id, ${idColumn})
       SELECT ?, ? WHERE EXISTS (SELECT 1 FROM ${sourceTable} WHERE id = ?)`
    );
    for (const id of new Set(ids)) insert.run(tabId, id, id);
  };
  attachExisting('tab_agents', 'agent_id', 'agents', snapshot.agent_ids);
  attachExisting('tab_skills', 'skill_id', 'skills', snapshot.skill_ids);
  attachExisting('tab_repos', 'repo_id', 'repos', snapshot.repo_ids);
  setTabInjectors(tabId, existingInjectorChoices(snapshot.injectors));

  const insertContainer = db.prepare(
    `INSERT INTO containers
       (id, name, kind, custom_definition, color, position_x, position_y, width, height, tab_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const container of snapshot.containers) {
    const id = uuid();
    containerIds[container.key] = id;
    insertContainer.run(
      id, container.name, container.kind, container.custom_definition, container.color,
      container.position_x, container.position_y, container.width, container.height, tabId
    );
  }

  const insertSession = db.prepare(
    `INSERT INTO sessions
       (id, name, status, shell, token, permission_mode, no_ask_user,
        container_id, tab_id, position_x, position_y, cli)
     VALUES (?, ?, 'idle', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const session of snapshot.sessions) {
    const id = uuid();
    sessionIds[session.key] = id;
    insertSession.run(
      id, session.name, session.shell, uuid(), session.permission_mode, session.no_ask_user,
      session.container_key ? containerIds[session.container_key] ?? null : null,
      tabId, session.position_x, session.position_y,
      session.cli === 'claude' ? 'claude' : 'copilot'
    );
    if (session.document !== undefined) {
      if (typeof session.document !== 'string' || Buffer.byteLength(session.document, 'utf8') > 64 * 1024) {
        throw new ProjectTemplateError('Invalid Markdown document in project snapshot', 'invalid_snapshot');
      }
      db.prepare("UPDATE sessions SET kind = 'document' WHERE id = ?").run(id);
      db.prepare(`INSERT INTO markdown_documents (session_id, content, created_at, updated_at)
        VALUES (?, ?, ?, ?)`).run(id, session.document, new Date().toISOString(), new Date().toISOString());
    }
  }

  const insertSessionAgent = db.prepare(
    `INSERT INTO session_agents (session_id, agent_id, role, status)
     SELECT ?, ?, ?, 'idle' WHERE EXISTS (SELECT 1 FROM agents WHERE id = ?)`
  );
  const insertAllowed = db.prepare(
    'INSERT INTO allowed_subagents (session_id, agent_type) VALUES (?, ?)'
  );
  for (const session of snapshot.sessions) {
    const sessionId = sessionIds[session.key];
    for (const agent of session.agents) {
      insertSessionAgent.run(sessionId, agent.agent_id, agent.role, agent.agent_id);
    }
    for (const agentType of new Set(session.allowed_subagents)) {
      insertAllowed.run(sessionId, agentType);
    }
    setSessionInjectors(sessionId, existingInjectorChoices(session.injectors));
  }

  restoreDocFolders(tabId, parseFolderSnapshots(snapshot.doc_folders), (key) => sessionIds[key]);
  restoreSources(tabId, parseSourceSnapshots(snapshot.sources), (key) => sessionIds[key]);
  restoreTodoLists(tabId, parseTodoListSnapshots(snapshot.todo_lists), (key) => sessionIds[key]);

  const insertLink = db.prepare(
    `INSERT INTO context_links
       (id, source_session_id, target_session_id, link_type, custom_name, custom_definition,
        source_copilot_session_id, max_turn_index, is_fork_origin)
     VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 0)`
  );
  for (const link of snapshot.links) {
    const source = sessionIds[link.source_key];
    const target = sessionIds[link.target_key];
    if (!source || !target) {
      throw new ProjectTemplateError('A saved relationship references a missing session.', 'invalid_snapshot');
    }
    insertLink.run(
      uuid(), source, target, link.link_type, link.custom_name, link.custom_definition
    );
  }

  const insertFlow = db.prepare(
    `INSERT INTO agent_flows (id, tab_id, name, goal, status)
     VALUES (?, ?, ?, ?, 'draft')`
  );
  const insertNode = db.prepare(
    `INSERT INTO agent_flow_nodes
       (id, flow_id, session_id, name, role, instructions, approval_required, max_retries)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertEdge = db.prepare(
    `INSERT INTO agent_flow_edges
       (id, flow_id, source_node_id, target_node_id, trigger)
     VALUES (?, ?, ?, ?, ?)`
  );
  for (const flow of snapshot.flows) {
    const flowId = uuid();
    flowIds[flow.key] = flowId;
    insertFlow.run(flowId, tabId, flow.name, flow.goal);
    for (const node of flow.nodes) {
      const sessionId = sessionIds[node.session_key];
      if (!sessionId) {
        throw new ProjectTemplateError('A saved flow node references a missing session.', 'invalid_snapshot');
      }
      const nodeId = uuid();
      nodeIds[`${flow.key}:${node.key}`] = nodeId;
      insertNode.run(
        nodeId, flowId, sessionId, node.name, node.role, node.instructions,
        node.approval_required, node.max_retries
      );
    }
    for (const edge of flow.edges) {
      const source = nodeIds[`${flow.key}:${edge.source_node_key}`];
      const target = nodeIds[`${flow.key}:${edge.target_node_key}`];
      if (!source || !target) {
        throw new ProjectTemplateError('A saved flow edge references a missing node.', 'invalid_snapshot');
      }
      insertEdge.run(uuid(), flowId, source, target, edge.trigger);
    }
  }

  return {
    tab: getTab(tabId)!,
    sessionIds: Object.values(sessionIds),
    containerIds: Object.values(containerIds),
    flowIds: Object.values(flowIds),
    mappings: { sessions: sessionIds, containers: containerIds, flows: flowIds },
  };
}

export function createProjectFromTemplate(templateId: string, name: string): ProjectCloneResult {
  const db = getDb();
  const row = db.prepare(
    'SELECT snapshot_json FROM project_templates WHERE id = ?'
  ).get(templateId) as { snapshot_json: string } | undefined;
  if (!row) throw new ProjectTemplateError('Project template not found.', 'not_found');
  const snapshot = parseSnapshot(row.snapshot_json);
  return db.transaction(() => instantiateProject(name, snapshot))();
}

export function copyProject(tabId: string, name: string): ProjectCloneResult {
  const db = getDb();
  return db.transaction(() => {
    const { snapshot } = captureProject(tabId);
    return instantiateProject(name, snapshot);
  })();
}
