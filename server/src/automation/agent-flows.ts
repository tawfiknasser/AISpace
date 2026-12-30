import { buildClaudeBackgroundArgs } from '../cli/claude-run';
import { cliName } from '../cli/session-cli';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { v4 as uuid } from 'uuid';
import { getDb } from '../db/db';
import { launchCopilot } from '../machines/machines';
import {
  getSession,
  sessionAllowedDirs,
  syncSessionRuntimeStatus,
  type SessionWithAgents,
} from '../nodes/sessions/sessions';
import { getPrimaryAgentSlug, getWorkspaceDir } from '../nodes/sessions/session-workspace';
import { claudeModelArgs, buildCopilotPermissionArgs, buildCopilotPluginArgs } from '../nodes/sessions/terminal-status';
import { resolveSessionPluginLaunch } from '../instructions/plugins';
import { dataRoot } from '../db/data-root';

export type FlowStatus = 'draft' | 'running' | 'paused' | 'completed' | 'failed';
export type FlowNodeRole = 'intake' | 'orchestrator' | 'worker' | 'reviewer' | 'qa' | 'custom';
export type FlowTrigger = 'success' | 'reject' | 'failure';
export type FlowNodeRunStatus =
  | 'pending'
  | 'ready'
  | 'waiting_approval'
  | 'running'
  | 'completed'
  | 'rejected'
  | 'failed';

export interface AgentFlowNode {
  id: string;
  flow_id: string;
  session_id: string;
  name: string;
  role: FlowNodeRole;
  instructions: string;
  approval_required: number;
  max_retries: number;
  created_at: string;
}

export interface AgentFlowEdge {
  id: string;
  flow_id: string;
  source_node_id: string;
  target_node_id: string;
  trigger: FlowTrigger;
  created_at: string;
}

export interface AgentFlowNodeRun {
  run_id: string;
  node_id: string;
  status: FlowNodeRunStatus;
  attempt: number;
  input_path: string | null;
  output_path: string | null;
  error: string | null;
  started_at: string | null;
  completed_at: string | null;
}

export interface AgentFlowRun {
  id: string;
  flow_id: string;
  goal: string;
  status: Exclude<FlowStatus, 'draft'>;
  started_at: string;
  completed_at: string | null;
  node_runs: AgentFlowNodeRun[];
}

export type FlowLogStream = 'system' | 'stdout' | 'stderr';

export interface AgentFlowRunSummary {
  id: string;
  flow_id: string;
  flow_name: string;
  tab_id: string;
  tab_name: string;
  goal: string;
  status: Exclude<FlowStatus, 'draft'>;
  started_at: string;
  completed_at: string | null;
  node_count: number;
  completed_count: number;
  failed_count: number;
  active_count: number;
}

export interface AgentFlowOutput {
  text: string;
  truncated: boolean;
  total_bytes: number;
  displayed_bytes: number;
}

export interface AgentFlowLogEntry {
  id: number;
  run_id: string;
  node_id: string | null;
  attempt: number;
  stream: FlowLogStream;
  message: string;
  created_at: string;
}

export interface AgentFlowNodeRunDetail {
  node_id: string;
  node_name: string;
  role: FlowNodeRole;
  session_id: string;
  session_name: string;
  session_status: 'idle' | 'running' | 'waiting';
  status: FlowNodeRunStatus;
  attempt: number;
  error: string | null;
  started_at: string | null;
  completed_at: string | null;
  output: AgentFlowOutput | null;
}

export interface AgentFlowRunDetail {
  id: string;
  flow_id: string;
  flow_name: string;
  tab_id: string;
  tab_name: string;
  goal: string;
  status: Exclude<FlowStatus, 'draft'>;
  started_at: string;
  completed_at: string | null;
  node_runs: AgentFlowNodeRunDetail[];
  logs: AgentFlowLogEntry[];
  logs_truncated: boolean;
}

export interface AgentFlow {
  id: string;
  tab_id: string;
  name: string;
  goal: string;
  status: FlowStatus;
  created_at: string;
  updated_at: string;
  nodes: AgentFlowNode[];
  edges: AgentFlowEdge[];
  current_run: AgentFlowRun | null;
}

export type PublicAgentFlowNodeRun = Omit<
  AgentFlowNodeRun,
  'input_path' | 'output_path'
>;

export interface PublicAgentFlowRun extends Omit<AgentFlowRun, 'node_runs'> {
  node_runs: PublicAgentFlowNodeRun[];
}

export interface PublicAgentFlow extends Omit<AgentFlow, 'current_run'> {
  current_run: PublicAgentFlowRun | null;
}

interface ExecutionResult {
  outcome: 'completed' | 'rejected' | 'failed';
  inputPath: string;
  outputPath: string | null;
  errorPath: string | null;
  error: string | null;
}

type FlowExecutor = (
  flow: AgentFlow,
  run: AgentFlowRun,
  node: AgentFlowNode,
  nodeRun: AgentFlowNodeRun,
  signal: AbortSignal
) => Promise<ExecutionResult>;

type FlowListener = (flow: AgentFlow) => void;
type FlowRunListener = (flowId: string, runId: string) => void;

const FLOW_ROOT =
  process.env.CLI_MANAGER_FLOW_DIR || path.join(dataRoot(), 'flows');
const MAX_RESULT_TAIL = 128 * 1024;
const EXECUTION_TIMEOUT_MS = 30 * 60 * 1000;
export const FLOW_RUN_LIMITS = {
  recentRuns: 25,
  outputBytes: 64 * 1024,
  totalOutputBytes: 128 * 1024,
  persistedLogEntries: 400,
  persistedLogCharacters: 256 * 1024,
  responseLogEntries: 200,
  responseLogCharacters: 96 * 1024,
  logMessageCharacters: 4 * 1024,
} as const;
const activeAdvances = new Set<string>();
const flowDeletionLocks = new Set<string>();
const activeExecutions = new Map<string, {
  flowId: string;
  runId: string;
  nodeId: string;
  controller: AbortController;
  done: Promise<void>;
}>();
const pendingRunEmits = new Map<string, ReturnType<typeof setTimeout>>();
let listener: FlowListener = () => {};
let runListener: FlowRunListener = () => {};
let executor: FlowExecutor = executeCopilotNode;

function now(): string {
  return new Date().toISOString();
}

function emit(flowId: string): void {
  const flow = getFlow(flowId);
  if (!flow) return;
  listener(flow);
  if (flow.current_run) emitRunNow(flowId, flow.current_run.id);
}

function emitRunNow(flowId: string, runId: string): void {
  const key = `${flowId}:${runId}`;
  const pending = pendingRunEmits.get(key);
  if (pending) clearTimeout(pending);
  pendingRunEmits.delete(key);
  runListener(flowId, runId);
}

function scheduleRunEmit(flowId: string, runId: string): void {
  const key = `${flowId}:${runId}`;
  if (pendingRunEmits.has(key)) return;
  const timer = setTimeout(() => {
    pendingRunEmits.delete(key);
    runListener(flowId, runId);
  }, 200);
  timer.unref?.();
  pendingRunEmits.set(key, timer);
}

export function sanitizeFlowText(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = typeof value === 'string' ? value : String(value);
  text = text
    .replace(/\u001B\][^\u0007]*(?:\u0007|\u001B\\)/g, '')
    .replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001B[@-_]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[^\x09\x0A\x20-\x7E\u00A0-\uFFFF]/g, '');
  text = text.replace(
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/gi,
    '[REDACTED PRIVATE KEY]'
  );
  text = text.replace(
    /\b(authorization\s*:\s*bearer\s+)[^\s]+/gi,
    '$1[REDACTED]'
  );
  text = text.replace(
    /(["']?\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|secret|token)\b["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&}]+)/gi,
    '$1[REDACTED]'
  );
  text = text.replace(
    /([?&](?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|secret|token)=)[^&\s]+/gi,
    '$1[REDACTED]'
  );
  text = text.replace(
    /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|AIza[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
    '[REDACTED TOKEN]'
  );
  return text;
}

function utf8Tail(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  const bytes = Buffer.from(value);
  if (bytes.length <= maxBytes) return value;
  return bytes.subarray(bytes.length - maxBytes).toString('utf8').replace(/^\uFFFD+/, '');
}

function getLatestRun(flowId: string): AgentFlowRun | null {
  const db = getDb();
  const run = db.prepare(
    `SELECT id, flow_id, goal, status, started_at, completed_at
     FROM agent_flow_runs
     WHERE flow_id = ?
     ORDER BY julianday(started_at) DESC, rowid DESC
     LIMIT 1`
  ).get(flowId) as Omit<AgentFlowRun, 'node_runs'> | undefined;
  if (!run) return null;
  const nodeRuns = db.prepare(
    `SELECT run_id, node_id, status, attempt, input_path, output_path, error, started_at, completed_at
     FROM agent_flow_node_runs WHERE run_id = ?`
  ).all(run.id) as AgentFlowNodeRun[];
  return {
    ...run,
    node_runs: nodeRuns.map((nodeRun) => ({
      ...nodeRun,
      error: nodeRun.error ? sanitizeFlowText(nodeRun.error).slice(-2000) : null,
    })),
  };
}

export function getFlow(flowId: string): AgentFlow | null {
  const db = getDb();
  const flow = db.prepare(
    'SELECT id, tab_id, name, goal, status, created_at, updated_at FROM agent_flows WHERE id = ?'
  ).get(flowId) as Omit<AgentFlow, 'nodes' | 'edges' | 'current_run'> | undefined;
  if (!flow) return null;
  return {
    ...flow,
    nodes: db.prepare(
      `SELECT id, flow_id, session_id, name, role, instructions, approval_required,
              max_retries, created_at
       FROM agent_flow_nodes WHERE flow_id = ? ORDER BY created_at, id`
    ).all(flowId) as AgentFlowNode[],
    edges: db.prepare(
      `SELECT id, flow_id, source_node_id, target_node_id, trigger, created_at
       FROM agent_flow_edges WHERE flow_id = ? ORDER BY created_at, id`
    ).all(flowId) as AgentFlowEdge[],
    current_run: getLatestRun(flowId),
  };
}

export function listFlows(tabId?: string): AgentFlow[] {
  const db = getDb();
  const ids = tabId
    ? db.prepare('SELECT id FROM agent_flows WHERE tab_id = ? ORDER BY created_at DESC')
        .all(tabId) as { id: string }[]
    : db.prepare('SELECT id FROM agent_flows ORDER BY created_at DESC')
        .all() as { id: string }[];
  return ids.map((row) => getFlow(row.id)).filter((flow): flow is AgentFlow => !!flow);
}

export function toPublicAgentFlow(flow: AgentFlow): PublicAgentFlow {
  return {
    ...flow,
    current_run: flow.current_run
      ? {
          ...flow.current_run,
          node_runs: flow.current_run.node_runs.map((nodeRun) => {
            const {
              input_path: _inputPath,
              output_path: _outputPath,
              ...publicNodeRun
            } = nodeRun;
            return publicNodeRun;
          }),
        }
      : null,
  };
}

export class FlowRunAccessError extends Error {
  readonly code = 'forbidden';

  constructor() {
    super('This session cannot access runs from another project.');
    this.name = 'FlowRunAccessError';
  }
}

export function canSessionAccessFlow(sessionId: string, flowId: string): boolean {
  const session = getSession(sessionId);
  const flow = getFlow(flowId);
  if (!session?.tab_id) return false;
  if (flow) return session.tab_id === flow.tab_id;
  const historicalTab = getDb().prepare(
    `SELECT tab_id FROM agent_flow_runs
     WHERE flow_id = ?
     ORDER BY julianday(started_at) DESC, rowid DESC
     LIMIT 1`
  ).get(flowId) as { tab_id: string } | undefined;
  return historicalTab?.tab_id === session.tab_id;
}

function enforceSessionFlowAccess(flowId: string, requesterSessionId?: string): void {
  if (requesterSessionId && !canSessionAccessFlow(requesterSessionId, flowId)) {
    throw new FlowRunAccessError();
  }
}

export function listFlowRuns(
  flowId: string,
  limit: number = FLOW_RUN_LIMITS.recentRuns,
  requesterSessionId?: string
): AgentFlowRunSummary[] {
  enforceSessionFlowAccess(flowId, requesterSessionId);
  const boundedLimit = Number.isFinite(limit)
    ? Math.max(1, Math.min(FLOW_RUN_LIMITS.recentRuns, Math.floor(limit)))
    : FLOW_RUN_LIMITS.recentRuns;
  return getDb().prepare(
    `SELECT r.id, r.flow_id,
            COALESCE(NULLIF(r.flow_name, ''), f.name, 'Deleted flow') AS flow_name,
            COALESCE(NULLIF(r.tab_id, ''), f.tab_id, '') AS tab_id,
            COALESCE(NULLIF(r.tab_name, ''), t.name, 'Deleted project') AS tab_name,
            r.goal, r.status, r.started_at, r.completed_at,
            (SELECT COUNT(*) FROM agent_flow_node_runs nr WHERE nr.run_id = r.id) AS node_count,
            (SELECT COUNT(*) FROM agent_flow_node_runs nr
              WHERE nr.run_id = r.id AND nr.status = 'completed') AS completed_count,
            (SELECT COUNT(*) FROM agent_flow_node_runs nr
              WHERE nr.run_id = r.id AND nr.status IN ('failed', 'rejected')) AS failed_count,
            (SELECT COUNT(*) FROM agent_flow_node_runs nr
              WHERE nr.run_id = r.id
                AND nr.status IN ('ready', 'waiting_approval', 'running')) AS active_count
     FROM agent_flow_runs r
     LEFT JOIN agent_flows f ON f.id = r.flow_id
     LEFT JOIN tabs t ON t.id = f.tab_id
     WHERE r.flow_id = ?
     ORDER BY julianday(r.started_at) DESC, r.rowid DESC
     LIMIT ?`
  ).all(flowId, boundedLimit) as AgentFlowRunSummary[];
}

function artifactPathFor(
  runId: string,
  nodeId: string,
  attempt: number,
  kind: 'output' | 'error'
): string | null {
  const row = getDb().prepare(
    `SELECT path FROM agent_flow_artifacts
     WHERE run_id = ? AND node_id = ? AND attempt = ? AND kind = ?
       AND deleted_at IS NULL
     ORDER BY rowid DESC LIMIT 1`
  ).get(runId, nodeId, attempt, kind) as { path: string } | undefined;
  return row?.path ?? null;
}

function readBoundedArtifact(file: string | null, limit: number): AgentFlowOutput | null {
  if (!file) return null;
  try {
    const realRoot = fs.realpathSync(FLOW_ROOT);
    const realFile = fs.realpathSync(file);
    if (realFile !== realRoot && !realFile.startsWith(realRoot + path.sep)) return null;
    const stat = fs.statSync(realFile);
    if (!stat.isFile()) return null;
    const displayedBytes = Math.max(0, Math.min(limit, stat.size));
    const buffer = Buffer.alloc(displayedBytes);
    if (displayedBytes > 0) {
      const descriptor = fs.openSync(realFile, 'r');
      try {
        fs.readSync(descriptor, buffer, 0, displayedBytes, stat.size - displayedBytes);
      } finally {
        fs.closeSync(descriptor);
      }
    }
    const sanitized = sanitizeFlowText(buffer.toString('utf8').replace(/^\uFFFD+/, ''));
    const text = utf8Tail(sanitized, limit);
    return {
      text,
      truncated: stat.size > displayedBytes || text !== sanitized,
      total_bytes: stat.size,
      displayed_bytes: Buffer.byteLength(text),
    };
  } catch {
    return null;
  }
}

function fallbackRunLogs(
  run: Omit<AgentFlowRunDetail, 'node_runs' | 'logs' | 'logs_truncated'>,
  nodeRuns: AgentFlowNodeRunDetail[]
): AgentFlowLogEntry[] {
  const entries: AgentFlowLogEntry[] = [{
    id: -1,
    run_id: run.id,
    node_id: null,
    attempt: 0,
    stream: 'system',
    message: 'Flow run started',
    created_at: run.started_at,
  }];
  let id = -2;
  for (const nodeRun of nodeRuns) {
    if (nodeRun.started_at) {
      entries.push({
        id: id--,
        run_id: run.id,
        node_id: nodeRun.node_id,
        attempt: nodeRun.attempt,
        stream: 'system',
        message: `${nodeRun.node_name} started`,
        created_at: nodeRun.started_at,
      });
    }
    if (nodeRun.completed_at) {
      entries.push({
        id: id--,
        run_id: run.id,
        node_id: nodeRun.node_id,
        attempt: nodeRun.attempt,
        stream: nodeRun.status === 'failed' ? 'stderr' : 'system',
        message: nodeRun.error
          ? `${nodeRun.node_name}: ${sanitizeFlowText(nodeRun.error)}`
          : `${nodeRun.node_name} ${nodeRun.status.replace('_', ' ')}`,
        created_at: nodeRun.completed_at,
      });
    }
  }
  if (run.completed_at) {
    entries.push({
      id: id--,
      run_id: run.id,
      node_id: null,
      attempt: 0,
      stream: run.status === 'failed' ? 'stderr' : 'system',
      message: `Flow run ${run.status}`,
      created_at: run.completed_at,
    });
  }
  return entries.sort((left, right) => {
    const delta = parseTime(left.created_at) - parseTime(right.created_at);
    return delta || Math.abs(left.id) - Math.abs(right.id);
  });
}

export function getFlowRunDetail(
  flowId: string,
  runId: string,
  requesterSessionId?: string
): AgentFlowRunDetail | null {
  enforceSessionFlowAccess(flowId, requesterSessionId);
  const db = getDb();
  const run = db.prepare(
    `SELECT r.id, r.flow_id,
            COALESCE(NULLIF(r.flow_name, ''), f.name, 'Deleted flow') AS flow_name,
            COALESCE(NULLIF(r.tab_id, ''), f.tab_id, '') AS tab_id,
            COALESCE(NULLIF(r.tab_name, ''), t.name, 'Deleted project') AS tab_name,
            r.goal, r.status, r.started_at, r.completed_at, r.logs_truncated
     FROM agent_flow_runs r
     LEFT JOIN agent_flows f ON f.id = r.flow_id
     LEFT JOIN tabs t ON t.id = f.tab_id
     WHERE r.id = ? AND r.flow_id = ?`
  ).get(runId, flowId) as (
    Omit<AgentFlowRunDetail, 'node_runs' | 'logs' | 'logs_truncated'> & {
      logs_truncated: number;
    }
  ) | undefined;
  if (!run) return null;

  const rawNodeRuns = db.prepare(
    `SELECT nr.node_id,
            COALESCE(NULLIF(nr.node_name, ''), n.name, 'Deleted node') AS node_name,
            COALESCE(NULLIF(nr.node_role, ''), n.role, 'custom') AS role,
            COALESCE(NULLIF(nr.session_id, ''), n.session_id, '') AS session_id,
            COALESCE(NULLIF(nr.session_name, ''), s.name, 'Deleted session') AS session_name,
            COALESCE(s.status, nr.session_status_snapshot) AS session_status,
            nr.status, nr.attempt, nr.error, nr.started_at, nr.completed_at
     FROM agent_flow_node_runs nr
     LEFT JOIN agent_flow_nodes n ON n.id = nr.node_id
     LEFT JOIN sessions s ON s.id = COALESCE(NULLIF(nr.session_id, ''), n.session_id)
     WHERE nr.run_id = ?
     ORDER BY nr.node_position ASC, nr.node_id ASC`
  ).all(runId) as Omit<AgentFlowNodeRunDetail, 'output'>[];

  let outputBudget = FLOW_RUN_LIMITS.totalOutputBytes;
  const nodeRuns = rawNodeRuns.map((nodeRun, index) => {
    const outputPath = artifactPathFor(runId, nodeRun.node_id, nodeRun.attempt, 'output');
    const remainingNodes = rawNodeRuns.length - index;
    const fairShare = remainingNodes > 0 ? Math.floor(outputBudget / remainingNodes) : 0;
    const output = readBoundedArtifact(
      outputPath,
      Math.min(FLOW_RUN_LIMITS.outputBytes, fairShare)
    );
    outputBudget = Math.max(0, outputBudget - (output?.displayed_bytes ?? 0));
    return {
      ...nodeRun,
      error: nodeRun.error ? sanitizeFlowText(nodeRun.error).slice(-2000) : null,
      output,
    };
  });

  const totalLogCount = (
    db.prepare('SELECT COUNT(*) AS count FROM agent_flow_logs WHERE run_id = ?')
      .get(runId) as { count: number }
  ).count;
  const newestLogs = db.prepare(
    `SELECT id, run_id, node_id, attempt, stream, message, created_at
     FROM agent_flow_logs WHERE run_id = ?
     ORDER BY id DESC LIMIT ?`
  ).all(runId, FLOW_RUN_LIMITS.responseLogEntries) as AgentFlowLogEntry[];
  const retained: AgentFlowLogEntry[] = [];
  let logCharacters = 0;
  let responseLogTextTruncated = false;
  for (const entry of newestLogs) {
    const message = sanitizeFlowText(entry.message);
    if (
      retained.length > 0 &&
      logCharacters + message.length > FLOW_RUN_LIMITS.responseLogCharacters
    ) {
      break;
    }
    const available = Math.max(0, FLOW_RUN_LIMITS.responseLogCharacters - logCharacters);
    responseLogTextTruncated ||= message.length > available;
    retained.push({
      ...entry,
      message: message.length > available ? message.slice(-available) : message,
    });
    logCharacters += Math.min(message.length, available);
    if (logCharacters >= FLOW_RUN_LIMITS.responseLogCharacters) break;
  }
  retained.reverse();

  const publicRun = {
    id: run.id,
    flow_id: run.flow_id,
    flow_name: run.flow_name,
    tab_id: run.tab_id,
    tab_name: run.tab_name,
    goal: run.goal,
    status: run.status,
    started_at: run.started_at,
    completed_at: run.completed_at,
  };
  const fallback = retained.length > 0 ? [] : fallbackRunLogs(publicRun, nodeRuns);
  const boundedFallback: AgentFlowLogEntry[] = [];
  let fallbackCharacters = 0;
  for (let index = fallback.length - 1; index >= 0; index--) {
    const entry = fallback[index];
    if (
      boundedFallback.length >= FLOW_RUN_LIMITS.responseLogEntries ||
      fallbackCharacters + entry.message.length > FLOW_RUN_LIMITS.responseLogCharacters
    ) {
      break;
    }
    boundedFallback.unshift(entry);
    fallbackCharacters += entry.message.length;
  }
  const logs = retained.length > 0 ? retained : boundedFallback;
  return {
    ...publicRun,
    node_runs: nodeRuns,
    logs,
    logs_truncated:
      run.logs_truncated === 1 ||
      retained.length < totalLogCount ||
      responseLogTextTruncated ||
      boundedFallback.length < fallback.length,
  };
}

export function createFlow(tabId: string, name: string, goal: string): AgentFlow {
  const id = uuid();
  getDb().prepare(
    `INSERT INTO agent_flows (id, tab_id, name, goal) VALUES (?, ?, ?, ?)`
  ).run(id, tabId, name.trim(), goal.trim());
  return getFlow(id)!;
}

export function updateFlow(
  flowId: string,
  fields: Partial<Pick<AgentFlow, 'name' | 'goal'>>
): AgentFlow | null {
  const flow = getFlow(flowId);
  if (!flow || flow.status === 'running' || flow.status === 'paused') return null;
  getDb().prepare(
    `UPDATE agent_flows SET name = ?, goal = ?, updated_at = ? WHERE id = ?`
  ).run(fields.name?.trim() || flow.name, fields.goal?.trim() || flow.goal, now(), flowId);
  emit(flowId);
  return getFlow(flowId);
}

function childPath(root: string, child: string): string {
  const resolvedRoot = path.resolve(root);
  const resolvedChild = path.resolve(resolvedRoot, child);
  if (!resolvedChild.startsWith(resolvedRoot + path.sep)) {
    throw new Error('Refusing to clean an artifact path outside its managed root.');
  }
  return resolvedChild;
}

/**
 * Remove managed files for a flow while retaining the immutable database
 * history. Artifact rows are tombstoned instead of cascaded so callers can
 * distinguish an intentionally expired file from missing historical metadata.
 */
export function cleanupFlowArtifacts(flowIds: string[]): void {
  const uniqueFlowIds = [...new Set(flowIds)];
  if (uniqueFlowIds.length === 0) return;
  const placeholders = uniqueFlowIds.map(() => '?').join(', ');
  const rows = getDb().prepare(
    `SELECT r.id AS run_id, nr.session_id
     FROM agent_flow_runs r
     LEFT JOIN agent_flow_node_runs nr ON nr.run_id = r.id
     WHERE r.flow_id IN (${placeholders})
     GROUP BY r.id, nr.session_id`
  ).all(...uniqueFlowIds) as { run_id: string; session_id: string | null }[];

  for (const row of rows) {
    fs.rmSync(childPath(FLOW_ROOT, row.run_id), { recursive: true, force: true });
    if (row.session_id) {
      fs.rmSync(
        childPath(path.join(getWorkspaceDir(row.session_id), '.clicp-flow'), row.run_id),
        { recursive: true, force: true }
      );
    }
  }

  const deletedAt = now();
  getDb().prepare(
    `UPDATE agent_flow_artifacts
     SET deleted_at = COALESCE(deleted_at, ?)
     WHERE run_id IN (
       SELECT id FROM agent_flow_runs WHERE flow_id IN (${placeholders})
     )`
  ).run(deletedAt, ...uniqueFlowIds);
}

function releaseFlowDeletionLocks(flowIds: string[]): void {
  for (const flowId of flowIds) flowDeletionLocks.delete(flowId);
}

/**
 * Block new starts, mark active runs failed, signal every in-process executor,
 * and wait until each executor has fully unwound.
 */
export async function cancelAndAwaitFlowExecutions(
  flowIds: string[],
  reason = 'Flow execution cancelled before deletion'
): Promise<() => void> {
  const uniqueFlowIds = [...new Set(flowIds)];
  for (const flowId of uniqueFlowIds) {
    if (flowDeletionLocks.has(flowId)) {
      throw new Error(`Flow ${flowId} is already being deleted.`);
    }
  }
  for (const flowId of uniqueFlowIds) flowDeletionLocks.add(flowId);

  try {
    if (uniqueFlowIds.length === 0) return () => {};
    const placeholders = uniqueFlowIds.map(() => '?').join(', ');
    const activeRuns = getDb().prepare(
      `SELECT id, flow_id FROM agent_flow_runs
       WHERE flow_id IN (${placeholders}) AND status IN ('running', 'paused')`
    ).all(...uniqueFlowIds) as { id: string; flow_id: string }[];
    const activeRunIds = activeRuns.map((run) => run.id);
    const affectedSessionIds = activeRunIds.length === 0
      ? []
      : (
          getDb().prepare(
            `SELECT DISTINCT session_id
             FROM agent_flow_node_runs
             WHERE run_id IN (${activeRunIds.map(() => '?').join(', ')})
               AND status = 'running'
               AND session_id != ''`
          ).all(...activeRunIds) as { session_id: string }[]
        ).map((row) => row.session_id);
    const completedAt = now();
    const db = getDb();
    db.transaction(() => {
      const failNodes = db.prepare(
        `UPDATE agent_flow_node_runs
         SET status = 'failed', error = ?, completed_at = COALESCE(completed_at, ?)
         WHERE run_id = ?
           AND status IN ('pending', 'ready', 'waiting_approval', 'running')`
      );
      const failRun = db.prepare(
        `UPDATE agent_flow_runs
         SET status = 'failed', completed_at = COALESCE(completed_at, ?)
         WHERE id = ? AND status IN ('running', 'paused')`
      );
      const failFlow = db.prepare(
        `UPDATE agent_flows SET status = 'failed', updated_at = ?
         WHERE id = ? AND status IN ('running', 'paused')`
      );
      for (const run of activeRuns) {
        failNodes.run(reason, completedAt, run.id);
        failRun.run(completedAt, run.id);
        failFlow.run(completedAt, run.flow_id);
      }
      db.prepare(
        `UPDATE agent_flows SET status = 'failed', updated_at = ?
         WHERE id IN (${placeholders}) AND status IN ('running', 'paused')`
      ).run(completedAt, ...uniqueFlowIds);
    })();
    for (const run of activeRuns) {
      recordFlowLog(
        run.flow_id,
        run.id,
        null,
        0,
        'stderr',
        reason,
        completedAt,
        false
      );
    }

    const executions = [...activeExecutions.values()].filter(
      (execution) => uniqueFlowIds.includes(execution.flowId)
    );
    for (const execution of executions) execution.controller.abort();
    await Promise.all(executions.map((execution) => execution.done));
    for (const sessionId of affectedSessionIds) {
      syncSessionRuntimeStatus(sessionId);
    }
    for (const flowId of uniqueFlowIds) emit(flowId);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      releaseFlowDeletionLocks(uniqueFlowIds);
    };
  } catch (error) {
    releaseFlowDeletionLocks(uniqueFlowIds);
    throw error;
  }
}

export function deleteFlow(flowId: string): boolean {
  const flow = getFlow(flowId);
  if (
    !flow ||
    flow.status === 'running' ||
    flow.status === 'paused' ||
    flowDeletionLocks.has(flowId)
  ) {
    return false;
  }
  flowDeletionLocks.add(flowId);
  try {
    cleanupFlowArtifacts([flowId]);
    return getDb().prepare('DELETE FROM agent_flows WHERE id = ?').run(flowId).changes > 0;
  } finally {
    flowDeletionLocks.delete(flowId);
  }
}

export function addFlowNode(
  flowId: string,
  input: {
    sessionId: string;
    name: string;
    role: FlowNodeRole;
    instructions?: string;
    approvalRequired?: boolean;
    maxRetries?: number;
  }
): AgentFlowNode {
  const flow = getFlow(flowId);
  const session = getSession(input.sessionId);
  if (!flow) throw new Error('Flow not found');
  if (flow.status === 'running' || flow.status === 'paused') {
    throw new Error('An active flow cannot be edited');
  }
  if (!session || session.kind === 'document' || session.tab_id !== flow.tab_id) {
    throw new Error('Flow nodes must use a session from the same project tab');
  }
  const id = uuid();
  getDb().prepare(
    `INSERT INTO agent_flow_nodes
       (id, flow_id, session_id, name, role, instructions, approval_required, max_retries)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    flowId,
    input.sessionId,
    input.name.trim() || session.name,
    input.role,
    input.instructions?.trim() || '',
    input.approvalRequired ? 1 : 0,
    Math.max(0, Math.floor(input.maxRetries ?? 0))
  );
  emit(flowId);
  return getDb().prepare(
    `SELECT id, flow_id, session_id, name, role, instructions, approval_required,
            max_retries, created_at FROM agent_flow_nodes WHERE id = ?`
  ).get(id) as AgentFlowNode;
}

export function deleteFlowNode(flowId: string, nodeId: string): boolean {
  const flow = getFlow(flowId);
  if (!flow || flow.status === 'running' || flow.status === 'paused') return false;
  const changed = getDb().prepare(
    'DELETE FROM agent_flow_nodes WHERE id = ? AND flow_id = ?'
  ).run(nodeId, flowId).changes > 0;
  if (changed) emit(flowId);
  return changed;
}

export function addFlowEdge(
  flowId: string,
  sourceNodeId: string,
  targetNodeId: string,
  trigger: FlowTrigger
): AgentFlowEdge {
  const flow = getFlow(flowId);
  if (!flow) throw new Error('Flow not found');
  if (flow.status === 'running' || flow.status === 'paused') {
    throw new Error('An active flow cannot be edited');
  }
  const source = flow.nodes.find((node) => node.id === sourceNodeId);
  const target = flow.nodes.find((node) => node.id === targetNodeId);
  if (!source || !target) throw new Error('Both edge endpoints must belong to the flow');
  if (sourceNodeId === targetNodeId) throw new Error('A flow node cannot connect to itself');
  const id = uuid();
  getDb().prepare(
    `INSERT INTO agent_flow_edges (id, flow_id, source_node_id, target_node_id, trigger)
     VALUES (?, ?, ?, ?, ?)`
  ).run(id, flowId, sourceNodeId, targetNodeId, trigger);
  emit(flowId);
  return getDb().prepare(
    `SELECT id, flow_id, source_node_id, target_node_id, trigger, created_at
     FROM agent_flow_edges WHERE id = ?`
  ).get(id) as AgentFlowEdge;
}

export function deleteFlowEdge(flowId: string, edgeId: string): boolean {
  const flow = getFlow(flowId);
  if (!flow || flow.status === 'running' || flow.status === 'paused') return false;
  const changed = getDb().prepare(
    'DELETE FROM agent_flow_edges WHERE id = ? AND flow_id = ?'
  ).run(edgeId, flowId).changes > 0;
  if (changed) emit(flowId);
  return changed;
}

function parseTime(value: string | null): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function shouldActivateNode(
  nodeRun: AgentFlowNodeRun,
  node: AgentFlowNode,
  incoming: AgentFlowEdge[],
  runs: Map<string, AgentFlowNodeRun>,
  nodes: Map<string, AgentFlowNode> = new Map()
): boolean {
  if (['ready', 'waiting_approval', 'running'].includes(nodeRun.status)) return false;
  if (nodeRun.attempt >= node.max_retries + 1) return false;
  if (nodeRun.status === 'failed') return true;
  if (incoming.length === 0) return nodeRun.attempt === 0 && nodeRun.status === 'pending';

  const completedAt = parseTime(nodeRun.completed_at);
  const successEdges = incoming.filter((edge) => edge.trigger === 'success');
  const successReady =
    successEdges.length > 0 &&
    successEdges.every((edge) => runs.get(edge.source_node_id)?.status === 'completed') &&
    (
      nodeRun.attempt === 0 ||
      successEdges.some(
        (edge) => parseTime(runs.get(edge.source_node_id)?.completed_at ?? null) > completedAt
      )
    );

  const eventReady = incoming.some((edge) => {
    const source = runs.get(edge.source_node_id);
    if (!source) return false;
    const matches =
      (edge.trigger === 'reject' && source.status === 'rejected') ||
      (
        edge.trigger === 'failure' &&
        source.status === 'failed' &&
        source.attempt >= (nodes.get(edge.source_node_id)?.max_retries ?? 0) + 1
      );
    return matches && parseTime(source.completed_at) > completedAt;
  });

  return successReady || eventReady;
}

function recordArtifact(
  runId: string,
  nodeId: string,
  attempt: number,
  kind: 'input' | 'output' | 'error',
  artifactPath: string
): void {
  const existing = getDb().prepare(
    `SELECT 1 FROM agent_flow_artifacts
     WHERE run_id = ? AND node_id = ? AND attempt = ? AND kind = ? AND path = ?`
  ).get(runId, nodeId, attempt, kind, artifactPath);
  if (existing) return;
  getDb().prepare(
    `INSERT INTO agent_flow_artifacts (id, run_id, node_id, attempt, kind, path)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(uuid(), runId, nodeId, attempt, kind, artifactPath);
}

function pruneFlowLogs(runId: string): void {
  const rows = getDb().prepare(
    `SELECT id, length(message) AS characters
     FROM agent_flow_logs WHERE run_id = ? ORDER BY id DESC`
  ).all(runId) as { id: number; characters: number }[];
  let characters = 0;
  let keep = 0;
  for (const row of rows) {
    if (
      keep >= FLOW_RUN_LIMITS.persistedLogEntries ||
      characters + row.characters > FLOW_RUN_LIMITS.persistedLogCharacters
    ) {
      break;
    }
    keep++;
    characters += row.characters;
  }
  if (keep >= rows.length) return;
  const oldestKeptId = rows[keep - 1]?.id;
  if (oldestKeptId === undefined) {
    getDb().prepare('DELETE FROM agent_flow_logs WHERE run_id = ?').run(runId);
  } else {
    getDb().prepare(
      'DELETE FROM agent_flow_logs WHERE run_id = ? AND id < ?'
    ).run(runId, oldestKeptId);
  }
  getDb().prepare(
    'UPDATE agent_flow_runs SET logs_truncated = 1 WHERE id = ?'
  ).run(runId);
}

function pruneOldFlowLogHistory(flowId: string): void {
  const oldRuns = getDb().prepare(
    `SELECT id FROM agent_flow_runs
     WHERE flow_id = ?
     ORDER BY julianday(started_at) DESC, rowid DESC
     LIMIT -1 OFFSET ?`
  ).all(flowId, FLOW_RUN_LIMITS.recentRuns) as { id: string }[];
  if (oldRuns.length === 0) return;
  const db = getDb();
  const remove = db.prepare('DELETE FROM agent_flow_logs WHERE run_id = ?');
  const mark = db.prepare('UPDATE agent_flow_runs SET logs_truncated = 1 WHERE id = ?');
  db.transaction(() => {
    for (const run of oldRuns) {
      if (remove.run(run.id).changes > 0) mark.run(run.id);
    }
  })();
}

export function recordFlowLog(
  flowId: string,
  runId: string,
  nodeId: string | null,
  attempt: number,
  stream: FlowLogStream,
  value: unknown,
  createdAt = now(),
  notify = true
): void {
  const sanitized = sanitizeFlowText(value);
  if (!sanitized) return;
  const messages: string[] = [];
  for (const line of sanitized.split('\n')) {
    if (!line && messages.length === 0) continue;
    if (!line) {
      messages.push('');
      continue;
    }
    for (let offset = 0; offset < line.length; offset += FLOW_RUN_LIMITS.logMessageCharacters) {
      messages.push(line.slice(offset, offset + FLOW_RUN_LIMITS.logMessageCharacters));
    }
  }
  if (messages.length === 0) return;

  const db = getDb();
  const insert = db.prepare(
    `INSERT INTO agent_flow_logs
       (run_id, node_id, attempt, stream, message, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  db.transaction(() => {
    for (const message of messages) {
      insert.run(runId, nodeId, Math.max(0, attempt), stream, message, createdAt);
    }
    pruneFlowLogs(runId);
  })();
  if (notify) scheduleRunEmit(flowId, runId);
}

function createFlowLogWriter(
  flowId: string,
  runId: string,
  nodeId: string,
  attempt: number,
  stream: Exclude<FlowLogStream, 'system'>
) {
  let pending = '';
  const flush = (force = false) => {
    const ready: string[] = [];
    let newline = pending.indexOf('\n');
    while (newline >= 0) {
      ready.push(pending.slice(0, newline));
      pending = pending.slice(newline + 1);
      newline = pending.indexOf('\n');
    }
    while (pending.length >= MAX_RESULT_TAIL) {
      ready.push(pending.slice(0, MAX_RESULT_TAIL));
      pending = pending.slice(MAX_RESULT_TAIL);
    }
    if (force && pending) {
      ready.push(pending);
      pending = '';
    }
    if (ready.length > 0) {
      recordFlowLog(flowId, runId, nodeId, attempt, stream, ready.join('\n'));
    }
  };
  return {
    write(chunk: string) {
      pending += chunk;
      flush();
    },
    end() {
      flush(true);
    },
  };
}

function latestRun(flowId: string): AgentFlowRun {
  const run = getLatestRun(flowId);
  if (!run) throw new Error('Flow has no run');
  return run;
}

function flowChildEnvironment(): NodeJS.ProcessEnv {
  const {
    CLI_MANAGER_CAPABILITY_TOKEN: _localCapability,
    ...environment
  } = process.env;
  return environment;
}

export function buildAgentFlowCopilotArgs(
  session: Pick<
    SessionWithAgents,
    'kind' | 'name' | 'copilot_app_managed' | 'permission_mode' | 'no_ask_user' | 'allowed_dirs' | 'machine_id' | 'cli'
  > & Partial<Pick<SessionWithAgents, 'model' | 'reasoning_effort'>>,
  prompt: string,
  agentSlug?: string | null,
  pluginDirs: readonly string[] = []
): string[] {
  if (session.kind === 'document') throw new Error('Markdown documents cannot run as agent-flow sessions');
  if (session.copilot_app_managed === 1) {
    throw new Error(
      `"${session.name}" is externally managed by GitHub Copilot, so AI Space cannot enforce ` +
      'its permission policy for an unattended flow. Use a CLI-managed session for this node.'
    );
  }
  if (session.cli === 'claude') {
    return buildClaudeBackgroundArgs({
      prompt, conversationId: null, agentSlug, pluginDirs, output: 'text',
      modelArgs: claudeModelArgs(session),
      permissions: { mode: session.permission_mode, noAskUser: session.no_ask_user === 1, allowedPaths: sessionAllowedDirs(session) },
    });
  }
  const args = [
    '-p',
    prompt,
    '-s',
    ...buildCopilotPermissionArgs(
      {
        mode: session.permission_mode,
        noAskUser: session.no_ask_user === 1,
        allowedPaths: sessionAllowedDirs(session),
      },
      { nonInteractive: true }
    ),
    ...buildCopilotPluginArgs(pluginDirs),
  ];
  if (agentSlug) args.push('--agent', agentSlug);
  return args;
}

function flowNodeCopilotArgs(
  node: AgentFlowNode,
  session: SessionWithAgents,
  prompt: string,
  agentSlug?: string | null
): string[] {
  try {
    return buildAgentFlowCopilotArgs(
      session,
      prompt,
      agentSlug,
      resolveSessionPluginLaunch(session.id).dirs
    );
  } catch (error) {
    throw new Error(
      `Agent flow node "${node.name}" cannot run unattended: ` +
      (error instanceof Error ? error.message : String(error))
    );
  }
}

async function executeCopilotNode(
  flow: AgentFlow,
  run: AgentFlowRun,
  node: AgentFlowNode,
  nodeRun: AgentFlowNodeRun,
  signal: AbortSignal
): Promise<ExecutionResult> {
  if (signal.aborted) {
    return {
      outcome: 'failed',
      inputPath: '',
      outputPath: null,
      errorPath: null,
      error: 'Flow execution cancelled before launch',
    };
  }
  const session = getSession(node.session_id);
  if (!session) throw new Error(`Session for node "${node.name}" no longer exists`);

  const artifactDir = path.join(FLOW_ROOT, run.id, node.id, `attempt-${nodeRun.attempt}`);
  const workspaceDir = getWorkspaceDir(session.id);
  const stagedDir = path.join(workspaceDir, '.clicp-flow', run.id, node.id, `attempt-${nodeRun.attempt}`);
  const upstreamDir = path.join(stagedDir, 'upstream');
  fs.mkdirSync(artifactDir, { recursive: true });
  fs.mkdirSync(upstreamDir, { recursive: true });
  const inputPath = path.join(stagedDir, 'input.json');
  const outputPath = path.join(artifactDir, 'output.md');
  const errorPath = path.join(artifactDir, 'stderr.log');

  const upstream = flow.edges
    .filter((edge) => edge.target_node_id === node.id)
    .map((edge) => {
      const source = flow.nodes.find((candidate) => candidate.id === edge.source_node_id)!;
      const sourceRun = run.node_runs.find((candidate) => candidate.node_id === source.id);
      const sourceOutputPath = sourceRun?.output_path ?? null;
      let stagedOutputPath: string | null = null;
      if (sourceOutputPath && fs.existsSync(sourceOutputPath)) {
        stagedOutputPath = path.join(upstreamDir, `${source.id}-attempt-${sourceRun?.attempt ?? 0}.md`);
        fs.copyFileSync(sourceOutputPath, stagedOutputPath);
      }
      return {
        trigger: edge.trigger,
        nodeId: source.id,
        nodeName: source.name,
        role: source.role,
        status: sourceRun?.status ?? 'pending',
        outputPath: stagedOutputPath,
      };
    });

  const envelope = {
    version: 1,
    flowId: flow.id,
    runId: run.id,
    goal: run.goal,
    node: {
      id: node.id,
      name: node.name,
      role: node.role,
      instructions: node.instructions,
      attempt: nodeRun.attempt,
    },
    upstream,
    resultContract: {
      marker: 'End the response with FLOW_RESULT: pass, FLOW_RESULT: reject, or FLOW_RESULT: fail.',
      review: 'Reviewer and QA nodes should reject when upstream work does not meet the goal.',
    },
  };
  fs.writeFileSync(inputPath, JSON.stringify(envelope, null, 2));

  const artifactList = upstream
    .filter((item) => item.outputPath)
    .map((item) => `- ${item.nodeName} (${item.role}): ${item.outputPath}`)
    .join('\n');
  const prompt = [
    `You are the ${node.role} node "${node.name}" in the agent flow "${flow.name}".`,
    `Overall goal: ${run.goal}`,
    node.instructions ? `Node instructions: ${node.instructions}` : '',
    `The task envelope is at ${inputPath}.`,
    artifactList
      ? `Read and use these upstream result artifacts:\n${artifactList}`
      : 'There are no upstream artifacts; begin from the overall goal.',
    'Write a concise, self-contained result for the next agents.',
    'End the response with exactly one marker: FLOW_RESULT: pass, FLOW_RESULT: reject, or FLOW_RESULT: fail.',
  ].filter(Boolean).join('\n\n');

  const workspaceAgents = session.agents.map((agent) => ({
    name: agent.agent_name,
    description: agent.agent_description,
    role: agent.role,
    persona: agent.agent_persona,
    focus: agent.agent_focus,
    style: agent.agent_style,
  }));
  const agentSlug = getPrimaryAgentSlug(workspaceAgents);
  const args = flowNodeCopilotArgs(node, session, prompt, agentSlug);

  return new Promise((resolve) => {
    const output = fs.createWriteStream(outputPath);
    const errors = fs.createWriteStream(errorPath);
    getDb().prepare(
      `UPDATE agent_flow_node_runs SET input_path = ?, output_path = ?
       WHERE run_id = ? AND node_id = ?`
    ).run(inputPath, outputPath, run.id, node.id);
    recordArtifact(run.id, node.id, nodeRun.attempt, 'input', inputPath);
    recordArtifact(run.id, node.id, nodeRun.attempt, 'output', outputPath);
    const outputLog = createFlowLogWriter(
      flow.id,
      run.id,
      node.id,
      nodeRun.attempt,
      'stdout'
    );
    const errorLog = createFlowLogWriter(
      flow.id,
      run.id,
      node.id,
      nodeRun.attempt,
      'stderr'
    );
    const child = launchCopilot({
      cli: session.cli,
      sessionId: session.id,
      args,
      cwd: workspaceDir,
      env: flowChildEnvironment(),
    });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    let tail = '';
    let errorTail = '';
    let settled = false;
    let stopReason: string | null = null;
    let forceKillTimer: ReturnType<typeof setTimeout> | null = null;
    let executionTimeout: ReturnType<typeof setTimeout>;
    const finish = (result: ExecutionResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(executionTimeout);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      signal.removeEventListener('abort', abortExecution);
      outputLog.end();
      errorLog.end();
      let streamsPending = 2;
      const streamClosed = () => {
        streamsPending--;
        if (streamsPending === 0) resolve(result);
      };
      output.end(streamClosed);
      errors.end(streamClosed);
    };
    const stopExecution = (reason: string) => {
      if (settled || stopReason) return;
      stopReason = reason;
      try {
        child.kill('SIGTERM');
      } catch {
      }
      forceKillTimer = setTimeout(() => {
        if (settled || child.exitCode !== null || child.signalCode !== null) return;
        try {
          child.kill('SIGKILL');
        } catch {
        }
      }, 2_000);
      forceKillTimer.unref?.();
    };
    const abortExecution = () => stopExecution('Flow execution cancelled before deletion');
    signal.addEventListener('abort', abortExecution, { once: true });
    if (signal.aborted) abortExecution();
    executionTimeout = setTimeout(() => {
      stopExecution('Agent execution timed out after 30 minutes');
    }, EXECUTION_TIMEOUT_MS);
    executionTimeout.unref?.();

    child.stdout.on('data', (chunk: string) => {
      if (settled) return;
      output.write(chunk);
      outputLog.write(chunk);
      tail = (tail + chunk).slice(-MAX_RESULT_TAIL);
    });
    child.stderr.on('data', (chunk: string) => {
      if (settled) return;
      errors.write(chunk);
      errorLog.write(chunk);
      errorTail = (errorTail + chunk).slice(-MAX_RESULT_TAIL);
    });
    child.on('error', (error) => {
      finish({
        outcome: 'failed',
        inputPath,
        outputPath: null,
        errorPath,
        error: stopReason ?? `Could not start ${cliName(session.cli)}: ${error.message}`,
      });
    });
    child.on('close', (code) => {
      if (stopReason) {
        finish({
          outcome: 'failed',
          inputPath,
          outputPath,
          errorPath: errorTail ? errorPath : null,
          error: stopReason,
        });
        return;
      }
      const marker = [...tail.matchAll(/FLOW_RESULT:\s*(pass|reject|fail)/gi)].at(-1)?.[1]?.toLowerCase();
      const outcome =
        code !== 0 || marker === 'fail' || !marker
          ? 'failed'
          : marker === 'reject'
            ? 'rejected'
            : 'completed';
      finish({
        outcome,
        inputPath,
        outputPath,
        errorPath: errorTail ? errorPath : null,
        error: outcome === 'failed'
          ? sanitizeFlowText(errorTail).trim().slice(-2000) ||
            (marker ? `The agent exited with code ${code ?? 'unknown'}` : 'The FLOW_RESULT marker was missing')
          : null,
      });
    });
  });
}

function updateRunStatus(flowId: string, runId: string): void {
  const db = getDb();
  const run = latestRun(flowId);
  const active = run.node_runs.some((item) =>
    ['ready', 'waiting_approval', 'running'].includes(item.status)
  );
  if (active) return;

  const outgoing = new Map<string, AgentFlowEdge[]>();
  const flow = getFlow(flowId)!;
  for (const edge of flow.edges) {
    outgoing.set(edge.source_node_id, [...(outgoing.get(edge.source_node_id) ?? []), edge]);
  }
  const terminalFailure = run.node_runs.some((item) => {
    if (item.status !== 'failed' && item.status !== 'rejected') return false;
    const expected = item.status === 'failed' ? 'failure' : 'reject';
    return !(outgoing.get(item.node_id) ?? []).some((edge) => edge.trigger === expected);
  });
  const sinkIds = flow.nodes
    .filter((node) => (outgoing.get(node.id) ?? []).length === 0)
    .map((node) => node.id);
  const sinksCompleted =
    sinkIds.length > 0 &&
    sinkIds.every((id) => run.node_runs.find((item) => item.node_id === id)?.status === 'completed');
  const status = terminalFailure || !sinksCompleted ? 'failed' : 'completed';
  const completedAt = now();
  db.prepare('UPDATE agent_flow_runs SET status = ?, completed_at = ? WHERE id = ?')
    .run(status, completedAt, runId);
  db.prepare('UPDATE agent_flows SET status = ?, updated_at = ? WHERE id = ?')
    .run(status, completedAt, flowId);
  recordFlowLog(
    flowId,
    runId,
    null,
    0,
    status === 'failed' ? 'stderr' : 'system',
    `Flow run ${status}`,
    completedAt,
    false
  );
}

async function runNode(flowId: string, runId: string, nodeId: string): Promise<void> {
  const db = getDb();
  const flow = getFlow(flowId);
  if (!flow) return;
  const run = latestRun(flowId);
  if (run.id !== runId || run.status !== 'running') return;
  const node = flow.nodes.find((item) => item.id === nodeId);
  const nodeRun = run.node_runs.find((item) => item.node_id === nodeId);
  if (!node || !nodeRun || nodeRun.status !== 'ready') return;

  const attempt = nodeRun.attempt + 1;
  const startedAt = now();
  const session = getSession(node.session_id);
  let policyError: string | null = null;
  try {
    if (!session) throw new Error(`Session for node "${node.name}" no longer exists`);
    flowNodeCopilotArgs(node, session, 'Permission policy preflight');
  } catch (error) {
    policyError = error instanceof Error ? error.message : String(error);
  }
  if (policyError) {
    db.prepare(
      `UPDATE agent_flow_node_runs
       SET status = 'failed', attempt = ?, started_at = ?, completed_at = ?, error = ?
       WHERE run_id = ? AND node_id = ?`
    ).run(attempt, startedAt, startedAt, sanitizeFlowText(policyError), runId, nodeId);
    recordFlowLog(
      flowId,
      runId,
      nodeId,
      attempt,
      'stderr',
      policyError,
      startedAt,
      false
    );
    syncSessionRuntimeStatus(node.session_id);
    emit(flowId);
    await advanceFlowRun(flowId, runId);
    return;
  }

  db.prepare(
    `UPDATE agent_flow_node_runs
     SET status = 'running', attempt = ?, started_at = ?, completed_at = NULL, error = NULL
     WHERE run_id = ? AND node_id = ?`
  ).run(attempt, startedAt, runId, nodeId);
  recordFlowLog(
    flowId,
    runId,
    nodeId,
    attempt,
    'system',
    `${node.name} started attempt ${attempt}`,
    startedAt,
    false
  );
  syncSessionRuntimeStatus(node.session_id);
  emit(flowId);

  const freshRun = latestRun(flowId);
  const freshNodeRun = freshRun.node_runs.find((item) => item.node_id === nodeId)!;
  const controller = new AbortController();
  let completeExecution!: () => void;
  const done = new Promise<void>((resolve) => {
    completeExecution = resolve;
  });
  const executionKey = `${flowId}:${runId}:${nodeId}`;
  activeExecutions.set(executionKey, {
    flowId,
    runId,
    nodeId,
    controller,
    done,
  });
  try {
    let result: ExecutionResult;
    try {
      result = await executor(
        getFlow(flowId)!,
        freshRun,
        node,
        freshNodeRun,
        controller.signal
      );
    } catch (error) {
      result = {
        outcome: 'failed',
        inputPath: '',
        outputPath: null,
        errorPath: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }

    if (!controller.signal.aborted) {
      const completedAt = now();
      const safeError = result.error ? sanitizeFlowText(result.error).slice(-2000) : null;
      db.prepare(
        `UPDATE agent_flow_node_runs
         SET status = ?, input_path = ?, output_path = ?, error = ?, completed_at = ?
         WHERE run_id = ? AND node_id = ?`
      ).run(
        result.outcome,
        result.inputPath || null,
        result.outputPath,
        safeError,
        completedAt,
        runId,
        nodeId
      );
      if (result.inputPath) recordArtifact(runId, nodeId, attempt, 'input', result.inputPath);
      if (result.outputPath) recordArtifact(runId, nodeId, attempt, 'output', result.outputPath);
      if (result.errorPath) recordArtifact(runId, nodeId, attempt, 'error', result.errorPath);
      recordFlowLog(
        flowId,
        runId,
        nodeId,
        attempt,
        result.outcome === 'failed' ? 'stderr' : 'system',
        safeError
          ? `${node.name} ${result.outcome}: ${safeError}`
          : `${node.name} ${result.outcome} attempt ${attempt}`,
        completedAt,
        false
      );
    }
    syncSessionRuntimeStatus(node.session_id);
    emit(flowId);
    if (!controller.signal.aborted) await advanceFlowRun(flowId, runId);
  } finally {
    activeExecutions.delete(executionKey);
    completeExecution();
  }
}

export async function advanceFlowRun(flowId: string, runId: string): Promise<void> {
  const key = `${flowId}:${runId}`;
  if (activeAdvances.has(key)) return;
  activeAdvances.add(key);
  try {
    const flow = getFlow(flowId);
    if (!flow) return;
    const run = latestRun(flowId);
    if (run.id !== runId || run.status !== 'running') return;
    const runByNode = new Map(run.node_runs.map((item) => [item.node_id, item]));
    const nodeById = new Map(flow.nodes.map((item) => [item.id, item]));
    const launches: string[] = [];

    for (const node of flow.nodes) {
      const nodeRun = runByNode.get(node.id)!;
      const incoming = flow.edges.filter((edge) => edge.target_node_id === node.id);
      if (!shouldActivateNode(nodeRun, node, incoming, runByNode, nodeById)) continue;

      const nextAttempt = nodeRun.attempt + 1;
      const approval = getDb().prepare(
        `SELECT decision FROM agent_flow_approvals
         WHERE run_id = ? AND node_id = ? AND attempt = ?`
      ).get(runId, node.id, nextAttempt) as { decision: 'approved' | 'rejected' } | undefined;

      if (node.approval_required && !approval) {
        getDb().prepare(
          `UPDATE agent_flow_node_runs SET status = 'waiting_approval'
           WHERE run_id = ? AND node_id = ?`
        ).run(runId, node.id);
        recordFlowLog(
          flowId,
          runId,
          node.id,
          nextAttempt,
          'system',
          `${node.name} is waiting for approval`,
          now(),
          false
        );
      } else if (approval?.decision === 'rejected') {
        const rejectedAt = now();
        getDb().prepare(
          `UPDATE agent_flow_node_runs
           SET status = 'rejected', completed_at = ?
           WHERE run_id = ? AND node_id = ?`
        ).run(rejectedAt, runId, node.id);
        recordFlowLog(
          flowId,
          runId,
          node.id,
          nextAttempt,
          'system',
          `${node.name} was rejected at the approval gate`,
          rejectedAt,
          false
        );
      } else {
        getDb().prepare(
          `UPDATE agent_flow_node_runs SET status = 'ready'
           WHERE run_id = ? AND node_id = ?`
        ).run(runId, node.id);
        launches.push(node.id);
      }
    }

    emit(flowId);
    for (const nodeId of launches) void runNode(flowId, runId, nodeId);
    if (launches.length === 0) updateRunStatus(flowId, runId);
    emit(flowId);
  } finally {
    activeAdvances.delete(key);
  }
}

export function startFlow(flowId: string, goal?: string): AgentFlowRun {
  const flow = getFlow(flowId);
  if (!flow) throw new Error('Flow not found');
  if (flow.nodes.length === 0) throw new Error('Flow has no nodes');
  if (
    flowDeletionLocks.has(flowId) ||
    flow.status === 'running' ||
    flow.status === 'paused' ||
    flow.current_run?.status === 'running' ||
    flow.current_run?.status === 'paused'
  ) {
    throw new Error('Flow is already running or paused');
  }
  const targets = new Set(flow.edges.map((edge) => edge.target_node_id));
  const roots = flow.nodes.filter((node) => !targets.has(node.id));
  if (roots.length === 0) throw new Error('Flow has no root node');
  const reachable = new Set(roots.map((node) => node.id));
  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of flow.edges) {
      if (reachable.has(edge.source_node_id) && !reachable.has(edge.target_node_id)) {
        reachable.add(edge.target_node_id);
        changed = true;
      }
    }
  }
  if (reachable.size !== flow.nodes.length) {
    throw new Error('Every flow node must be reachable from a root node');
  }
  const db = getDb();
  const runId = uuid();
  const runGoal = goal?.trim() || flow.goal;
  const startedAt = now();
  const tab = db.prepare('SELECT name FROM tabs WHERE id = ?').get(flow.tab_id) as
    | { name: string }
    | undefined;
  if (!tab) throw new Error('Flow project not found');
  const sessionSnapshots = new Map(
    flow.nodes.map((node) => {
      const session = getSession(node.session_id);
      if (!session) throw new Error(`Session for node "${node.name}" no longer exists`);
      flowNodeCopilotArgs(node, session, 'Permission policy preflight');
      return [node.id, session] as const;
    })
  );
  const transaction = db.transaction(() => {
    if (flowDeletionLocks.has(flowId)) {
      throw new Error('Flow is being deleted');
    }
    const claimed = db.prepare(
      `UPDATE agent_flows
       SET status = 'running', updated_at = ?
       WHERE id = ?
         AND status NOT IN ('running', 'paused')
         AND NOT EXISTS (
           SELECT 1 FROM agent_flow_runs
           WHERE flow_id = ? AND status IN ('running', 'paused')
         )`
    ).run(startedAt, flowId, flowId);
    if (claimed.changes !== 1) {
      throw new Error('Flow is already running or paused');
    }
    db.prepare(
      `INSERT INTO agent_flow_runs
         (id, flow_id, flow_name, tab_id, tab_name, goal, status, started_at)
       VALUES (?, ?, ?, ?, ?, ?, 'running', ?)`
    ).run(runId, flowId, flow.name, flow.tab_id, tab.name, runGoal, startedAt);
    const insert = db.prepare(
      `INSERT INTO agent_flow_node_runs
         (run_id, node_id, node_name, node_role, node_position,
          session_id, session_name, session_status_snapshot, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
    );
    flow.nodes.forEach((node, index) => {
      const session = sessionSnapshots.get(node.id)!;
      insert.run(
        runId,
        node.id,
        node.name,
        node.role,
        index,
        node.session_id,
        session.name,
        session.status
      );
    });
  });
  transaction();
  pruneOldFlowLogHistory(flowId);
  recordFlowLog(flowId, runId, null, 0, 'system', 'Flow run started', startedAt, false);
  emit(flowId);
  void advanceFlowRun(flowId, runId);
  return latestRun(flowId);
}

export function setFlowPaused(flowId: string, paused: boolean): AgentFlow | null {
  const flow = getFlow(flowId);
  const run = flow?.current_run;
  if (!flow || !run || !['running', 'paused'].includes(run.status)) return null;
  const status = paused ? 'paused' : 'running';
  const db = getDb();
  db.prepare('UPDATE agent_flow_runs SET status = ? WHERE id = ?').run(status, run.id);
  db.prepare('UPDATE agent_flows SET status = ?, updated_at = ? WHERE id = ?')
    .run(status, now(), flowId);
  recordFlowLog(
    flowId,
    run.id,
    null,
    0,
    'system',
    paused ? 'Flow scheduling paused' : 'Flow scheduling resumed',
    now(),
    false
  );
  emit(flowId);
  if (!paused) void advanceFlowRun(flowId, run.id);
  return getFlow(flowId);
}

export function decideFlowApproval(
  flowId: string,
  nodeId: string,
  approved: boolean
): AgentFlow | null {
  const flow = getFlow(flowId);
  const run = flow?.current_run;
  const nodeRun = run?.node_runs.find((item) => item.node_id === nodeId);
  if (!flow || !run || !nodeRun || nodeRun.status !== 'waiting_approval') return null;
  const attempt = nodeRun.attempt + 1;
  const db = getDb();
  db.prepare(
    `INSERT OR REPLACE INTO agent_flow_approvals
       (run_id, node_id, attempt, decision, decided_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(run.id, nodeId, attempt, approved ? 'approved' : 'rejected', now());
  db.prepare(
    `UPDATE agent_flow_node_runs SET status = ?, attempt = ?, completed_at = ?
     WHERE run_id = ? AND node_id = ?`
  ).run(
    approved ? 'ready' : 'rejected',
    approved ? nodeRun.attempt : attempt,
    approved ? null : now(),
    run.id,
    nodeId
  );
  const node = flow.nodes.find((item) => item.id === nodeId);
  recordFlowLog(
    flowId,
    run.id,
    nodeId,
    attempt,
    'system',
    `${node?.name ?? 'Node'} approval ${approved ? 'granted' : 'rejected'}`,
    now(),
    false
  );
  emit(flowId);
  if (approved) void runNode(flowId, run.id, nodeId);
  else void advanceFlowRun(flowId, run.id);
  return getFlow(flowId);
}

export function retryFlowNode(flowId: string, nodeId: string): AgentFlow | null {
  const flow = getFlow(flowId);
  const run = flow?.current_run;
  const node = flow?.nodes.find((item) => item.id === nodeId);
  const nodeRun = run?.node_runs.find((item) => item.node_id === nodeId);
  if (!flow || !run || !node || !nodeRun) return null;
  if (!['failed', 'rejected'].includes(nodeRun.status)) return null;
  if (nodeRun.attempt >= node.max_retries + 1) return null;
  getDb().prepare(
    `UPDATE agent_flow_node_runs
     SET status = 'ready', completed_at = NULL, error = NULL
     WHERE run_id = ? AND node_id = ?`
  ).run(run.id, nodeId);
  getDb().prepare("UPDATE agent_flow_runs SET status = 'running', completed_at = NULL WHERE id = ?")
    .run(run.id);
  getDb().prepare("UPDATE agent_flows SET status = 'running', updated_at = ? WHERE id = ?")
    .run(now(), flowId);
  recordFlowLog(
    flowId,
    run.id,
    nodeId,
    nodeRun.attempt + 1,
    'system',
    `${node.name} queued for retry`,
    now(),
    false
  );
  emit(flowId);
  void runNode(flowId, run.id, nodeId);
  return getFlow(flowId);
}

export function configureFlowRuntime(
  onChange: FlowListener,
  onRunChange: FlowRunListener = () => {}
): void {
  listener = onChange;
  runListener = onRunChange;
}

export function recoverAgentFlows(): void {
  const db = getDb();
  const runs = db.prepare(
    "SELECT id, flow_id FROM agent_flow_runs WHERE status = 'running'"
  ).all() as { id: string; flow_id: string }[];
  for (const run of runs) {
    db.prepare(
      `UPDATE agent_flow_node_runs
       SET status = 'failed', error = 'AI Space restarted while this node was running', completed_at = ?
       WHERE run_id = ? AND status = 'running'`
    ).run(now(), run.id);
    recordFlowLog(
      run.flow_id,
      run.id,
      null,
      0,
      'stderr',
      'AI Space restarted while this run was active',
      now(),
      false
    );
    emit(run.flow_id);
    void advanceFlowRun(run.flow_id, run.id);
  }
}

export function setFlowExecutorForTests(value: FlowExecutor): void {
  executor = value;
}
