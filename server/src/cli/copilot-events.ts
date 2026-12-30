import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawnSync } from 'child_process';
import { isClaudeConversationOpen } from './claude-history';
import { getCopilotSession, getCopilotSessionsByCwd } from './copilot-store';

/**
 * Reading live agent activity out of Copilot CLI's per-session event log.
 *
 * Copilot writes an append-only `events.jsonl` per session under
 * ~/.copilot/session-state/<id>/. Sub-agents show up there as `task` tool
 * calls: a `tool.execution_start` carries the sub-agent's name, agent_type and
 * mode, and the matching `tool.execution_complete` carries its outcome. A start
 * with no matching complete is a sub-agent that is still running.
 *
 * Ancestry is additive: explicit parent tool/agent/session references and
 * subagent lifecycle metadata can link nodes across recorded session scopes.
 * Missing metadata stays unknown. Journal parentId and time/cwd correlation
 * never prove spawning edges. Only explicit child-session references or
 * observed process ancestry authorize following another session's event log.
 *
 * Liveness of the parent session comes from the `inuse.<pid>.lock` file that
 * Copilot drops next to the log — the lock can outlive a crashed process, so
 * the pid is probed rather than trusted.
 */

const SESSION_STATE_DIR =
  process.env.CLI_MANAGER_SESSION_STATE_DIR ||
  path.join(process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot'), 'session-state');

export type SubagentStatus = 'running' | 'completed' | 'failed';

export interface SubagentLineage {
  status: 'root' | 'linked' | 'unknown' | 'orphan' | 'ambiguous' | 'cycle';
  parentId: string | null;
  source: 'event' | 'session' | 'process' | 'unavailable' | 'correlation';
  /** Observed session owner, not necessarily the immediate spawning agent. */
  contextId?: string;
  parentToolCallId?: string;
  parentAgentId?: string;
  parentSessionId?: string;
  detail?: string;
}

export interface Subagent {
  toolCallId: string;
  name: string;
  agentType: string;
  mode: 'sync' | 'background';
  status: SubagentStatus;
  startedAt: string | null;
  finishedAt: string | null;
  resultPreview: string | null;
  /** Session-scoped graph identity; toolCallId remains compatible with flat consumers. */
  id?: string;
  sourceSessionId?: string;
  childSessionId?: string;
  agentId?: string;
  lineage?: SubagentLineage;
}

interface ParentReference {
  toolCallId?: string;
  agentId?: string;
  sessionId?: string;
  root?: boolean;
  conflict?: boolean;
}

interface RecordedCall {
  agent: Subagent;
  task: boolean;
  started?: boolean;
  parent?: ParentReference;
  terminal?: boolean;
  lifecycleTerminal?: boolean;
}

interface CacheEntry {
  mtimeMs: number;
  size: number;
  calls: RecordedCall[];
  turnRunning: boolean;
  asyncLaunchTimes: number[];
}

const cache = new Map<string, CacheEntry>();
const PROCESS_SNAPSHOT_TTL_MS = 1000;
const ASYNC_LAUNCH_WINDOW_MS = 30_000;

interface ProcessSnapshot {
  capturedAt: number;
  parentByPid: Map<number, number>;
  sessionByPid: Map<number, string>;
}

let processSnapshot: ProcessSnapshot | null = null;
const observedProcessParents = new Map<string, Map<string, string | null>>();

function validSessionId(id: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id);
}

export function taskId(sessionId: string, callId: string): string {
  return `task:${encodeURIComponent(sessionId)}:${encodeURIComponent(callId)}`;
}

function processId(sessionId: string): string {
  return `copilot-session:${encodeURIComponent(sessionId)}`;
}

function eventsPath(copilotSessionId: string): string {
  return path.join(SESSION_STATE_DIR, copilotSessionId, 'events.jsonl');
}

/**
 * Cheap change detector for reconnect recovery. It contains no event content:
 * only the append-only log metadata and currently live lock pids.
 */
export function getCopilotEventLogSignature(copilotSessionId: string): string {
  if (!validSessionId(copilotSessionId)) return 'invalid';
  let file = 'missing';
  try {
    const stat = fs.statSync(eventsPath(copilotSessionId));
    file = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  } catch {
    // A session may be live before its first event is written.
  }
  return `${file}:${livePids(copilotSessionId).sort((a, b) => a - b).join(',')}`;
}

function livePids(copilotSessionId: string): number[] {
  if (!validSessionId(copilotSessionId)) return [];
  const dir = path.join(SESSION_STATE_DIR, copilotSessionId);
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }

  return entries.flatMap((entry) => {
    const match = /^inuse\.(\d+)\.lock$/.exec(entry);
    if (!match) return [];
    const pid = Number(match[1]);
    try {
      process.kill(pid, 0);
      return [pid];
    } catch {
      return [];
    }
  });
}

/** PID of a live Copilot process that owns this session, when present. */
export function getLiveSessionProcessId(copilotSessionId: string): number | null {
  return livePids(copilotSessionId)[0] ?? null;
}

/** Whether a CLI is currently running this conversation, in AI Space or in another window. */
export function isSessionLive(conversationId: string): boolean {
  return getLiveSessionProcessId(conversationId) !== null || isClaudeConversationOpen(conversationId) === true;
}

export function truncate(value: unknown, max = 240): string | null {
  if (value === null || value === undefined) return null;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (!text) return null;
  return text.length > max ? text.slice(0, max) + '…' : text;
}

function record(value: unknown): Record<string, any> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};
}

function text(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === 'string' && value.length > 0);
}

function parentReference(event: Record<string, any>, data: Record<string, any>): ParentReference | undefined {
  const toolCallId = text(data.parentToolCallId, data.parent_tool_call_id, event.parentToolCallId, event.parent_tool_call_id);
  const agentId = text(data.parentAgentId, data.parent_agent_id, event.parentAgentId, event.parent_agent_id);
  const sessionId = text(data.parentSessionId, data.parent_session_id, event.parentSessionId, event.parent_session_id);
  if (toolCallId || agentId || sessionId) return { toolCallId, agentId, sessionId };
  const keys = ['parentToolCallId', 'parent_tool_call_id', 'parentAgentId', 'parent_agent_id', 'parentSessionId', 'parent_session_id'];
  if (keys.some((key) => data[key] === null || event[key] === null)) return { root: true };
  // event.parentId is the previous event in the journal, NOT an agent parent.
  return undefined;
}

function mergeParent(left?: ParentReference, right?: ParentReference): ParentReference | undefined {
  if (!left) return right;
  if (!right) return left;
  const conflict = left.conflict || right.conflict ||
    (['toolCallId', 'agentId', 'sessionId', 'root'] as const).some(
      (key) => left[key] !== undefined && right[key] !== undefined && left[key] !== right[key]
    );
  return { ...left, ...Object.fromEntries(Object.entries(right).filter(([, value]) => value !== undefined)), conflict };
}

function readSessionEvents(copilotSessionId: string): CacheEntry | null {
  if (!validSessionId(copilotSessionId)) return null;
  const file = eventsPath(copilotSessionId);

  let stat: fs.Stats;
  try {
    const root = fs.realpathSync(SESSION_STATE_DIR);
    const actual = fs.realpathSync(file);
    if (!actual.startsWith(root + path.sep)) return null;
    stat = fs.statSync(file);
  } catch {
    cache.delete(file);
    return null;
  }

  const cached = cache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached;
  }

  const byCallId = new Map<string, RecordedCall>();
  let turnRunning = false;
  const asyncLaunchTimes: number[] = [];

  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }

  for (const line of raw.split('\n')) {
    if (
      !line ||
      (line.indexOf('"tool.execution_') === -1 &&
        line.indexOf('"assistant.turn_') === -1 &&
        line.indexOf('"subagent.') === -1)
    ) continue;

    let event: Record<string, any>;
    try {
      event = record(JSON.parse(line));
    } catch {
      continue;
    }

    if (typeof event.type !== 'string') continue;
    const data = record(event.data);
    if (event.type === 'tool.execution_start' && data.toolName === 'bash' && data.arguments?.mode === 'async') {
      const timestamp = Date.parse(event.timestamp);
      if (Number.isFinite(timestamp)) asyncLaunchTimes.push(timestamp);
    }
    const scope = text(event.sessionId, event.session_id, data.sourceSessionId, data.source_session_id,
      !event.type.startsWith('subagent.') ? data.sessionId : undefined,
      !event.type.startsWith('subagent.') ? data.session_id : undefined) ?? copilotSessionId;
    const parent = parentReference(event, data);
    if (event.type === 'assistant.turn_start' || event.type === 'assistant.turn_end') {
      if (scope === copilotSessionId && !parent?.toolCallId && !parent?.agentId && !parent?.sessionId) {
        turnRunning = event.type === 'assistant.turn_start';
      }
      continue;
    }
    const callId = text(data.toolCallId, data.tool_call_id);
    if (!callId) continue;
    const id = taskId(scope, callId);
    let call = byCallId.get(id);
    if (!call) {
      call = {
        task: false,
        agent: {
          id, sourceSessionId: scope, toolCallId: callId, name: 'subagent', agentType: 'unknown',
          mode: 'sync', status: 'running', startedAt: null, finishedAt: null, resultPreview: null,
        },
      };
      byCallId.set(id, call);
    }
    call.parent = mergeParent(call.parent, parent);
    const agent = call.agent;
    const lifecycle = ['subagent.started', 'subagent.completed', 'subagent.failed'].includes(event.type);
    const result = record(data.result);
    const resultContent = record(result.content);
    agent.agentId = text(data.childAgentId, data.subagentId, data.agentId, data.agent_id,
      result.agentId, result.agent_id, resultContent.agentId, resultContent.agent_id, agent.agentId);
    agent.childSessionId = text(data.childSessionId, data.child_session_id, data.subagentSessionId,
      data.subagent_session_id, lifecycle ? data.sessionId : undefined, lifecycle ? data.session_id : undefined,
      result.childSessionId, result.sessionId, result.session_id, resultContent.sessionId,
      resultContent.session_id, agent.childSessionId);
    if (event.type === 'tool.execution_start' && data.toolName === 'task') {
      const args = record(data.arguments);
      call.task = true;
      call.started = true;
      agent.name = text(args.name, args.description, agent.name)!;
      agent.agentType = text(args.agent_type, args.agentType, agent.agentType)!;
      agent.mode = args.mode === 'background' ? 'background' : 'sync';
      agent.startedAt = text(event.timestamp) ?? agent.startedAt;
    }
    if (event.type === 'tool.execution_complete') {
      // An explicit running result is a launch acknowledgement, not completion.
      if (!call.lifecycleTerminal && (data.success === false || result.status !== 'running')) {
        call.terminal = true;
        agent.status = data.success === false ? 'failed' : 'completed';
        agent.finishedAt = text(event.timestamp) ?? null;
      }
      if (!call.lifecycleTerminal) agent.resultPreview = truncate(result.content ?? data.result);
    }
    if (lifecycle) {
      call.task = true;
      agent.name = text(data.agentDisplayName, data.agentName, agent.name)!;
      agent.agentType = text(data.agentType, data.agent_type, data.agentName, agent.agentType)!;
      if (event.type === 'subagent.started') {
        agent.startedAt ??= text(event.timestamp) ?? null;
      } else {
        call.lifecycleTerminal = true;
        call.terminal = true;
        agent.status = event.type === 'subagent.failed' ? 'failed' : 'completed';
        agent.finishedAt = text(event.timestamp) ?? null;
        agent.resultPreview = truncate(data.error ?? result.content ?? data.result) ?? agent.resultPreview;
      }
    }
  }

  const entry = { mtimeMs: stat.mtimeMs, size: stat.size, calls: [...byCallId.values()], turnRunning, asyncLaunchTimes };
  cache.set(file, entry);
  return entry;
}

/** Read only this stream and explicitly referenced child streams; no session-wide log scan. */
export function readSubagents(copilotSessionId: string): Subagent[] {
  return collectSubagents(copilotSessionId, []).subagents;
}

interface Resolution {
  id?: string | null;
  issue?: 'unknown' | 'orphan' | 'ambiguous' | 'cycle';
  detail?: string;
}

function uniqueParent(ids: Set<string | null> | undefined, detail: string): Resolution {
  if (!ids?.size) return { issue: 'orphan', detail };
  if (ids.size !== 1) return { issue: 'ambiguous', detail: 'More than one recorded agent matches this parent.' };
  return { id: [...ids][0] };
}

function collectSubagents(rootSessionId: string, processAgents: Subagent[]): {
  subagents: Subagent[];
  lineageWarnings: string[];
} {
  const calls = new Map<string, RecordedCall>();
  const warnings = new Set<string>();
  const pending = [rootSessionId, ...processAgents
    .filter((agent) => agent.lineage?.source === 'process' && agent.childSessionId)
    .map((agent) => agent.childSessionId!)];
  const visited = new Set<string>();
  for (let index = 0; index < pending.length; index++) {
    const sessionId = pending[index];
    if (visited.has(sessionId)) continue;
    visited.add(sessionId);
    const entry = readSessionEvents(sessionId);
    if (!entry) {
      warnings.add(`Activity log unavailable for ${sessionId}; descendants may be unobservable.`);
      continue;
    }
    for (const original of entry.calls) {
      const call = { ...original, agent: { ...original.agent } };
      const prior = calls.get(call.agent.id!);
      if (prior) {
        call.parent = mergeParent(prior.parent, call.parent);
        call.task ||= prior.task;
        if (call.agent.name === 'subagent') call.agent.name = prior.agent.name;
        if (call.agent.agentType === 'unknown') call.agent.agentType = prior.agent.agentType;
        if (!call.started && prior.started) call.agent.mode = prior.agent.mode;
        call.started ||= prior.started;
        call.agent.startedAt ??= prior.agent.startedAt;
        call.agent.agentId ??= prior.agent.agentId;
        call.agent.childSessionId ??= prior.agent.childSessionId;
        if (prior.lifecycleTerminal || (prior.terminal && !call.terminal)) {
          call.agent.status = prior.agent.status;
          call.agent.finishedAt = prior.agent.finishedAt;
          call.agent.resultPreview = prior.agent.resultPreview;
        }
        call.terminal ||= prior.terminal;
        call.lifecycleTerminal ||= prior.lifecycleTerminal;
      }
      calls.set(call.agent.id!, call);
      if (call.task && call.agent.childSessionId) {
        if (call.agent.childSessionId === rootSessionId) {
          warnings.add('A child-session reference points back to the selected session; it was not followed.');
        } else {
          pending.push(call.agent.childSessionId);
        }
      }
    }
  }

  const tasks = [...calls.values()].filter((call) => call.task);
  const aliases = new Map<string, string>();
  const processes = processAgents.filter((processAgent) => {
    const matches = tasks.filter((call) => call.agent.childSessionId === processAgent.childSessionId);
    if (processAgent.childSessionId && matches.length === 1) {
      aliases.set(processAgent.id!, matches[0].agent.id!);
      return false;
    }
    return true;
  }).map((agent) => ({ ...agent, lineage: agent.lineage && { ...agent.lineage } }));
  const canonical = (id: string) => aliases.get(id) ?? id;
  const agents = [...tasks.map((call) => call.agent), ...processes];
  const byId = new Map(agents.map((agent) => [agent.id!, agent]));
  const owners = new Map<string, Set<string | null>>([[rootSessionId, new Set([null])]]);
  const agentIds = new Map<string, Set<string | null>>();
  const scopedAgentIds = new Map<string, Set<string | null>>();
  const callIds = new Map<string, RecordedCall[]>();
  const add = (map: Map<string, Set<string | null>>, key: string, id: string) => {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key)!.add(id);
  };
  for (const call of calls.values()) {
    const matches = callIds.get(call.agent.toolCallId) ?? [];
    matches.push(call);
    callIds.set(call.agent.toolCallId, matches);
  }
  for (const agent of agents) {
    if (agent.childSessionId && agent.childSessionId !== rootSessionId) {
      add(owners, agent.childSessionId, agent.id!);
    }
    if (agent.agentId) {
      add(agentIds, agent.agentId, agent.id!);
      add(scopedAgentIds, taskId(agent.sourceSessionId!, agent.agentId), agent.id!);
    }
  }
  const sessionOwner = (id: string) => uniqueParent(owners.get(id), `Parent session ${id} has no recorded spawning agent.`);
  const matchingOwners = (scope: string, id: string, key: 'toolCallId' | 'agentId') =>
    new Set([...(owners.get(scope) ?? [])].filter(
      (owner): owner is string => owner !== null && byId.get(owner)?.[key] === id
    ));
  const agentParent = (id: string, scope: string): Resolution => {
    const local = scopedAgentIds.get(taskId(scope, id));
    const owner = matchingOwners(scope, id, 'agentId');
    if (local?.size || owner.size) return uniqueParent(local ?? owner, '');
    return {
      issue: (agentIds.get(id)?.size ?? 0) > 1 ? 'ambiguous' : 'orphan',
      detail: `Parent agent ${id} is not recorded in this scope; foreign sessions require explicit scope or ownership.`,
    };
  };
  const toolParent = (id: string, scope: string): Resolution => {
    const seen = new Set<string>();
    while (true) {
      const call = calls.get(taskId(scope, id));
      if (!call) {
        const owner = matchingOwners(scope, id, 'toolCallId');
        if (owner.size) return uniqueParent(owner, '');
        return {
          issue: (callIds.get(id)?.length ?? 0) > 1 ? 'ambiguous' : 'orphan',
          detail: `Parent tool call ${id} is not recorded in this scope; foreign sessions require explicit scope or ownership.`,
        };
      }
      if (seen.has(call.agent.id!)) return { issue: 'cycle', detail: 'Recorded parent tools form a cycle.' };
      seen.add(call.agent.id!);
      if (call.task) return { id: call.agent.id! };
      const parent = call.parent;
      if (!parent) return { issue: 'unknown', detail: 'The parent tool is recorded, but its owning agent is not.' };
      if (parent.conflict || (parent.root && (parent.toolCallId || parent.agentId))) {
        return { issue: 'ambiguous', detail: 'The parent tool has conflicting ancestry metadata.' };
      }
      scope = parent.sessionId ?? call.agent.sourceSessionId!;
      if (parent.toolCallId) {
        id = parent.toolCallId;
      } else if (parent.agentId) {
        return agentParent(parent.agentId, scope);
      } else {
        return sessionOwner(scope);
      }
    }
  };

  for (const call of tasks) {
    const agent = call.agent;
    const parent = call.parent;
    const owner = sessionOwner(agent.sourceSessionId!);
    const lineage: SubagentLineage = {
      status: 'unknown', parentId: null, source: parent ? 'event' : 'unavailable',
      ...(typeof owner.id === 'string' && owner.id !== agent.id ? { contextId: owner.id } : {}),
      ...(parent?.toolCallId ? { parentToolCallId: parent.toolCallId } : {}),
      ...(parent?.agentId ? { parentAgentId: parent.agentId } : {}),
      ...(parent?.sessionId ? { parentSessionId: parent.sessionId } : {}),
    };
    agent.lineage = lineage;
    if (!parent) {
      lineage.detail = 'The immediate parent was not recorded; journal order does not establish ancestry.';
      continue;
    }
    if (parent.conflict) {
      lineage.status = 'ambiguous';
      lineage.detail = 'Conflicting parent metadata was recorded for this agent.';
      continue;
    }
    const scope = parent.sessionId ?? agent.sourceSessionId!;
    const resolutions: Resolution[] = [];
    if (parent.root) resolutions.push(sessionOwner(agent.sourceSessionId!));
    if (parent.toolCallId) resolutions.push(toolParent(parent.toolCallId, scope));
    if (parent.agentId) resolutions.push(agentParent(parent.agentId, scope));
    if (!parent.toolCallId && !parent.agentId) {
      if (!parent.root || parent.sessionId) resolutions.push(sessionOwner(scope));
      lineage.source = 'session';
    }
    const issue = resolutions.find((result) => result.issue);
    const ids = new Set(resolutions.filter((result) => !result.issue).map((result) => result.id!));
    if (ids.size > 1) {
      lineage.status = 'ambiguous';
      lineage.detail = 'Recorded tool and agent parents disagree.';
    } else if (issue) {
      lineage.status = issue.issue!;
      lineage.detail = issue.detail;
    } else {
      lineage.parentId = [...ids][0];
      lineage.status = lineage.parentId === null ? 'root' : 'linked';
    }
  }
  for (const agent of processes) {
    if (agent.lineage?.parentId) agent.lineage.parentId = canonical(agent.lineage.parentId);
  }

  // Iterative cycle detection: corrupt input must not recurse forever or hide a branch.
  const done = new Set<string>();
  for (const agent of agents) {
    const chain: string[] = [];
    const positions = new Map<string, number>();
    let current: Subagent | undefined = agent;
    while (current && !done.has(current.id!)) {
      const at = positions.get(current.id!);
      if (at !== undefined) {
        for (const id of chain.slice(at)) {
          const lineage = byId.get(id)!.lineage!;
          lineage.status = 'cycle';
          lineage.parentId = null;
          lineage.detail = 'Recorded ancestry contains a cycle; no spawning edge is asserted.';
        }
        warnings.add('Cyclic ancestry was found and is displayed as unresolved rather than as a spawning relationship.');
        break;
      }
      positions.set(current.id!, chain.length);
      chain.push(current.id!);
      const lineage = current.lineage;
      if (lineage?.status !== 'linked' || !lineage.parentId) break;
      const next = byId.get(lineage.parentId);
      if (!next) {
        lineage.status = 'orphan';
        lineage.detail = 'The recorded parent is not in the available activity.';
        lineage.parentId = null;
      }
      current = next;
    }
    for (const id of chain) done.add(id);
  }
  return { subagents: agents, lineageWarnings: [...warnings] };
}

/** Whether the latest Copilot assistant turn has started but not ended. */
export function isSessionTurnRunning(copilotSessionId: string): boolean {
  return readSessionEvents(copilotSessionId)?.turnRunning ?? false;
}

export function parseProcessTable(raw: string): Map<number, number> {
  const parentByPid = new Map<number, number>();
  for (const line of raw.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (!match) continue;
    parentByPid.set(Number(match[1]), Number(match[2]));
  }
  return parentByPid;
}

export function findDescendantSessions(
  parentPids: number[],
  parentByPid: Map<number, number>,
  sessionByPid: Map<number, string>
): Map<string, number> {
  const roots = new Set(parentPids);
  const descendants = new Map<string, number>();

  for (const [pid, sessionId] of sessionByPid) {
    let current = pid;
    const visited = new Set<number>();
    while (parentByPid.has(current) && !visited.has(current)) {
      visited.add(current);
      current = parentByPid.get(current)!;
      if (roots.has(current)) {
        descendants.set(sessionId, pid);
        break;
      }
    }
  }

  return descendants;
}

/** Nearest Copilot-session ancestor, skipping intermediary shell processes. */
export function findProcessSessionParents(
  rootSessionId: string,
  parentPids: number[],
  parentByPid: Map<number, number>,
  sessionByPid: Map<number, string>
): Map<string, string | null> {
  const roots = new Set(parentPids);
  const parents = new Map<string, string | null>();
  for (const [pid, sessionId] of sessionByPid) {
    if (sessionId === rootSessionId || roots.has(pid)) continue;
    let current = pid;
    let nearest: string | undefined;
    const seen = new Set<number>();
    while (parentByPid.has(current) && !seen.has(current)) {
      seen.add(current);
      current = parentByPid.get(current)!;
      if (roots.has(current)) {
        const parent = nearest ?? rootSessionId;
        parents.set(sessionId, parents.has(sessionId) && parents.get(sessionId) !== parent ? null : parent);
        break;
      }
      const candidate = sessionByPid.get(current);
      if (!nearest && candidate && candidate !== sessionId) nearest = candidate;
    }
  }
  return parents;
}

export function isNearAsyncLaunch(createdAt: string, launchTimes: number[]): boolean {
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return false;
  return launchTimes.some(
    (launched) => created >= launched && created - launched <= ASYNC_LAUNCH_WINDOW_MS
  );
}

function readAsyncShellLaunchTimes(copilotSessionId: string): number[] {
  return readSessionEvents(copilotSessionId)?.asyncLaunchTimes ?? [];
}

function getProcessSnapshot(): ProcessSnapshot | null {
  const now = Date.now();
  if (processSnapshot && now - processSnapshot.capturedAt < PROCESS_SNAPSHOT_TTL_MS) {
    return processSnapshot;
  }

  const result = spawnSync('/bin/ps', ['-axo', 'pid=,ppid='], {
    encoding: 'utf8',
    timeout: 1000,
    maxBuffer: 1024 * 1024,
  });
  if (result.status !== 0 || !result.stdout) return null;

  const parentByPid = parseProcessTable(result.stdout);
  const sessionByPid = new Map<number, string>();
  let sessionIds: string[];
  try {
    sessionIds = fs.readdirSync(SESSION_STATE_DIR);
  } catch {
    return null;
  }

  for (const sessionId of sessionIds) {
    for (const pid of livePids(sessionId)) {
      sessionByPid.set(pid, sessionId);
    }
  }

  processSnapshot = { capturedAt: now, parentByPid, sessionByPid };
  return processSnapshot;
}

/**
 * Find nested `copilot -p` sessions launched through shell tools.
 *
 * These sessions do not emit a parent `task` tool event. Their lock PID and
 * operating-system ancestry are the durable, prompt-free link back to the
 * Copilot process that spawned them.
 */
export function readProcessSubagents(copilotSessionId: string): Subagent[] {
  const parentPids = livePids(copilotSessionId);
  const snapshot = getProcessSnapshot();
  const descendants = snapshot && parentPids.length > 0
    ? findProcessSessionParents(copilotSessionId, parentPids, snapshot.parentByPid, snapshot.sessionByPid)
    : new Map<string, string | null>();
  const observed = observedProcessParents.get(copilotSessionId) ?? new Map<string, string | null>();
  for (const [id, parent] of descendants) observed.set(id, parent);
  if (observed.size) observedProcessParents.set(copilotSessionId, observed);

  const parent = getCopilotSession(copilotSessionId);
  const launchTimes = readAsyncShellLaunchTimes(copilotSessionId);
  const historical = parent?.cwd && launchTimes.length > 0
    ? getCopilotSessionsByCwd(parent.cwd).filter(
        (session) =>
          session.id !== copilotSessionId &&
          session.summary &&
          isNearAsyncLaunch(session.created_at, launchTimes)
      )
    : [];
  const sessionIds = new Set([...observed.keys(), ...historical.map((session) => session.id)]);

  return [...sessionIds].map((sessionId) => {
    const metadata = historical.find((session) => session.id === sessionId)
      ?? getCopilotSession(sessionId);
    const running = descendants.has(sessionId) || (observed.has(sessionId) && isSessionLive(sessionId));
    const parentSessionId = observed.get(sessionId);
    const lineage: SubagentLineage = !observed.has(sessionId)
      ? {
          status: 'unknown', parentId: null, source: 'correlation',
          detail: 'Matched by working directory and launch time only. No spawning relationship is proven, and this log was not followed.',
        }
      : parentSessionId === null
        ? {
            status: 'ambiguous', parentId: null, source: 'process',
            detail: 'Process ancestry proves a descendant, but its nearest parent session is ambiguous.',
          }
        : {
            status: parentSessionId === copilotSessionId ? 'root' : 'linked',
            parentId: parentSessionId === copilotSessionId ? null : processId(parentSessionId!),
            parentSessionId, source: 'process',
          };
    return {
      toolCallId: `copilot-session:${sessionId}`,
      id: processId(sessionId),
      sourceSessionId: parentSessionId ?? copilotSessionId,
      childSessionId: sessionId,
      lineage,
      name: truncate(metadata?.summary, 100) ?? 'Nested Copilot session',
      agentType: 'copilot',
      mode: 'background',
      status: running ? 'running' : 'completed',
      startedAt: metadata?.created_at ?? null,
      finishedAt: running ? null : metadata?.updated_at ?? null,
      resultPreview: null,
    };
  });
}

export interface SubagentSummary {
  live: boolean;
  running: number;
  completed: number;
  failed: number;
  subagents: Subagent[];
  rootSessionId?: string;
  lineageWarnings?: string[];
}

/** The optional process input also permits deterministic, transcript-free fixture tests. */
export function readSubagentGraph(copilotSessionId: string, processAgents = readProcessSubagents(copilotSessionId)) {
  return collectSubagents(copilotSessionId, processAgents);
}

/** Sub-agent activity for a session, plus whether Copilot is still attached. */
export function getSubagentSummary(copilotSessionId: string): SubagentSummary {
  const { subagents, lineageWarnings } = readSubagentGraph(copilotSessionId);
  const live = isSessionLive(copilotSessionId);

  // A child Copilot process can survive its root process; do not fail its live branch.
  const liveness = new Map<string, boolean>([[copilotSessionId, live]]);
  const ownsLiveProcess = (id: string | undefined) => {
    if (!id) return false;
    if (!liveness.has(id)) liveness.set(id, isSessionLive(id));
    return liveness.get(id)!;
  };
  const byId = new Map(subagents.map((agent) => [agent.id!, agent]));
  const branchLiveness = new Map<string, boolean>();
  const liveBranch = (agent: Subagent) => {
    if (live) return true;
    const visited = new Set<string>();
    let current: Subagent | undefined = agent;
    let alive = false;
    while (current && !visited.has(current.id!)) {
      if (branchLiveness.has(current.id!)) {
        alive = branchLiveness.get(current.id!)!;
        break;
      }
      visited.add(current.id!);
      if (ownsLiveProcess(current.sourceSessionId) || ownsLiveProcess(current.childSessionId)) {
        alive = true;
        break;
      }
      const parent: string | null | undefined =
        current.lineage?.status === 'linked' ? current.lineage.parentId : current.lineage?.contextId;
      current = parent ? byId.get(parent) : undefined;
    }
    for (const id of visited) branchLiveness.set(id, alive);
    return alive;
  };
  const reconciled = subagents.map((agent) =>
    agent.status === 'running' && !liveBranch(agent)
      ? { ...agent, status: 'failed' as SubagentStatus }
      : agent
  );

  return {
    live,
    running: reconciled.filter((s) => s.status === 'running').length,
    completed: reconciled.filter((s) => s.status === 'completed').length,
    failed: reconciled.filter((s) => s.status === 'failed').length,
    subagents: reconciled,
    rootSessionId: copilotSessionId,
    lineageWarnings,
  };
}
