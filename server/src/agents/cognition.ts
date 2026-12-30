import { findFreeSpot } from '../projects/map-space';
import { Router } from 'express';
import { getDb } from '../db/db';
import {
  createSession, forkSession, getAllSessions, getSession, getSessionByToken, updateSession,
  hasManagedTerminalRuntime, type SessionWithAgents,
} from '../nodes/sessions/sessions';
import {
  canSessionsRelate, createContextLink, deleteContextLink, getAllContextLinks,
  getContainerSources, getIncomingLinks, type ContextLink,
} from '../relationships/context';
import {
  createContainer, getAllContainers, getContainer, getIsolatingContainer,
  setAllowedSubagents, getAllowedSubagents, setSessionContainer, updateContainer,
  type ContainerWithMembers,
} from '../relationships/containers';
import { getTabForSession } from '../projects/tabs';
import { listSessionSkills } from '../instructions/session-skills';
import { describeCognitionAction, recordGraphEvent, type CognitionActionBefore, type GraphEvent } from './graph-events';
import { getCopilotSessionMaxTurnIndex } from '../cli/copilot-store';
import { CustomDefinitionError } from '../relationships/custom-definitions';
import {
  addFlowNode, buildAgentFlowCopilotArgs, createFlow, getFlow, getFlowRunDetail,
  startFlow, updateFlow,
} from '../automation/agent-flows';
import { isSessionLive } from '../cli/copilot-events';
import { resolveSessionPluginLaunch } from '../instructions/plugins';
import { agentChannels, isMessageDeliveryRunning } from '../teamwork/messaging';
import { hubsForSession } from '../teamwork/hubs';
import { hasRemoteJob, listMachines, MachineError, setSessionMachine } from '../machines/machines';
import { workerReadiness } from '../nodes/sessions/worker-readiness';
import { REMOTE_CLI } from '../cli/cli-support';
import { sessionCli, type SessionCli } from '../cli/session-cli';

export class CognitionError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

type ResourceKind = 'node' | 'container' | 'link';

function resources() {
  const db = getDb();
  db.exec(`CREATE TABLE IF NOT EXISTS cognition_resources (
    owner_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    resource_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('node', 'container', 'link')),
    PRIMARY KEY (owner_session_id, resource_id, kind)
  );
  CREATE TABLE IF NOT EXISTS cognition_runs (
    run_id TEXT PRIMARY KEY REFERENCES agent_flow_runs(id) ON DELETE CASCADE,
    owner_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    flow_id TEXT NOT NULL,
    request_id TEXT,
    UNIQUE(owner_session_id, request_id)
  );
  CREATE TABLE IF NOT EXISTS cognition_worker_flows (
    flow_id TEXT PRIMARY KEY REFERENCES agent_flows(id) ON DELETE CASCADE,
    owner_session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL
  )`);
  return db;
}

export function rememberCognitionResource(owner: string, id: string, kind: ResourceKind): void {
  resources().prepare('INSERT OR IGNORE INTO cognition_resources VALUES (?, ?, ?)').run(owner, id, kind);
}

function owns(owner: string, id: string, kind: ResourceKind): boolean {
  return !!resources().prepare(
    'SELECT 1 FROM cognition_resources WHERE owner_session_id = ? AND resource_id = ? AND kind = ?'
  ).get(owner, id, kind);
}

function deniedPair(a: string, b: string): boolean {
  return getAllContextLinks().some((link) => link.link_type === 'boundary' &&
    ((link.source_session_id === a && link.target_session_id === b) ||
      (link.source_session_id === b && link.target_session_id === a)));
}

function canManageNode(owner: SessionWithAgents, node: SessionWithAgents | null): node is SessionWithAgents {
  return !!node && node.tab_id === owner.tab_id && canSessionsRelate(owner.id, node.id) &&
    (node.id === owner.id || (owns(owner.id, node.id, 'node') && !deniedPair(owner.id, node.id)));
}

/** True when `ownerId` may manage `nodeId` (itself or a node it created, within boundaries). */
export function canCognitionManageNode(ownerId: string, nodeId: string): boolean {
  const owner = getSession(ownerId);
  return !!owner && owner.kind !== 'document' && canManageNode(owner, getSession(nodeId));
}

function manageable(owner: SessionWithAgents, id: string): SessionWithAgents {
  const node = getSession(id);
  if (!canManageNode(owner, node)) {
    throw new CognitionError('You can only change yourself and nodes you created in this project, within existing boundaries.', 403);
  }
  return node;
}

function canManageContainer(owner: SessionWithAgents, container: ContainerWithMembers): boolean {
  return container.tab_id === owner.tab_id && owns(owner.id, container.id, 'container') &&
    container.kind !== 'boundary' && !getIsolatingContainer(owner.id) &&
    container.session_ids.every((id) => id === owner.id ||
      (owns(owner.id, id, 'node') && !deniedPair(owner.id, id)));
}

/** Reuse the same boundary-aware placement for documents and idle worker nodes. */
export function nodePositionBeside(anchor: SessionWithAgents, kind: 'session' | 'document' = 'session'): { posX: number; posY: number } {
  // Beside the anchor and clear of every other card; inside the anchor's boundary, otherwise outside all containers.
  const inside = getIsolatingContainer(anchor.id);
  return findFreeSpot({
    tabId: anchor.tab_id,
    near: { x: anchor.position_x + 340, y: anchor.position_y },
    containerId: inside?.id ?? null,
    kind,
  }) ?? { posX: anchor.position_x + 340, posY: anchor.position_y };
}

function nodeView(node: SessionWithAgents, canManage: boolean) {
  return {
    id: node.id, name: node.name, kind: node.kind ?? 'session', status: node.status,
    tab_id: node.tab_id, container_id: node.container_id,
    position_x: node.position_x, position_y: node.position_y,
    agents: node.agents.map((agent) => ({ name: agent.agent_name, role: agent.role })),
    machine_id: node.machine_id ?? null,
    can_manage: canManage,
  };
}

function workerBusy(node: SessionWithAgents): boolean {
  const busy = resources().prepare(`
    SELECT 1 FROM agent_flow_node_runs n JOIN agent_flow_runs r ON r.id = n.run_id
    WHERE n.session_id = ? AND r.status IN ('running', 'paused')
    AND n.status IN ('pending', 'ready', 'waiting_approval', 'running') LIMIT 1
  `).get(node.id);
  return !!busy || hasManagedTerminalRuntime(node) || node.status !== 'idle' || hasRemoteJob(node.id) ||
    isMessageDeliveryRunning(node.id) || !!(node.copilot_session_id && isSessionLive(node.copilot_session_id));
}

/** The CLI a new worker runs: its owner's, where that can run. */
function workerCli(owner: SessionWithAgents, machineId: unknown): SessionCli | undefined {
  if (typeof machineId === 'string') return REMOTE_CLI;
  // A scheduled agent's runs use the default CLI, whatever its identity was created with.
  return owner.scheduled_agent_id ? undefined : sessionCli(owner);
}

/** Places a node on a remote machine (id) or back on this computer (null). */
function placeNode(nodeId: string, value: unknown): void {
  if (value === undefined) return;
  if (value !== null && typeof value !== 'string') throw new CognitionError('machineId must be a machine id, or null for the AI Space computer.');
  try {
    setSessionMachine(nodeId, value);
  } catch (error) {
    if (error instanceof MachineError) throw new CognitionError(error.message, error.status === 404 ? 404 : 400);
    throw error;
  }
}

function linkView(link: ContextLink) {
  return {
    id: link.id, source_session_id: link.source_session_id, target_session_id: link.target_session_id,
    link_type: link.link_type, custom_name: link.custom_name, custom_definition: link.custom_definition,
    is_fork_origin: link.is_fork_origin, max_turn_index: link.max_turn_index,
  };
}

export function getCognitionGraph(ownerId: string) {
  const owner = getSession(ownerId);
  if (!owner || owner.kind === 'document') throw new CognitionError('An AI Space session identity is required.', 403);
  const links = getAllContextLinks();
  const visible = new Set([owner.id]);
  for (const link of [...links.filter((link) => link.source_session_id === owner.id || link.target_session_id === owner.id),
    ...getIncomingLinks(owner.id), ...getContainerSources(owner.id)]) {
    visible.add(link.source_session_id);
    visible.add(link.target_session_id);
  }
  const nodes = getAllSessions().filter((node) =>
    node.tab_id === owner.tab_id && canSessionsRelate(owner.id, node.id) &&
    (visible.has(node.id) || owns(owner.id, node.id, 'node')));
  const ids = new Set(nodes.map((node) => node.id));
  const managed = new Set(nodes.filter((node) => node.id === owner.id ||
    (owns(owner.id, node.id, 'node') && !deniedPair(owner.id, node.id))).map((node) => node.id));
  const tab = getTabForSession(owner.id);
  const containers = getAllContainers().filter((container) => container.tab_id === owner.tab_id &&
    (container.id === owner.container_id || owns(owner.id, container.id, 'container')));
  return {
    self: nodeView(owner, true),
    project: tab ? { id: tab.id, name: tab.name, context: tab.context } : null,
    isolated: !!getIsolatingContainer(owner.id),
    allowed_subagents: getAllowedSubagents(owner.id),
    workers: workerReadiness(owner),
    skills: listSessionSkills(owner.id).filter((skill) => skill.enabled)
      .map((skill) => ({ name: skill.name, description: skill.description, source: skill.source })),
    nodes: nodes.map((node) => nodeView(node, managed.has(node.id))),
    machines: listMachines().map((machine) => ({
      id: machine.id, name: machine.name, online: machine.online,
      platform: machine.info.platform ?? null, hostname: machine.info.hostname ?? null,
    })),
    containers: containers.map((container) => ({
      id: container.id, name: container.name, kind: container.kind,
      custom_definition: container.custom_definition,
      position_x: container.position_x, position_y: container.position_y,
      width: container.width, height: container.height,
      session_ids: container.session_ids.filter((id) => ids.has(id)),
      can_manage: canManageContainer(owner, container),
    })),
    relationships: links.filter((link) => ids.has(link.source_session_id) && ids.has(link.target_session_id))
      .map((link) => ({ ...linkView(link), can_remove: owns(owner.id, link.id, 'link') &&
        managed.has(link.source_session_id) && managed.has(link.target_session_id) &&
        link.link_type !== 'boundary' && link.is_fork_origin !== 1 })),
    runs: listCognitionRuns(owner.id),
    messaging: {
      channels: agentChannels(owner.id),
      api: '/api/agent/messages',
    },
    group_chats: {
      hubs: hubsForSession(owner.id),
      api: '/api/agent/hubs',
    },
    actions: ['create_session', 'fork_self', 'start_session', 'create_container', 'update_node', 'update_container',
      'set_container', 'create_relationship', 'remove_relationship'],
    limits: [
      'This is your visible neighborhood, not a complete project inventory. Node visibility does not grant content access.',
      'Graph edits affect only yourself and resources you created in your current project.',
      'Boundary membership and existing boundary links cannot be changed here.',
      'Check workers.can_run before creating workers, forks, group chats or message channels; if false, ask the user to change your permission level.',
      'Supply a prompt when creating or forking to run the new worker immediately, or use start_session later.',
      'Worker execution uses existing session tool permissions; there is no separate spending approval.',
      'Use /api/agent/context, /api/agent/documents and /api/agent/memory for permitted content.',
      'Message connected sessions through /api/agent/messages; you can only message sessions a messaging connection allows.',
      'Group chats you belong to are under group_chats; post, claim tasks and finish through /api/agent/hubs. Claim a task before you work on it.',
    ],
  };
}

export interface CognitionChange {
  sessionIds: string[];
  createdSessionIds: string[];
  renamedSessionIds: string[];
  links: ContextLink[];
  removedLinkIds: string[];
  containersChanged: boolean;
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) {
    throw new CognitionError(`${field} needs 1-200 characters.`);
  }
  return value.trim();
}

function promptText(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') ||
    Buffer.byteLength(value, 'utf8') > 16 * 1024) {
    throw new CognitionError('prompt must contain task instructions up to 16 KB without binary data.');
  }
  return value.trim();
}

interface CognitionRunRecord {
  run_id: string;
  owner_session_id: string;
  session_id: string;
  flow_id: string;
  request_id: string | null;
}

export function listCognitionRuns(ownerId: string) {
  const owner = getSession(ownerId);
  if (!owner) throw new CognitionError('Session not found.', 404);
  const rows = resources().prepare(`
    SELECT c.*, r.status, r.started_at, r.completed_at
    FROM cognition_runs c JOIN agent_flow_runs r ON r.id = c.run_id
    WHERE c.owner_session_id = ?
    ORDER BY r.rowid DESC LIMIT 25
  `).all(ownerId) as (CognitionRunRecord & {
    status: string; started_at: string; completed_at: string | null;
  })[];
  return rows.filter((row) => canManageNode(owner, getSession(row.session_id)))
    .map((row) => ({
      id: row.run_id, flow_id: row.flow_id, session_id: row.session_id,
      status: row.status, started_at: row.started_at, completed_at: row.completed_at,
    }));
}

export function getCognitionRun(ownerId: string, runId: string) {
  const owner = getSession(ownerId);
  const row = resources().prepare(
    'SELECT * FROM cognition_runs WHERE owner_session_id = ? AND run_id = ?'
  ).get(ownerId, runId) as CognitionRunRecord | undefined;
  if (!owner || !row) throw new CognitionError('This run is not owned by your session.', 403);
  manageable(owner, row.session_id);
  const detail = getFlowRunDetail(row.flow_id, runId, ownerId);
  if (!detail) throw new CognitionError('Run not found.', 404);
  const step = detail.node_runs.find((node) => node.session_id === row.session_id);
  return {
    id: detail.id, flow_id: row.flow_id, session_id: row.session_id,
    status: detail.status, outcome: step?.status ?? null,
    started_at: detail.started_at, completed_at: detail.completed_at,
    output: step?.output ?? null, error: step?.error ?? null,
    logs: detail.logs, logs_truncated: detail.logs_truncated,
  };
}

export function canReadCognitionFlow(sessionId: string, flowId: string): boolean {
  const record = resources().prepare(
    'SELECT owner_session_id, session_id FROM cognition_worker_flows WHERE flow_id = ?'
  ).get(flowId) as { owner_session_id: string | null; session_id: string | null } | undefined;
  if (!record) return true;
  if (record.session_id === sessionId) return true;
  const owner = getSession(sessionId);
  return record.owner_session_id === sessionId && !!owner && !!record.session_id &&
    canManageNode(owner, getSession(record.session_id));
}

function preflightWorker(session: SessionWithAgents, prompt: string): void {
  try {
    buildAgentFlowCopilotArgs(session, prompt, null, resolveSessionPluginLaunch(session.id).dirs);
  } catch (error) {
    if (error instanceof Error) throw new CognitionError(error.message, 409);
    throw error;
  }
}

export function startCognitionRun(ownerId: string, nodeId: string, value: unknown, key?: unknown) {
  const prompt = promptText(value);
  const requestId = key === undefined ? null : text(key, 'requestId');
  const owner = getSession(ownerId);
  if (!owner) throw new CognitionError('Session not found.', 404);
  const node = manageable(owner, nodeId);
  if (node.id === owner.id || node.kind === 'document') {
    throw new CognitionError('Run a worker or fork you created, not your own active session or a document.', 409);
  }
  if (!node.tab_id) throw new CognitionError('The worker must belong to a project.', 409);
  if (requestId) {
    const previous = resources().prepare(`
      SELECT c.run_id, c.session_id, r.goal FROM cognition_runs c
      JOIN agent_flow_runs r ON r.id = c.run_id
      WHERE c.owner_session_id = ? AND c.request_id = ?
    `).get(ownerId, requestId) as { run_id: string; session_id: string; goal: string } | undefined;
    if (previous) {
      if (previous.session_id !== nodeId || previous.goal !== prompt) {
        throw new CognitionError('requestId was already used for a different worker or task.', 409);
      }
      return getCognitionRun(ownerId, previous.run_id);
    }
  }
  if (workerBusy(node)) {
    throw new CognitionError('This worker already has an active runtime. Monitor that run or create another fork.', 409);
  }
  preflightWorker(node, prompt);
  const previous = resources().prepare(
    'SELECT flow_id FROM cognition_runs WHERE owner_session_id = ? AND session_id = ? ORDER BY rowid DESC LIMIT 1'
  ).get(ownerId, nodeId) as { flow_id: string } | undefined;
  let flow = previous ? getFlow(previous.flow_id) : null;
  if (!flow || flow.nodes.length !== 1 || flow.nodes[0].session_id !== nodeId ||
    flow.nodes[0].approval_required || flow.edges.length > 0) {
    flow = createFlow(node.tab_id, `Cognition: ${node.name}`, prompt);
    resources().prepare('INSERT INTO cognition_worker_flows (flow_id, owner_session_id, session_id) VALUES (?, ?, ?)')
      .run(flow.id, ownerId, nodeId);
    addFlowNode(flow.id, {
      sessionId: node.id, name: node.name, role: 'worker',
      instructions: 'Complete the assigned task. Use your AI Space context and publish a self-contained result.',
      approvalRequired: false,
    });
  } else {
    updateFlow(flow.id, { name: `Cognition: ${node.name}`, goal: prompt });
  }
  const run = startFlow(flow.id, prompt);
  resources().prepare('INSERT INTO cognition_runs (run_id, owner_session_id, session_id, flow_id, request_id) VALUES (?, ?, ?, ?, ?)')
    .run(run.id, ownerId, nodeId, flow.id, requestId);
  return getCognitionRun(ownerId, run.id);
}

function geometry(input: Record<string, unknown>, container = false): Record<string, number> {
  const result: Record<string, number> = {};
  for (const key of container ? ['position_x', 'position_y', 'width', 'height'] : ['position_x', 'position_y']) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== 'number' || !Number.isFinite(input[key])) {
      throw new CognitionError(`${key} must be a finite number.`);
    }
    if ((key === 'width' || key === 'height') && input[key] < 100) {
      throw new CognitionError(`${key} must be at least 100.`);
    }
    result[key] = input[key];
  }
  return result;
}

function checkBoundaryPosition(node: SessionWithAgents, position: Record<string, number>): void {
  const boundary = getIsolatingContainer(node.id);
  if (!boundary) return;
  const x = position.position_x ?? node.position_x;
  const y = position.position_y ?? node.position_y;
  if (x < boundary.position_x || x > boundary.position_x + boundary.width ||
    y < boundary.position_y || y > boundary.position_y + boundary.height) {
    throw new CognitionError('Keep this node inside its existing boundary.', 403);
  }
}

export function applyCognitionAction(ownerId: string, value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CognitionError('An action object is required.');
  const input = value as Record<string, unknown>;
  const owner = getSession(ownerId);
  if (!owner || owner.kind === 'document') throw new CognitionError('An AI Space session identity is required.', 403);
  const change: CognitionChange = {
    sessionIds: [], createdSessionIds: [], renamedSessionIds: [],
    links: [], removedLinkIds: [], containersChanged: false,
  };
  let result: unknown;
  resources().transaction(() => {
    switch (input.action) {
      case 'create_session': {
        const name = text(input.name, 'name');
        const position = geometry(input);
        const boundary = getIsolatingContainer(owner.id);
        const beside = nodePositionBeside(owner);
        const node = createSession({
          name, tabId: owner.tab_id ?? undefined,
          permissionMode: owner.permission_mode, noAskUser: owner.no_ask_user === 1,
          cli: workerCli(owner, input.machineId),
          posX: position.position_x ?? beside.posX,
          posY: position.position_y ?? beside.posY,
        });
        if (boundary) {
          change.containersChanged = true;
          setSessionContainer(node.id, boundary.id);
          checkBoundaryPosition(getSession(node.id)!, position);
        }
        setAllowedSubagents(node.id, getAllowedSubagents(owner.id));
        placeNode(node.id, input.machineId);
        rememberCognitionResource(owner.id, node.id, 'node');
        change.sessionIds.push(node.id);
        change.createdSessionIds.push(node.id);
        result = nodeView(getSession(node.id)!, true);
        break;
      }
      case 'fork_self': {
        const cutoff = input.maxTurnIndex;
        if (cutoff !== undefined && (typeof cutoff !== 'number' || !Number.isInteger(cutoff) || cutoff < -1)) {
          throw new CognitionError('maxTurnIndex must be an integer of -1 or greater.');
        }
        if (cutoff !== undefined && (!owner.copilot_session_id || getIsolatingContainer(owner.id))) {
          throw new CognitionError('A history cutoff requires a bound, non-isolated session.', 409);
        }
        const latest = owner.copilot_session_id ? getCopilotSessionMaxTurnIndex(owner.copilot_session_id) ?? -1 : -1;
        if (typeof cutoff === 'number' && cutoff > latest) throw new CognitionError('maxTurnIndex is beyond recorded history.');
        const fork = forkSession(owner.id, {
          sourceCopilotSessionId: owner.copilot_session_id,
          sourceMaxTurnIndex: typeof cutoff === 'number' ? cutoff : latest,
        })!;
        if (input.name !== undefined) updateSession(fork.session.id, { name: text(input.name, 'name') });
        placeNode(fork.session.id, input.machineId);
        rememberCognitionResource(owner.id, fork.session.id, 'node');
        change.createdSessionIds.push(fork.session.id);
        if (fork.session.container_id) change.containersChanged = true;
        change.sessionIds.push(fork.session.id, ...fork.affectedTargetIds);
        change.links.push(...fork.links);
        result = { ...nodeView(getSession(fork.session.id)!, true), inherited_source_history: fork.inheritedSourceHistory };
        break;
      }
      case 'create_container': {
        const kind = input.kind ?? 'context';
        if (kind !== 'context' && kind !== 'history' && kind !== 'skills' && kind !== 'custom') {
          throw new CognitionError('Choose context, history, skills, or custom. Boundary and project-wide agent-pool changes require the user interface.', 403);
        }
        if (getIsolatingContainer(owner.id)) throw new CognitionError('Nested containers are not supported inside a boundary.', 409);
        const container = createContainer(text(input.name, 'name'), kind, {
          position_x: Math.max(owner.position_x, ...getAllContainers()
            .filter((container) => container.tab_id === owner.tab_id)
            .map((container) => container.position_x + container.width)) + 340,
          position_y: owner.position_y,
          ...geometry(input, true),
          ...(kind === 'custom' ? { custom_definition: typeof input.definition === 'string' ? input.definition : '' } : {}),
        }, owner.tab_id ?? undefined);
        rememberCognitionResource(owner.id, container.id, 'container');
        change.containersChanged = true;
        result = { id: container.id, name: container.name, kind: container.kind };
        break;
      }
      case 'update_node': {
        const node = manageable(owner, text(input.nodeId, 'nodeId'));
        const position = geometry(input);
        checkBoundaryPosition(node, position);
        const name = input.name !== undefined ? text(input.name, 'name') : undefined;
        if (input.machineId !== undefined && (input.machineId ?? null) !== (node.machine_id ?? null)) {
          if (node.id === owner.id) {
            throw new CognitionError('You cannot move your own running session to another machine. Fork yourself and place the fork instead.', 409);
          }
          if (workerBusy(node)) throw new CognitionError('This worker is running. Wait for it to finish before moving it to another machine.', 409);
          placeNode(node.id, input.machineId);
        }
        updateSession(node.id, { ...position, ...(name !== undefined ? { name } : {}) });
        change.sessionIds.push(node.id);
        if (input.name !== undefined) change.renamedSessionIds.push(node.id);
        result = nodeView(getSession(node.id)!, true);
        break;
      }
      case 'update_container': {
        const id = text(input.containerId, 'containerId');
        const container = getContainer(id);
        if (!container || !canManageContainer(owner, container)) {
          throw new CognitionError('Only your own non-boundary containers without other people\'s sessions can be changed.', 403);
        }
        result = updateContainer(id, { ...geometry(input, true),
          ...(input.name !== undefined ? { name: text(input.name, 'name') } : {}),
          ...(input.definition !== undefined ? { custom_definition: typeof input.definition === 'string' ? input.definition : '' } : {}) });
        change.sessionIds.push(...container.session_ids);
        change.containersChanged = true;
        break;
      }
      case 'set_container': {
        const node = manageable(owner, text(input.nodeId, 'nodeId'));
        const id = input.containerId === null ? null : text(input.containerId, 'containerId');
        const container = id ? getContainer(id) : null;
        if (getIsolatingContainer(node.id) || getIsolatingContainer(owner.id) ||
          (id && (!container || !canManageContainer(owner, container)))) {
          throw new CognitionError('Use only your own containers; boundary membership and other sessions must remain unchanged.', 403);
        }
        const previous = node.container_id ? getContainer(node.container_id) : null;
        if (!setSessionContainer(node.id, id)) throw new CognitionError('Container membership could not be changed.', 409);
        if (container) {
          const y = container.position_y + 60 + container.session_ids.filter((id) => id !== node.id).length * 160;
          updateContainer(container.id, {
            width: Math.max(container.width, 320),
            height: Math.max(container.height, y - container.position_y + 170),
          });
          updateSession(node.id, {
            position_x: container.position_x + 30,
            position_y: y,
          });
        }
        change.sessionIds.push(node.id, ...(previous?.session_ids ?? []), ...(container?.session_ids ?? []));
        change.containersChanged = true;
        result = nodeView(getSession(node.id)!, true);
        break;
      }
      case 'create_relationship': {
        const source = manageable(owner, text(input.sourceId, 'sourceId'));
        const target = manageable(owner, text(input.targetId, 'targetId'));
        if (source.id === target.id) throw new CognitionError('A relationship needs two different nodes.');
        if (!canSessionsRelate(source.id, target.id) || deniedPair(source.id, target.id)) {
          throw new CognitionError('An existing boundary blocks this relationship.', 403);
        }
        const kind = input.type;
        if (kind !== 'full_history' && kind !== 'summary' && kind !== 'worktree' && kind !== 'custom') {
          throw new CognitionError('Choose full_history, summary, worktree, or custom. Boundary changes require the user interface.');
        }
        const { link, created } = createContextLink(source.id, target.id, kind,
          kind === 'custom' ? { name: input.name, definition: input.definition } : undefined);
        if (created) {
          rememberCognitionResource(owner.id, link.id, 'link');
          change.links.push(link);
        }
        change.sessionIds.push(source.id, target.id);
        result = linkView(link);
        break;
      }
      case 'remove_relationship': {
        const id = text(input.linkId, 'linkId');
        const link = getAllContextLinks().find((candidate) => candidate.id === id);
        if (!link || !owns(owner.id, id, 'link') || link.link_type === 'boundary' || link.is_fork_origin === 1) {
          throw new CognitionError('Only ordinary relationships you created can be removed.', 403);
        }
        manageable(owner, link.source_session_id);
        manageable(owner, link.target_session_id);
        deleteContextLink(id);
        resources().prepare('DELETE FROM cognition_resources WHERE resource_id = ? AND kind = ?').run(id, 'link');
        change.removedLinkIds.push(id);
        change.sessionIds.push(link.source_session_id, link.target_session_id);
        result = { removed: id };
        break;
      }
      default:
        throw new CognitionError('Unknown cognition action. Read GET /api/agent/cognition for available actions.');
    }
  })();
  return { result, change };
}

function graphEventBefore(input: Record<string, unknown>): CognitionActionBefore {
  const nodeId = typeof input.nodeId === 'string' ? input.nodeId : null;
  const node = nodeId ? getSession(nodeId) : null;
  const container = typeof input.containerId === 'string' ? getContainer(input.containerId) : null;
  const linkId = typeof input.linkId === 'string' ? input.linkId : null;
  const link = linkId ? getAllContextLinks().find((candidate) => candidate.id === linkId) : null;
  return {
    node: node ? { id: node.id, name: node.name, machine_id: node.machine_id ?? null } : null,
    containerName: container?.name ?? null,
    link: link ? { source: getSession(link.source_session_id)?.name ?? 'session',
      target: getSession(link.target_session_id)?.name ?? 'session', type: link.link_type } : null,
  };
}

/** Record an agent's graph change; failures never block the action itself. */
function recordAgentGraphChange(
  owner: SessionWithAgents, input: Record<string, unknown>, result: unknown, before: CognitionActionBefore,
  change: CognitionChange, started: boolean,
): GraphEvent | null {
  try {
    const container = typeof input.containerId === 'string' ? getContainer(input.containerId) : null;
    const machine = typeof input.machineId === 'string'
      ? listMachines().find((candidate) => candidate.id === input.machineId) : null;
    const described = describeCognitionAction(input, result, before, {
      started,
      linkCreated: change.links.length > 0,
      containerName: container?.name ?? null,
      sourceName: typeof input.sourceId === 'string' ? getSession(input.sourceId)?.name : undefined,
      targetName: typeof input.targetId === 'string' ? getSession(input.targetId)?.name : undefined,
      machineName: machine?.name ?? null,
    });
    if (!described) return null;
    return recordGraphEvent({ tab_id: owner.tab_id ?? null, actor_session_id: owner.id, actor_name: owner.name, ...described });
  } catch (error) {
    console.warn('[cognition] Could not record graph event:', error);
    return null;
  }
}

export function cognitionRouter(
  onChange: (change: CognitionChange) => void,
  onGraphEvent: (event: GraphEvent) => void = () => {},
) {
  const router = Router();
  router.use((req, res, next) => {
    const token = req.get('X-CLI-Manager-Token')?.trim();
    const session = token ? getSessionByToken(token) : null;
    if (!session || session.kind === 'document') {
      return res.status(401).json({ error: 'A valid AI Space session token is required.' });
    }
    res.locals.cognitionSessionId = session.id;
    next();
  });
  router.get('/', (_req, res, next) => {
    try { res.json(getCognitionGraph(res.locals.cognitionSessionId)); } catch (error) { next(error); }
  });
  router.post('/actions', (req, res, next) => {
    try {
      const ownerId: string = res.locals.cognitionSessionId;
      const input: unknown = req.body;
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CognitionError('An action object is required.');
      const action = input as Record<string, unknown>;
      const owner = getSession(ownerId)!;
      if (action.action === 'start_session') {
        const nodeId = text(action.nodeId, 'nodeId');
        const known = new Set(listCognitionRuns(ownerId).map((run) => run.id));
        const run = startCognitionRun(ownerId, nodeId, action.prompt, action.requestId);
        if (known.has(run.id)) return res.status(202).json({ run });
        const node = getSession(nodeId);
        try {
          const event = recordGraphEvent({
            tab_id: owner.tab_id ?? null, actor_session_id: owner.id, actor_name: owner.name,
            action: 'start_session', target_id: nodeId, target_name: node?.name ?? null,
            summary: nodeId === owner.id ? 'started itself' : `started "${node?.name ?? 'worker'}"`,
          });
          onGraphEvent(event);
        } catch (error) {
          console.warn('[cognition] Could not record graph event:', error);
        }
        return res.status(202).json({ run });
      }
      const creating = action.action === 'create_session' || action.action === 'fork_self';
      const prompt = creating && action.prompt !== undefined ? promptText(action.prompt) : null;
      if (creating && action.requestId !== undefined) {
        throw new CognitionError('Use requestId with start_session after creating the worker.');
      }
      if (prompt) {
        preflightWorker({ ...owner, kind: 'session', copilot_app_managed: 0 }, prompt);
      }
      const readiness = creating && !prompt ? workerReadiness(owner) : null;
      if (creating && action.allowBlocked !== undefined && typeof action.allowBlocked !== 'boolean') {
        throw new CognitionError('allowBlocked must be true or false.');
      }
      // Fail before the node exists: a worker that can never run only leaves clutter on the map.
      // allowBlocked is for a user who chose to raise each worker's own permission level.
      if (readiness && !readiness.can_run && action.allowBlocked !== true) {
        throw new CognitionError(`Workers you create can't run unattended: ${readiness.reason} ${readiness.fix}`, 409);
      }
      const before = graphEventBefore(action);
      const { result, change } = applyCognitionAction(ownerId, input);
      onChange(change);
      const run = prompt ? startCognitionRun(ownerId, change.createdSessionIds[0], prompt) : null;
      const event = recordAgentGraphChange(owner, action, result, before, change, !!run);
      if (event) onGraphEvent(event);
      if (run) return res.status(202).json({ ...(result && typeof result === 'object' ? result : {}), run });
      if (readiness && !readiness.can_run && result && typeof result === 'object') {
        return res.json({
          ...result,
          can_run: false,
          warning: `This worker cannot run until the user raises its own permission level: ${readiness.reason}`,
        });
      }
      res.json(result);
    } catch (error) {
      if (error instanceof CognitionError || error instanceof CustomDefinitionError) {
        res.status(error.status).json({ error: error.message });
      } else next(error);
    }
  });
  router.get('/runs', (_req, res, next) => {
    try { res.json({ runs: listCognitionRuns(res.locals.cognitionSessionId), limit: 25 }); }
    catch (error) { next(error); }
  });
  router.get('/runs/:runId', (req, res, next) => {
    try { res.json(getCognitionRun(res.locals.cognitionSessionId, req.params.runId)); }
    catch (error) {
      if (error instanceof CognitionError) res.status(error.status).json({ error: error.message });
      else next(error);
    }
  });
  return router;
}
