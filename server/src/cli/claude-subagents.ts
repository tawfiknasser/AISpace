/**
 * The sub-agents of a Claude conversation, in the same shape as Copilot's.
 *
 * A sub-agent starts with an `Agent` tool call and ends with that call's result
 * or, in the background, with a later notification. Its own steps are in
 * `<conversation id>/subagents/agent-<agent id>.jsonl`; the `.meta.json` next to
 * it names the call that started it, which also links nested sub-agents.
 */
import fs from 'fs';
import { STALE_TURN_MS, findClaudeTranscript, isClaudeConversationOpen, isClaudeTurnRunning } from './claude-history';
import {
  TranscriptTail, claudeBlocks, claudeSubagentFiles, claudeTaskNotification, claudeText, isClaudeAgentTool, parseTranscriptLine,
} from './claude-transcript';
import { taskId, truncate, type Subagent, type SubagentSummary } from './copilot-events';

interface AgentCall {
  toolCallId: string;
  name: string;
  agentType: string | null;
  background: boolean;
  startedAt: string | null;
}

interface AgentEnd {
  failed: boolean;
  at: string | null;
  result: string | null;
}

interface AgentLog {
  tail: TranscriptTail;
  calls: Map<string, AgentCall>;
  ends: Map<string, AgentEnd>;
  /** What this agent handed to its caller; the call's own result then only says that it did. */
  report: string | null;
}

interface AgentMeta {
  toolCallId: string | null;
  agentType: string | null;
}

interface Conversation {
  logs: Map<string, AgentLog>;
  meta: Map<string, AgentMeta>;
}

const MAX_CONVERSATIONS = 100;
const cache = new Map<string, Conversation>();

function label(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function applyLine(log: AgentLog, line: string): void {
  const { calls, ends } = log;
  if (!line.includes('"tool_use"') && !line.includes('"tool_result"') && !line.includes('<task-notification>')) return;
  const entry = parseTranscriptLine(line);
  const content = entry?.message?.content;
  if (!entry || !content) return;
  const at = label(entry.timestamp);
  if (entry.type === 'assistant') {
    for (const { type, id, name, input } of claudeBlocks(content)) {
      if (type !== 'tool_use' || !id) continue;
      if (name === 'SubagentHandback') log.report = truncate(label(input?.message));
      if (!isClaudeAgentTool(name) || calls.has(id)) continue;
      calls.set(id, {
        toolCallId: id, name: label(input?.name) ?? label(input?.description) ?? 'subagent',
        agentType: label(input?.subagent_type), background: input?.run_in_background === true, startedAt: at,
      });
    }
    return;
  }
  if (entry.type !== 'user') return;
  for (const { type, tool_use_id: id, is_error: failed, content: result } of claudeBlocks(content)) {
    const call = type === 'tool_result' && id ? calls.get(id) : undefined;
    if (!call) continue;
    if (entry.toolUseResult?.isAsync === true) call.background = true;
    // Claude puts a note to itself before the text of the result; the agent's own words are kept apart.
    else ends.set(id!, { failed: failed === true, at, result: truncate(claudeText(entry.toolUseResult?.content ?? result) || null) });
  }
  const notification = claudeTaskNotification(claudeText(content));
  if (notification?.toolCallId) {
    const { toolCallId, failed, result, summary } = notification;
    ends.set(toolCallId, { failed, at, result: truncate(result || summary || null) });
  }
}

function readMeta(file: string): AgentMeta | null {
  try {
    const meta = JSON.parse(fs.readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8'));
    return { toolCallId: label(meta?.toolUseId), agentType: label(meta?.agentType) };
  } catch {
    return null;
  }
}

export function getClaudeSubagentSummary(conversationId: string): SubagentSummary {
  const transcript = findClaudeTranscript(conversationId);
  if (!transcript) return { live: false, running: 0, completed: 0, failed: 0, subagents: [] };
  const known = cache.get(conversationId) ?? { logs: new Map<string, AgentLog>(), meta: new Map<string, AgentMeta>() };
  cache.delete(conversationId);
  cache.set(conversationId, known);
  if (cache.size > MAX_CONVERSATIONS) cache.delete(cache.keys().next().value!);

  const files = claudeSubagentFiles(transcript);
  const read = (file: string) => {
    let log = known.logs.get(file);
    if (!log) known.logs.set(file, log = { tail: new TranscriptTail(), calls: new Map(), ends: new Map(), report: null });
    const { tail, calls, ends } = log;
    tail.read(file, (line) => applyLine(log, line), () => { calls.clear(); ends.clear(); log.report = null; });
    return log;
  };
  const byCall = new Map<string, { agentId: string; file: string; agentType: string | null; modifiedMs: number }>();
  const callOf = new Map<string, string>();
  for (const { agentId, file, modifiedMs } of files) {
    const meta = known.meta.get(agentId) ?? readMeta(file);
    if (!meta) continue;
    known.meta.set(agentId, meta);
    if (!meta.toolCallId) continue;
    byCall.set(meta.toolCallId, { agentId, file, agentType: meta.agentType, modifiedMs });
    callOf.set(agentId, meta.toolCallId);
  }
  const logs = [{ owner: null as string | null, log: read(transcript) }, ...files.map(({ agentId, file }) => ({ owner: agentId, log: read(file) }))];
  const ends = new Map(logs.flatMap(({ log }) => [...log.ends]));

  let turn: boolean | undefined;
  const turnRunning = () => turn ??= isClaudeTurnRunning(conversationId);
  const open = isClaudeConversationOpen(conversationId);
  const subagents = logs.flatMap(({ owner, log }) => [...log.calls.values()].map((call): Subagent => {
    const end = ends.get(call.toolCallId);
    const own = byCall.get(call.toolCallId);
    const lastSeenMs = Math.max(own?.modifiedMs ?? 0, Date.parse(call.startedAt ?? '') || 0);
    // Without an end, an agent still runs only while the turn or, in the background, its own file moves on.
    const running = !end && (call.background || owner ? open !== false && Date.now() - lastSeenMs < STALE_TURN_MS : turnRunning());
    const parentCall = owner ? callOf.get(owner) : undefined;
    return {
      id: taskId(conversationId, call.toolCallId), sourceSessionId: conversationId, toolCallId: call.toolCallId,
      name: call.name, agentType: own?.agentType ?? call.agentType ?? 'unknown', mode: call.background ? 'background' : 'sync',
      status: running ? 'running' : end && !end.failed ? 'completed' : 'failed',
      startedAt: call.startedAt, finishedAt: end?.at ?? null, resultPreview: (end && own && known.logs.get(own.file)?.report) || (end?.result ?? null),
      ...(own ? { agentId: own.agentId } : {}),
      lineage: !owner ? { status: 'root', parentId: null, source: 'event' }
        : parentCall ? { status: 'linked', parentId: taskId(conversationId, parentCall), source: 'event', parentToolCallId: parentCall, parentAgentId: owner }
          : { status: 'unknown', parentId: null, source: 'unavailable', parentAgentId: owner, detail: 'Claude did not record which call started the parent agent.' },
    };
  }));
  const count = (status: Subagent['status']) => subagents.filter((agent) => agent.status === status).length;
  return {
    live: open ?? turnRunning(), running: count('running'), completed: count('completed'), failed: count('failed'),
    subagents, rootSessionId: conversationId, lineageWarnings: [],
  };
}
