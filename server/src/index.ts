import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { randomUUID } from 'crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { getDb } from './db/db';
import {
  getAllSessions, getSession, createSession, updateSession,
  deleteSession, assignAgent, unassignAgent, getSessionToken,
  getSessionByToken, syncAgentStatuses, forkSession,
  refreshSessionBranchInfo, clearSessionBranchInfo, markSessionTerminalClosed,
  hasManagedTerminalRuntime, isTerminalStartupGraceActive,
  markSessionTerminalObserved, markSessionTerminalStarted,
  recordSessionTerminalProcess, recordSessionTerminalWindow,
  detachDuplicateTerminalWindowBindings, detachIncompleteMacTerminalLaunches,
  terminateSessionRuntime, sessionAllowedDirs, setSessionAllowedDirs, copilotModelArgs, modelSettingsError,
  isCliLocked,
} from './nodes/sessions/sessions';
import { claudeConversationExists, claudeHistorySignature, isClaudeTurnRunning, readClaudeChatMessages } from './cli/claude-history';
import { cliDefaults } from './cli/cli-defaults';
import { projectFolderNote } from './cli/claude-run';
import { CLAUDE_REMOTE_UNSUPPORTED, CLI_LOCKED, REMOTE_CLI } from './cli/cli-support';
import { cliName, isSessionCli, sessionCli, type SessionCli } from './cli/session-cli';
import { getAllAgents, createAgent, updateAgent, mergeAgents, deleteAgent, isMergeError, getSessionIdsUsingAgent } from './agents/agents';
import {
  getAllContextLinks, createContextLink, deleteContextLink,
  getIncomingLinks, getContainerSources, canAccessCopilotSession,
  getForkHistoryLimit, canSessionsRelate, updateCustomContextLink,
  type ContextLinkType, type ContextLink,
} from './relationships/context';
import {
  getAllContainers, getContainer, createContainer, updateContainer, deleteContainer,
  setSessionContainer, getSessionContainerId, getSharedMemory, setSharedMemory,
  deleteSharedMemory, getAllowedSubagents, setAllowedSubagents,
  isSessionIsolated, getIsolatingContainer, withSubagentPolicy,
  containerSupportsSharedMemory, getContainerSkills, setContainerSkills,
  getSkillsForContainerSession, getSessionIdsUsingContainerSkill,
} from './relationships/containers';
import {
  listCopilotSessions, getCopilotSessionTurns, getCopilotSessionSummary,
  copilotSessionExists, isStoreAvailable, findCopilotSessionIdByCwd,
  getCopilotSessionMaxTurnIndex, getCopilotSessionTurnCount, getCopilotStoreSignature,
} from './cli/copilot-store';
import { reconcileAgentIdentities } from './agents/agent-identity';
import { cleanupSessionWorkspace, purgeWorkspaceTrash, refreshSessionWorkspace, getPrimaryAgentSlug, getWorkspaceDir, type WorkspaceAgent } from './nodes/sessions/session-workspace';
import {
  classifyProcesses,
  buildCloseTerminalScript,
  buildCopilotLaunchArgs,
  buildCopilotLaunchCommand,
  buildClaudeLaunchArgs,
  buildClaudeLaunchCommand,
  claudeModelArgs,
  buildCopilotPermissionArgs,
  interactiveFirstPrompt,
  isCopilotConversationSaved,
  readCopilotPermissionMode,
  buildMacTerminalScript,
  buildStatusScript,
  buildReadTabScript,
  buildTypeLineScript,
  copilotInputHasText,
  copilotInputHolds,
  copilotInputIdle,
  parseTabRead,
  tabRunsCopilot,
  buildWindowsRuntimeIdentityScript,
  buildWindowsStopProcessScript,
  buildWindowsTerminalArgs,
  buildWindowsTerminalFocusArgs,
  buildWindowsProcessStatusScript,
  buildWindowsTerminalRuntimeId,
  parseWindowsRuntimeIdentity,
  resolveLiveStatus,
  cleanTypedText,
} from './nodes/sessions/terminal-status';
import { ensureGuiHelper, execOsascript } from './system/mac-gui';
import { statsRouter } from './system/stats';
import { createMaintenanceRouter } from './system/maintenance';
import { createSystemRouter } from './system/system-admin';
import {
  getCopilotEventLogSignature,
  getLiveSessionProcessId,
  isSessionTurnRunning,
  isSessionLive,
  type SubagentSummary,
} from './cli/copilot-events';
import {
  getAllTabs, createTab, renameTab, moveSessionToTab, moveContainerToTab,
  setTabContext, setTabAgents, getSessionIdsOnTab, getTabForSession, reorderTabs,
  setTabNote, getAllTabFolders, createTabFolder, renameTabFolder,
  setTabFolderCollapsed, deleteTabFolder, reorderTabFolders, setTabFolder, moveTabFolder, setTabOpen, setTabFolderPinned,
  cleanupClosedCopilotProjectTabs, getTab,
  type TabCloseAction,
} from './projects/tabs';
import { closeProjectTab, type ProjectCloseFailureCode } from './db/project-close';
import {
  ProjectTemplateError, copyProject, createProjectFromTemplate, deleteProjectTemplate,
  listProjectTemplates, saveProjectTemplate, type ProjectCloneResult,
} from './projects/project-templates';
import {
  getAllSkills, getSkill, createSkill, updateSkill, deleteSkill,
  setTabSkills, getSkillsForSession, getSessionIdsUsingSkill,
} from './instructions/skills';
import {
  getAllRepos, getRepo, scanRepo, resolveRepoPath, upsertRepo, deleteRepo,
  setTabRepos, getReposForSession, getSessionIdsUsingRepo,
} from './projects/repos';
import type { PermissionMode, SessionWithAgents } from './nodes/sessions/sessions';
import { cardStyleValue } from './nodes/node-style';
import {
  PluginSourceError, addPluginSource, attachPlugin, deletePluginSource, detachPlugin,
  getPluginLibrary, refreshPluginSource, resolveSessionPluginLaunch,
} from './instructions/plugins';
import { createConversationTimelineHandler, readChatMessages } from './cli/conversation-timeline';
import {
  configureScheduledAgents, deleteAgent as deleteScheduledAgent, executeWithCopilot, isAgentRunning, runAgentForMessages, getRunWithAgent, isConversationRunning, scheduledAgentsRouter, spacePromptForAgent, startScheduler,
} from './automation/scheduled-agents';
import {
  agentReleasesRouter, applyReleaseRun, configureReleases, releasePromptForAgent, releasesRouter,
} from './automation/releases';
import {
  sessionReviewsRouter, recoverSessionReviews, cancelSessionReviews, onReviewActivity, listReviewModels,
  captureLatestAnswer, getReview, ReviewError,
} from './reviews/session-reviews';
import { documentsRouter, getDocument, createDocument, saveDocument } from './nodes/documents/documents';
import { startDocumentSources, stopDocumentSource } from './nodes/documents/document-sources';
import { MarkdownFileError } from './nodes/documents/markdown-files';
import { watchConversationSession } from './cli/conversation-watch';
import { readSubagentSummary } from './cli/subagent-summary';
import { createSessionActivityHandler, recordSessionActivity } from './nodes/sessions/session-activity';
import { createSessionUsageHandler } from './nodes/sessions/session-usage';
import { createPatrolHandler, createPatrolSettingsHandlers } from './agents/patrol';
import { getWorktreeForSession } from './relationships/worktrees';
import {
  canCognitionManageNode, canReadCognitionFlow, cognitionRouter, nodePositionBeside, rememberCognitionResource,
} from './agents/cognition';
import {
  agentMessagingRouter, buildWakeArgs, getMessagingState, initMessaging, isListening, isMessageDeliveryRunning, messagingChanged, messagingRouter,
  MAX_MESSAGE_LENGTH, MessagingError, scheduleMessagePump, sendMessage, wakeBlocker, withListenerStart,
  cancelSessionDelivery, chatBlocker, latestChatTurn, runningTurnFor, startChatTurn, validChatPrompt,
} from './teamwork/messaging';
import { agentHubsRouter, forgetSession as forgetHubSession, hubsRouter, initHubs, teamFoldersForSession } from './teamwork/hubs';
import { agentQueuesRouter, forgetQueueSession, initQueues, queuesRouter } from './nodes/queues';
import { agentTriggersRouter, forgetTriggerSession, initTriggers, triggersRouter, webhookRouter } from './nodes/triggers';
import { agentDatabasesRouter, databasesRouter, initDatabases, sweepDatabaseFiles } from './nodes/databases/databases';
import { remoteDatabasesRouter } from './nodes/databases/remote-databases';
import { buildPatternFile, getPatternName, listPatterns, MAX_PATTERN_GOAL, startPattern } from './automation/agentic-patterns';
import { exportSpace, importSpace, listExportChoices, spaceFileName, summarizeSpaceFile, SpaceTransferError } from './projects/space-transfer';
import { agentFunctionsRouter, agentMcpRouter, functionsRouter, initFunctions } from './nodes/functions';
import { agentSourcesRouter, initSources, setSourceSessionsChangedHandler, sourcesForSession, sourcesRouter } from './nodes/sources';
import {
  CAPTAIN_NAME, CaptainError, agentCaptainRouter, askCaptainInPanel, captainSessionId, clearCaptainTurns, configureCaptainRuns,
  ensureCaptain, isCaptainAnswering, listCaptainTurns, recoverCaptainTurns, stopCaptain,
} from './agents/captain';
import { nodeRunBlocker } from './nodes/sessions/worker-readiness';
import { configureTeams, runCheckCommand, spawnTeammateSession, teamsRouter } from './teamwork/teams';
import {
  CODESPACE_CLAIM_TIMEOUT_MS, addCodespace, codespaceView, configureCodespaces, connectCodespace, disconnectCodespace,
  forgetCodespace, isCodespaceMachine, listCodespaces, runInCodespace, stopAllCodespaceLinks, stopCodespace, wakeCodespace,
} from './machines/codespaces';
import { promptTemplatesRouter } from './instructions/prompt-templates';
import {
  InjectorError, createInjector, deleteInjector, injectorMessage, injectorsForSession, listInjectors,
  sessionIdsUsingInjector, setSessionInjectors, setTabInjectors, updateInjector,
} from './instructions/injectors';
import {
  autoFileDocument, createDocFolder, deleteDocFolder, DocFolderError, fileDocuments, gatherSessionDocuments,
  getDocFolder, listDocFolders, takeOutDocument, updateDocFolder,
} from './nodes/documents/doc-folders';
import {
  agentTodosRouter, configureTodos, startTodos, todosRouter, type TodoFireResult, type TodoRow,
} from './automation/todos';
import {
  CustomDefinitionError, getCustomDefinitionTemplates,
  saveCustomDefinitionTemplate, deleteCustomDefinitionTemplate,
} from './relationships/custom-definitions';
import {
  isCopilotSessionId,
  openCopilotSession,
  syncCopilotApp as syncCopilotAppInternal,
  watchCopilotAppChanges,
  type CopilotSyncResult,
} from './cli/copilot-app-sync';
import {
  addFlowEdge, addFlowNode, canSessionAccessFlow, configureFlowRuntime, createFlow,
  decideFlowApproval, deleteFlow, deleteFlowEdge, deleteFlowNode, getFlow,
  getFlowRunDetail, listFlowRuns, listFlows,
  recoverAgentFlows, retryFlowNode, setFlowPaused, startFlow, updateFlow,
  toPublicAgentFlow,
  type FlowNodeRole, type FlowTrigger,
} from './automation/agent-flows';
import {
  getInstructionSources, openInstructionSource,
  type InstructionSourceOpenAction,
} from './instructions/instruction-sources';
import { createSessionStatusSnapshot } from './nodes/sessions/session-status-events';
import {
  buildPairing, configureMachines, createGatewayApp, createMachine, deleteMachine, getMachine,
  hasRemoteJob, hasRemoteTerminal, listMachines, MachineError, openRemoteTerminal, closeRemoteTerminal, REMOTE_NEEDS_UNATTENDED, renameMachine, resetMachineSecret,
  sessionMachineId, setSessionMachine,
} from './machines/machines';
import {
  cancelSignIn, configureRemoteAccess, getConnectToken, getRemoteAccessStatus, getTunnelUrl,
  setRemoteAccessEnabled, startSignIn, stopRemoteAccess,
} from './machines/remote-access';
import { RealtimeSequence } from './system/realtime-state';
import { listGraphEvents, recordGraphEvent, type GraphEvent } from './agents/graph-events';
import { exportSpaceLog, parseSpaceLogQuery, pruneSpaceLog, readSpaceLog } from './projects/space-log';
import { spaceLogRecorder } from './projects/space-log-recorder';
import {
  getDisabledSkills,
  listSessionSkills,
  setSessionSkillEnabled,
  teamSignatures,
  teamsForWorkspace,
} from './instructions/session-skills';
import {
  REALTIME_PROTOCOL,
  createLocalSecurityBoundary,
  loadLocalSecurityConfig,
} from './system/local-security';

const CONTEXT_LINK_TYPES = ['full_history', 'summary', 'boundary', 'worktree', 'custom'] as const;
const PERMISSION_MODES: PermissionMode[] = [
  'ask',
  'assisted',
  'workspace_tools',
  'workspace_tools_network',
  'full_access',
];

function syncCopilotApp(activeCopilotSessionId?: string | null): CopilotSyncResult {
  const result = syncCopilotAppInternal(activeCopilotSessionId);
  const removedTabs = cleanupClosedCopilotProjectTabs();
  if (removedTabs.length === 0) return result;
  return {
    ...result,
    changed: true,
    structuralChanged: true,
  };
}

function isContextLinkType(value: unknown): value is ContextLinkType {
  return typeof value === 'string' && CONTEXT_LINK_TYPES.includes(value as ContextLinkType);
}

function validatePermissionSettings(
  permissionMode: unknown,
  noAskUser: unknown
): string | null {
  if (
    permissionMode !== undefined &&
    !PERMISSION_MODES.includes(permissionMode as PermissionMode)
  ) {
    return 'Unknown permission mode';
  }
  if (noAskUser !== undefined && noAskUser !== 0 && noAskUser !== 1) {
    return 'no_ask_user must be 0 or 1';
  }
  return null;
}

function toWorkspaceAgents(session: SessionWithAgents): WorkspaceAgent[] {
  return session.agents.map(a => ({
    name: a.agent_name,
    description: a.agent_description,
    role: a.role,
    persona: a.agent_persona,
    focus: a.agent_focus,
    style: a.agent_style,
  }));
}

/** Regenerate a session's on-disk instruction files from current state. */
function syncWorkspace(sessionId: string): void {
  const session = getSession(sessionId);
  if (!session || session.kind === 'document') return;

  const containerId = getSessionContainerId(sessionId);
  const container = containerId ? getContainer(containerId) : null;
  const tab = getTabForSession(sessionId);
  const isolated = container?.kind === 'boundary';

  refreshSessionWorkspace(
    sessionId,
    session.name,
    toWorkspaceAgents(session),
    getSessionToken(sessionId),
    {
      containerName:
        container?.name ?? null,
      containerKind: container?.kind ?? null,
      containerDefinition: container?.kind === 'custom' ? container.custom_definition : null,
      customRelationships: getIncomingLinks(sessionId)
        .filter((link) => link.link_type === 'custom')
        .map((link) => ({
          name: link.custom_name,
          definition: link.custom_definition,
          sourceName: link.source_name,
        })),
      allowedSubagents: getAllowedSubagents(sessionId),
      // The project brief is still included: it is context the user authored,
      // not knowledge inherited from another session
      tabName: tab?.name ?? null,
      tabContext: tab?.context ?? null,
      isolated,
      skills: [...new Map([...getSkillsForSession(sessionId), ...getSkillsForContainerSession(sessionId)].map((s) => [s.id, s])).values()].map((s) => ({
        name: s.name,
        description: s.description,
        content: s.content,
      })),
      repos: getReposForSession(sessionId).map((r) => ({
        name: r.name,
        path: r.repo_path,
        remoteUrl: r.remote_url,
        baseContext: r.base_context,
      })),
      sources: sourcesForSession(sessionId).map((source) => ({
        name: source.name,
        kind: source.kind,
        provider: source.provider,
        url: source.url,
        notes: source.notes,
      })),
      worktree: getWorktreeForSession(sessionId),
      teams: teamsForWorkspace(sessionId),
      disabledSkills: getDisabledSkills(sessionId),
      captain: session.captain === true,
      injectors: injectorsForSession(sessionId),
      cli: sessionCli(session),
    }
  );
}

async function refreshAndBroadcastSessionBranch(sessionId: string): Promise<void> {
  try {
    const result = await refreshSessionBranchInfo(sessionId);
    if (result.changed && result.session) {
      broadcast({ type: 'session:updated', session: result.session });
    }
  } catch (err: any) {
    console.error('[branch] Could not refresh session branch:', err?.message ?? err);
  }
}

async function refreshAndBroadcastSessionBranches(sessionIds?: string[]): Promise<void> {
  const ids = sessionIds ?? getAllSessions().map((session) => session.id);
  for (const id of ids) {
    await refreshAndBroadcastSessionBranch(id);
  }
}

/**
 * Resolve conversation context shared with a session through incoming links.
 * Unresolvable Copilot ids are reported explicitly rather than returned as empty.
 */
function resolveLinkedContext(sessionId: string) {
  const storeAvailable = isStoreAvailable();
  const sources = [...getIncomingLinks(sessionId), ...getContainerSources(sessionId)];

  return sources.map((link) => {
    const via = link.container_id ? 'container' : 'link';
    const base = {
      source_session_id: link.source_session_id,
      source_name: link.source_name,
      custom_name: link.custom_name,
      custom_definition: link.custom_definition,
      type: link.link_type,
      via,
    };

    if (link.source_kind === 'document') {
      const document = getDocument(link.source_session_id);
      if (link.link_type === 'full_history') {
        return { ...base, document: { name: document.name, content: document.content, version: document.version }, truncated: false };
      }
      return {
        ...base, summary: document.content.slice(0, 2000), truncated: document.content.length > 2000,
        truncation_reason: 'This relationship shares a Markdown preview, not the complete document. Use History for the full text.',
      };
    }
    if (!link.copilot_session_id) {
      return { ...base, data: null, error: 'not_linked', note: 'Source session has no conversation yet' };
    }
    if (!copilotSessionExists(link.copilot_session_id)) {
      const machineId = sessionMachineId(link.source_session_id);
      if (machineId) {
        const machine = getMachine(machineId)?.name ?? 'another machine';
        return {
          ...base, copilot_session_id: link.copilot_session_id, data: null, error: 'remote_history_not_synced',
          note: `This session runs on "${machine}". Its conversation reaches AI Space only after it has run there ` +
            'and the runner on that machine (version 3 or newer) is connected. If the runner is older, use Connect again in Machines.',
        };
      }
      if (!storeAvailable) {
        return { ...base, copilot_session_id: link.copilot_session_id, data: null, error: 'store_unavailable', note: 'The conversation history is not readable' };
      }
      return { ...base, copilot_session_id: link.copilot_session_id, data: null, error: 'unknown_copilot_session', note: `Conversation ${link.copilot_session_id} no longer exists` };
    }

    if (link.link_type === 'full_history') {
      const forkOrigin = link.is_fork_origin === 1;
      const limit = forkOrigin ? 500 : 100;
      const turns = getCopilotSessionTurns(
        link.copilot_session_id,
        limit,
        link.max_turn_index,
        forkOrigin
      );
      const totalTurns = getCopilotSessionTurnCount(
        link.copilot_session_id,
        link.max_turn_index
      );
      const truncated = totalTurns > turns.length;
      return {
        ...base,
        copilot_session_id: link.copilot_session_id,
        turns,
        turn_count: turns.length,
        total_turn_count: totalTurns,
        truncated,
        truncation_reason: truncated
          ? `${forkOrigin ? 'Latest' : 'First'} ${turns.length.toLocaleString()} of ${totalTurns.toLocaleString()} turns are included by this history window.`
          : null,
      };
    }

    return {
      ...base,
      copilot_session_id: link.copilot_session_id,
      summary: getCopilotSessionSummary(link.copilot_session_id),
      truncated: false,
      truncation_reason: link.link_type === 'summary' || link.link_type === 'custom'
        ? 'This relationship intentionally shares a summary instead of the full transcript.'
        : null,
    };
  });
}

const app = express();
const server = http.createServer(app);
const localSecurityConfig = loadLocalSecurityConfig();
const localSecurity = createLocalSecurityBoundary(localSecurityConfig);

app.disable('x-powered-by');
app.use(localSecurity.securityHeaders);
app.get('/api/local-capability', localSecurity.bootstrap);
app.use(localSecurity.requireControlPlane);
// A space file can carry database copies, so its import route reads a larger body itself.
const SPACE_IMPORT_PATHS = new Set(['/api/tabs/import', '/api/tabs/import/preview']);
const defaultJson = express.json();
app.use((req, res, next) => (SPACE_IMPORT_PATHS.has(req.path) ? next() : defaultJson(req, res, next)));
app.use(spaceLogRecorder((tabId) => broadcast({ type: 'space-log:changed', tabId })));
// From the source tree (src/) or the build (dist/); an installed `aispace` runs from any folder.
app.use(express.static(path.resolve(__dirname, '../../client/dist')));
app.use(statsRouter);
app.use(createMaintenanceRouter());
app.use(createSystemRouter());

// Initialize DB
const db = getDb();
const realtimeSequence = new RealtimeSequence();
const clients = new Set<WebSocket>();
const clientLiveness = new WeakMap<WebSocket, boolean>();
const eventClients = new Set<express.Response>();
const pendingTimelineInvalidations = new Set<string>();
const pendingContextInvalidations = new Set<string>();
let invalidationFlushTimer: NodeJS.Timeout | null = null;
const subagentSignatures = new Map<string, string>();
const subagentSnapshots = new Map<string, ReturnType<typeof withSubagentPolicy>>();
const copilotActivitySignatures = new Map<string, string>();

function readSessionSubagents(session: SessionWithAgents) {
  let summary: SubagentSummary = { live: false, running: 0, completed: 0, failed: 0, subagents: [] };
  try {
    summary = readSubagentSummary(session);
  } catch {
    // A partially written external event log must not break state hydration.
  }
  return withSubagentPolicy(session.id, summary);
}

function cacheSessionSubagents(session: SessionWithAgents) {
  const summary = readSessionSubagents(session);
  subagentSnapshots.set(session.id, summary);
  subagentSignatures.set(session.id, JSON.stringify(summary));
  if (session.copilot_session_id) {
    copilotActivitySignatures.set(
      session.id,
      getCopilotEventLogSignature(session.copilot_session_id)
    );
  } else {
    copilotActivitySignatures.delete(session.id);
  }
  return summary;
}

function redactAbsoluteLocation(value: string): string {
  if (path.isAbsolute(value)) return path.basename(value);
  if (path.win32.isAbsolute(value)) return path.win32.basename(value);
  return value;
}

function toRealtimeSession<T extends SessionWithAgents>(session: T): T {
  return { ...session, branch_repo_path: null };
}

function toRealtimePayload(data: any): any {
  if (
    (data?.type === 'session:created' || data?.type === 'session:updated') &&
    data.session
  ) {
    return { ...data, session: toRealtimeSession(data.session) };
  }
  if (data?.type === 'flow:updated' && data.flow) {
    return { ...data, flow: toPublicAgentFlow(data.flow) };
  }
  return data;
}

function createRealtimeSnapshot() {
  const sessions = getAllSessions().filter((session) => !session.scheduled_agent_id).map(toRealtimeSession);
  const subagents = Object.fromEntries(
    sessions.map((session) => [session.id, readSessionSubagents(session)])
  );
  return realtimeSequence.snapshot({
    type: 'state:snapshot',
    state: {
      sessions,
      agents: getAllAgents(),
      contextLinks: getAllContextLinks(),
      customDefinitions: getCustomDefinitionTemplates(),
      containers: getAllContainers(),
      tabs: getAllTabs().map((tab) => ({ ...tab, copilot_project_path: null })),
      skills: getAllSkills(),
      repos: getAllRepos().map((repo) => ({
        ...repo,
        repo_path: redactAbsoluteLocation(repo.repo_path),
      })),
      projectTemplates: listProjectTemplates(),
      flows: listFlows().map(toPublicAgentFlow),
      subagents,
      messaging: getMessagingState(),
      machines: listMachines(),
    },
  });
}

function sendServerEvent(res: express.Response, data: unknown): void {
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function broadcastMemoryUpdated(containerId: string): void {
  const row = db.prepare(
    'SELECT COUNT(*) AS count FROM shared_memory WHERE container_id = ?'
  ).get(containerId) as { count: number };
  broadcast({
    type: 'memory:updated',
    containerId,
    count: row.count,
  });
}

const initialCopilotSync = syncCopilotApp();
if (initialCopilotSync.available) {
  console.log(
    `[copilot-app] Synced ${initialCopilotSync.projects} project(s) and ${initialCopilotSync.chats} chat(s)`
  );
}

function broadcastCopilotSync(result: CopilotSyncResult): void {
  if (!result.changed) return;

  if (result.structuralChanged) {
    const sessionIds = getAllSessions().map((session) => session.id);
    for (const sessionId of sessionIds) {
      try {
        syncWorkspace(sessionId);
      } catch (error) {
        console.error(`[copilot-app] Could not refresh workspace ${sessionId}:`, error);
      }
    }
    broadcast({ type: 'copilot:sync' });
    broadcastSessionContextChanged(sessionIds);
    void refreshAndBroadcastSessionBranches(sessionIds);
  }

  for (const sessionId of result.statusChangedSessionIds) {
    const session = getSession(sessionId);
    if (session) broadcast({ type: 'session:updated', session });
  }
}

function reconcileCopilotApp(): void {
  try {
    broadcastCopilotSync(syncCopilotApp());
  } catch (err: any) {
    console.error('[copilot-app] Sync failed:', err?.message ?? err);
  }
}

// Track Terminal.app windows. Durable launch generation prevents stale polls
// from mutating a later relaunch of the same session.
const terminalWindows = new Map<
  string,
  { windowId: number; tabId: number; generation: number }
>();
const terminalPollsInFlight = new Set<string>();

// Suppresses repeated identical poll-failure logs every 3s
let pollErrorLogged = false;

function runPowerShell(script: string, timeout = 10_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const { execFile } = require('child_process');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout, windowsHide: true },
      (error: Error | null, stdout: string) => {
        if (error) reject(error);
        else resolve(stdout);
      }
    );
  });
}

async function probeWindowsRuntimeIdentity(
  session: SessionWithAgents
): Promise<{ processId: number; startedAt: string } | null> {
  if (!session.terminal_runtime_id) return null;
  const output = await runPowerShell(
    buildWindowsRuntimeIdentityScript(session.terminal_runtime_id),
    3_000
  );
  const identity = parseWindowsRuntimeIdentity(output);
  if (identity) {
    recordSessionTerminalProcess(
      session.id,
      session.terminal_launch_generation,
      identity
    );
  }
  return identity;
}

async function waitForWindowsRuntimeIdentity(
  session: SessionWithAgents
): Promise<{ processId: number; startedAt: string } | null> {
  for (let attempt = 0; attempt < 12; attempt++) {
    const current = getSession(session.id);
    if (
      !current ||
      current.terminal_launch_generation !== session.terminal_launch_generation ||
      !hasManagedTerminalRuntime(current)
    ) {
      return null;
    }
    const identity = await probeWindowsRuntimeIdentity(current);
    if (identity) return identity;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return null;
}

async function stopManagedTerminal(session: SessionWithAgents): Promise<void> {
  if (process.platform === 'darwin') {
    const windowId = session.terminal_window_id;
    if (windowId === null) {
      throw new Error('The tracked Terminal.app window identity is unavailable.');
    }

    const script = buildCloseTerminalScript(windowId);
    await new Promise<void>((resolve, reject) => {
      const { execFile } = require('child_process');
      execOsascript(
        ['-e', script],
        { timeout: 10_000 },
        (error: Error | null, stdout: string) => {
          if (error) {
            reject(error);
            return;
          }
          const outcome = stdout.trim();
          if (outcome !== 'closed' && outcome !== 'already_closed') {
            reject(new Error(`Terminal returned an unexpected result: ${outcome || 'empty response'}`));
            return;
          }
          terminalWindows.delete(session.id);
          resolve();
        }
      );
    });
    return;
  }

  if (process.platform === 'win32') {
    let identity =
      session.terminal_process_id && session.terminal_process_started_at
        ? {
            processId: session.terminal_process_id,
            startedAt: session.terminal_process_started_at,
          }
        : await waitForWindowsRuntimeIdentity(session);
    if (!identity) {
      throw new Error(
        'The exact Windows runtime process identity is not available yet. ' +
        'Wait a few seconds for startup discovery and retry termination.'
      );
    }

    let outcome = (
      await runPowerShell(
        buildWindowsStopProcessScript(identity.processId, identity.startedAt)
      )
    ).trim();
    if (outcome === 'identity_mismatch') {
      const current = getSession(session.id);
      identity = current ? await probeWindowsRuntimeIdentity(current) : null;
      if (!identity) {
        outcome = 'already_closed';
      } else {
        outcome = (
          await runPowerShell(
            buildWindowsStopProcessScript(identity.processId, identity.startedAt)
          )
        ).trim();
      }
    }
    if (outcome !== 'stopped' && outcome !== 'already_closed') {
      throw new Error(
        outcome === 'identity_mismatch'
          ? 'The tracked Windows process identity changed; refusing to terminate another process.'
          : `Windows returned an unexpected termination result: ${outcome || 'empty response'}`
      );
    }
    return;
  }

  throw new Error('Managed terminal shutdown is not supported on this platform.');
}

// Restore terminal window tracking from DB on startup
if (process.platform === 'darwin') {
  for (const sessionId of detachIncompleteMacTerminalLaunches()) {
    console.warn(`[terminal] Detached incomplete launch for session ${sessionId}`);
  }
  for (const duplicate of detachDuplicateTerminalWindowBindings()) {
    console.warn(
      `[terminal] Detached ambiguous window ${duplicate.windowId} from sessions: `
      + duplicate.sessionIds.join(', ')
    );
  }

  const rows = db.prepare(
    `SELECT id, terminal_window_id, terminal_launch_generation
     FROM sessions
     WHERE terminal_window_id IS NOT NULL
       AND terminal_runtime_state != 'inactive'`
  ).all() as {
    id: string;
    terminal_window_id: number;
    terminal_launch_generation: number;
  }[];
  for (const row of rows) {
    terminalWindows.set(row.id, {
      windowId: row.terminal_window_id,
      tabId: 1,
      generation: row.terminal_launch_generation,
    });
  }
  if (rows.length > 0) {
    console.log(`[terminal] Restored tracking for ${rows.length} terminal window(s)`);
  }
}

// --- REST API ---

app.get('/api/realtime-snapshot', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(createRealtimeSnapshot());
});

app.get('/api/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  eventClients.add(res);
  const snapshot = createRealtimeSnapshot();
  sendServerEvent(res, createSessionStatusSnapshot(snapshot.state.sessions));
  sendServerEvent(res, snapshot);
  req.on('close', () => eventClients.delete(res));
});

app.get('/api/cli-defaults', (_req, res) => {
  const { cli, claudeModel } = cliDefaults();
  res.json({ cli, claudeModel });
});

// Sessions
app.get('/api/sessions', (_req, res) => {
  // Scheduled agents' identities are shown as the agents' cards.
  res.json(getAllSessions().filter((session) => !session.scheduled_agent_id));
});

app.post('/api/sessions', (req, res) => {
  const { name, posX, posY, tabId, permission_mode, no_ask_user, machine_id, cli } = req.body;
  if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
    return res.status(400).json({ error: 'name must be a non-empty string' });
  }
  if (cli !== undefined && !isSessionCli(cli)) {
    return res.status(400).json({ error: 'cli must be "copilot" or "claude"' });
  }
  if (cli === 'claude' && typeof machine_id === 'string') {
    return res.status(400).json({ error: CLAUDE_REMOTE_UNSUPPORTED });
  }
  const permissionError = validatePermissionSettings(permission_mode, no_ask_user);
  if (permissionError) return res.status(400).json({ error: permissionError });
  if (machine_id !== undefined && machine_id !== null && typeof machine_id !== 'string') {
    return res.status(400).json({ error: 'machine_id must be a machine id or null' });
  }
  if (typeof machine_id === 'string' && !getMachine(machine_id)) {
    return res.status(404).json({ error: 'Machine not found.' });
  }
  if (typeof machine_id === 'string' && (permission_mode ?? 'ask') === 'ask') {
    return res.status(400).json({ error: REMOTE_NEEDS_UNATTENDED });
  }

  let session = createSession({
    name: name?.trim() || `Session ${Date.now()}`,
    posX,
    posY,
    tabId,
    permissionMode: permission_mode,
    noAskUser: no_ask_user === 1,
    // Claude Code runs on this computer only, so a remote session never gets it by default.
    cli: cli ?? (typeof machine_id === 'string' ? REMOTE_CLI : undefined),
  });
  if (typeof machine_id === 'string') {
    setSessionMachine(session.id, machine_id);
    session = getSession(session.id) ?? session;
  }
  // Generate the workspace immediately so the session's token exists from the
  // start, rather than only once an agent, link, or terminal touches it
  syncWorkspace(session.id);
  broadcast({ type: 'session:created', session });
  void refreshAndBroadcastSessionBranch(session.id);
  broadcast({ type: 'tabs:changed' });
  res.status(201).json(session);
});

app.use('/api/documents', documentsRouter((session, created) => {
  broadcast({ type: created ? 'session:created' : 'session:updated', session });
  broadcast({ type: 'tabs:changed' });
  broadcastSessionContextChanged(contextConsumersFor([session.id]));
}));

app.use('/api/sessions/:id', (req, res, next) => {
  if (getSession(req.params.id)?.kind !== 'document') return next();
  const allowed = /^\/(?:reviews(?:\/|$)|linked-context$|container$|tab$|export-document$|patrol$)/.test(req.path) || req.path === '/';
  if (!allowed) return res.status(409).json({ error: 'Markdown documents do not have a CLI runtime, agents, or Copilot App chat.' });
  if (req.path === '/' && req.method === 'PATCH'
    && Object.keys(req.body).some((key) => !['name', 'position_x', 'position_y', 'card_size', 'card_color'].includes(key))) {
    return res.status(400).json({ error: 'Only document name, map position and card look can be changed here.' });
  }
  next();
});

app.get('/api/sessions/:id/context-blocks', createConversationTimelineHandler(getSession));
app.get('/api/review-models', async (req, res, next) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const cli = req.query.cli === undefined ? cliDefaults().cli : req.query.cli;
    if (!isSessionCli(cli)) return res.status(400).json({ error: 'cli must be "copilot" or "claude"' });
    res.json({ cli, models: await listReviewModels(cli) });
  } catch (error) { next(error); }
});

app.post('/api/sessions/:id/export-document', async (req, res, next) => {
  try {
    const session = getSession(req.params.id);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    const { reviewId, roundId, name } = req.body ?? {};
    if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 200)) {
      return res.status(400).json({ error: 'A document name needs 1-200 characters.' });
    }
    let content: string;
    if (reviewId !== undefined || roundId !== undefined) {
      if (typeof reviewId !== 'string' || typeof roundId !== 'string') {
        return res.status(400).json({ error: 'reviewId and roundId must both be provided' });
      }
      const round = getReview(session.id, reviewId).rounds.find((candidate) => candidate.id === roundId);
      if (!round) return res.status(404).json({ error: 'Review round not found' });
      content = round.content;
    } else {
      bindOldSession(session.id);
      content = (await captureLatestAnswer(session.id)).content;
    }
    const document = createDocument({
      name: name?.trim() || `${session.name} · answer`, content, tabId: session.tab_id ?? undefined,
      ...nodePositionBeside(session, 'document'),
    });
    // The new document receives this session's context, so its reviews know where it came from.
    const attached = attachNewNode(session.id, document.session_id, session.id, document.session_id, 'summary');
    if (autoFileDocument(session.id, document.session_id)) messagingChanged();
    res.status(201).json(attached);
  } catch (error) { next(error); }
});

app.post('/api/documents/:id/new-session', (req, res, next) => {
  try {
    const document = getSession(req.params.id);
    if (document?.kind !== 'document') return res.status(404).json({ error: 'Markdown document not found' });
    const name = req.body?.name;
    if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 200)) {
      return res.status(400).json({ error: 'A session name needs 1-200 characters.' });
    }
    const session = createSession({
      name: name?.trim() || `${document.name} · session`, tabId: document.tab_id ?? undefined,
      ...nodePositionBeside(document),
    });
    // A History relationship shares the complete Markdown with the new session.
    const result = attachNewNode(document.id, session.id, document.id, session.id, 'full_history');
    void refreshAndBroadcastSessionBranch(session.id);
    res.status(201).json(result);
  } catch (error) { next(error); }
});

app.use('/api/sessions/:id/reviews', sessionReviewsRouter(undefined, bindOldSession, (sessionId) => {
  const session = getSession(sessionId);
  if (!session) return '';
  const outgoing = getAllContextLinks()
    .filter((link) => link.source_session_id === sessionId && link.link_type !== 'boundary'
      && canSessionsRelate(link.source_session_id, link.target_session_id))
    .map((link) => ({
      target_name: getSession(link.target_session_id)?.name ?? 'Unknown node',
      target_kind: getSession(link.target_session_id)?.kind ?? 'session',
      type: link.link_type,
      ...(link.custom_name ? { custom_name: link.custom_name } : {}),
    }));
  return JSON.stringify({
    reviewed_node: { name: session.name, kind: session.kind ?? 'session' },
    project_brief: getTabForSession(sessionId)?.context ?? '',
    incoming_relationships: resolveLinkedContext(sessionId),
    outgoing_relationships: {
      note: 'This node shares its own context with these nodes. Only their names and relationship types are listed; their content is not granted.',
      targets: outgoing,
    },
  });
}, (sessionId) => {
  const session = getSession(sessionId);
  if (session) broadcast({ type: 'session:updated', session });
  broadcastSessionContextChanged(contextConsumersFor([sessionId]));
}));

app.get('/api/sessions/:id/activity', createSessionActivityHandler(getSession));
app.get('/api/sessions/:id/usage', createSessionUsageHandler(getSession));
app.get('/api/sessions/:id/patrol', createPatrolHandler(getSession));
const patrolSettings = createPatrolSettingsHandlers();
app.get('/api/tabs/:id/patrol-settings', patrolSettings.get);
app.put('/api/tabs/:id/patrol-settings', patrolSettings.put);

app.get('/api/sessions/:id/instruction-sources', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  syncWorkspace(req.params.id);
  res.json(getInstructionSources(req.params.id));
});

app.post('/api/sessions/:id/instruction-sources/open', async (req, res, next) => {
  try {
    const session = getSession(req.params.id);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (typeof req.body?.sourceId !== 'string' || !req.body.sourceId) {
      return res.status(400).json({ error: 'sourceId is required' });
    }
    if (req.body?.action !== 'file' && req.body?.action !== 'folder') {
      return res.status(400).json({ error: 'action must be "file" or "folder"' });
    }
    await openInstructionSource(
      req.params.id,
      req.body.sourceId,
      req.body.action as InstructionSourceOpenAction
    );
    res.json({ ok: true, action: req.body.action });
  } catch (err) {
    console.error(
      '[instruction-sources] Could not open source:',
      err instanceof Error ? err.message : err
    );
    if (!res.headersSent) {
      res.status(422).json({ error: 'Could not open instruction source' });
      return;
    }
    next(err);
  }
});

app.post('/api/sessions/:id/fork', (req, res) => {
  const source = getSession(req.params.id);
  if (!source) return res.status(404).json({ error: 'Session not found' });
  const requestedCutoff = req.body?.maxTurnIndex;
  if (
    requestedCutoff !== undefined &&
    (!Number.isInteger(requestedCutoff) || requestedCutoff < -1)
  ) {
    return res.status(400).json({ error: 'maxTurnIndex must be an integer of -1 or greater' });
  }
  if (requestedCutoff !== undefined && !source.copilot_session_id) {
    return res.status(409).json({ error: 'Session has no conversation history to fork from' });
  }
  if (requestedCutoff !== undefined && isSessionIsolated(source.id)) {
    return res.status(409).json({
      error: 'Boundary sessions cannot fork from earlier session history',
    });
  }
  const latestTurn = source.copilot_session_id
    ? getCopilotSessionMaxTurnIndex(source.copilot_session_id) ?? -1
    : null;
  if (requestedCutoff !== undefined && requestedCutoff > (latestTurn ?? -1)) {
    return res.status(400).json({ error: 'maxTurnIndex is beyond the current conversation' });
  }
  const result = forkSession(req.params.id, {
    sourceCopilotSessionId: source.copilot_session_id,
    sourceMaxTurnIndex: requestedCutoff ?? latestTurn,
  });
  if (!result) return res.status(404).json({ error: 'Session not found' });

  const affectedContextSessions = workspaceContextConsumersFor([
    result.session.id,
    ...result.affectedTargetIds,
  ]);
  for (const sessionId of affectedContextSessions) syncWorkspace(sessionId);

  broadcast({ type: 'session:created', session: result.session });
  for (const link of result.links) {
    broadcast({ type: 'link:created', link });
  }
  broadcast({ type: 'tabs:changed' });
  if (result.session.container_id) broadcast({ type: 'containers:changed' });
  broadcastSessionContextChanged(affectedContextSessions);

  res.status(201).json({
    session: result.session,
    links: result.links,
    inheritedSourceHistory: result.inheritedSourceHistory,
  });
});

/**
 * Keep an open terminal's title in step with the session name.
 *
 * The title is what makes a window findable in the Dock and the window switcher,
 * so a rename that only changed the canvas would leave the two disagreeing
 * exactly when a name is being corrected to something more followable.
 */
function retitleTerminal(sessionId: string, name: string): void {
  if (process.platform !== 'darwin') return;

  const tracked = terminalWindows.get(sessionId);
  if (!tracked) return;

  const { execFile } = require('child_process');
  const safe = name.replace(/["\\]/g, '');
  const script = [
    'tell application "Terminal"',
    '  try',
    `    set custom title of tab 1 of window id ${tracked.windowId} to "${safe}"`,
    '  end try',
    'end tell',
  ].join('\n');

  execOsascript(['-e', script], (err: any) => {
    if (err) console.error('[terminal] Could not retitle window:', err.message);
  });
}

app.patch('/api/sessions/:id', (req, res) => {
  const previous = getSession(req.params.id);
  if (!previous) return res.status(404).json({ error: 'Not found' });

  if (req.body.name !== undefined) {
    if (typeof req.body.name !== 'string' || !req.body.name.trim()) {
      return res.status(400).json({ error: 'name must be a non-empty string' });
    }
    req.body.name = req.body.name.trim();
  }
  if (
    req.body.active_permission_mode !== undefined ||
    req.body.active_no_ask_user !== undefined
  ) {
    return res.status(400).json({
      error: 'Active permission settings are managed by terminal launch state',
    });
  }
  const permissionUpdateRequested =
    req.body.permission_mode !== undefined ||
    req.body.no_ask_user !== undefined;
  if (permissionUpdateRequested && previous.copilot_app_managed === 1) {
    return res.status(409).json({
      error: 'Permissions are externally managed',
      detail:
        'This session is managed by GitHub Copilot. Change its permissions in Copilot; ' +
        'AI Space cannot enforce permission edits for this mirrored session.',
    });
  }
  const permissionError = validatePermissionSettings(
    req.body.permission_mode,
    req.body.no_ask_user
  );
  if (permissionError) return res.status(400).json({ error: permissionError });
  if (req.body.model !== undefined || req.body.reasoning_effort !== undefined) {
    if (previous.copilot_app_managed === 1) {
      return res.status(409).json({ error: 'This session is managed by GitHub Copilot. Change its model in Copilot.' });
    }
    const modelError = modelSettingsError(req.body.model, req.body.reasoning_effort);
    if (modelError) return res.status(400).json({ error: modelError });
  }

  if (req.body.cli !== undefined) {
    if (!isSessionCli(req.body.cli)) return res.status(400).json({ error: 'cli must be "copilot" or "claude"' });
    if (req.body.cli !== sessionCli(previous)) {
      if (previous.kind === 'document' || previous.copilot_app_managed === 1) {
        return res.status(409).json({ error: 'This node does not run a CLI you can change.' });
      }
      if (isCliLocked(previous)) return res.status(409).json({ error: CLI_LOCKED });
      if (hasManagedTerminalRuntime(previous)) {
        return res.status(409).json({ error: 'Close this session\'s terminal before changing its CLI.' });
      }
      // Its first background turn saves the conversation id when it ends, and that id belongs to the old CLI.
      if (isMessageDeliveryRunning(previous.id) || isCaptainAnswering(previous.id)) {
        return res.status(409).json({ error: 'Wait for this session to finish its background turn before changing its CLI.' });
      }
      const machine = req.body.machine_id === undefined ? previous.machine_id : req.body.machine_id;
      if (req.body.cli === 'claude' && machine) return res.status(400).json({ error: CLAUDE_REMOTE_UNSUPPORTED });
      // An id Claude never used must not carry over to the other CLI.
      if (previous.copilot_session_id) req.body.copilot_session_id = null;
      // Each CLI has its own models and efforts, so a choice made for the other one is dropped.
      req.body.model ??= null;
      req.body.reasoning_effort ??= null;
    }
  }

  if (req.body.notifications_muted !== undefined) {
    const muted = req.body.notifications_muted;
    if (muted !== true && muted !== false && muted !== 0 && muted !== 1) {
      return res.status(400).json({ error: 'notifications_muted must be true or false' });
    }
    req.body.notifications_muted = muted ? 1 : 0;
  }

  for (const field of ['card_size', 'card_color'] as const) {
    if (req.body[field] === undefined) continue;
    const result = cardStyleValue(field, req.body[field]);
    if ('error' in result) return res.status(400).json({ error: result.error });
    req.body[field] = result.value;
  }

  if (req.body.permission_mode === 'ask' && (req.body.machine_id === undefined ? previous.machine_id : req.body.machine_id)) {
    return res.status(400).json({ error: REMOTE_NEEDS_UNATTENDED });
  }

  if (req.body.machine_id !== undefined) {
    const machineId = req.body.machine_id;
    if (machineId !== null && typeof machineId !== 'string') {
      return res.status(400).json({ error: 'machine_id must be a machine id or null' });
    }
    if (machineId !== (previous.machine_id ?? null)) {
      if (previous.kind === 'document') return res.status(400).json({ error: 'Documents do not run on machines' });
      if (machineId && (req.body.cli ?? sessionCli(previous)) === 'claude') {
        return res.status(400).json({ error: CLAUDE_REMOTE_UNSUPPORTED });
      }
      if (previous.copilot_app_managed === 1) {
        return res.status(409).json({ error: 'Copilot App sessions run on this computer only' });
      }
      if (hasManagedTerminalRuntime(previous) || hasRemoteJob(previous.id) || isMessageDeliveryRunning(previous.id)) {
        return res.status(409).json({
          error: 'This session is running',
          detail: 'Wait for it to finish (or close its terminal) before moving it to another machine.',
        });
      }
      try {
        setSessionMachine(previous.id, machineId, req.body.permission_mode);
      } catch (error) {
        if (error instanceof MachineError) return res.status(error.status).json({ error: error.message });
        throw error;
      }
    }
  }

  const session = updateSession(req.params.id, req.body);
  if (!session) return res.status(404).json({ error: 'Not found' });

  if (req.body.name !== undefined && req.body.name !== previous.name) {
    const affected = workspaceContextConsumersFor([req.params.id]);
    for (const sessionId of affected) syncWorkspace(sessionId);
    retitleTerminal(req.params.id, session.name);
    broadcastSessionContextChanged(affected);
  } else if (permissionUpdateRequested) {
    broadcastSessionContextChanged([req.params.id]);
  }
  // Each CLI reads its own instruction files.
  if (req.body.cli !== undefined && req.body.cli !== sessionCli(previous)) syncWorkspace(req.params.id);

  broadcast({ type: 'session:updated', session });
  res.json(session);
});

app.delete('/api/sessions/:id', async (req, res, next) => {
  try {
    const deletingSession = getSession(req.params.id);
    const removedLinks = getAllContextLinks().filter(
      (link) =>
        link.source_session_id === req.params.id ||
        link.target_session_id === req.params.id
    );
    const affectedContextSessions = new Set(contextConsumersFor([req.params.id]));
    for (const link of removedLinks) {
      if (link.link_type !== 'worktree') continue;
      for (const id of getWorktreeForSession(link.source_session_id).groupSessionIds) {
        affectedContextSessions.add(id);
      }
      for (const id of getWorktreeForSession(link.target_session_id).groupSessionIds) {
        affectedContextSessions.add(id);
      }
    }
    const affectedFlowIds = listFlows()
      .filter((flow) => flow.nodes.some((node) => node.session_id === req.params.id))
      .map((flow) => flow.id);
    const termination = await terminateSessionRuntime(req.params.id, stopManagedTerminal);
    if (!termination.ok) {
      const status = termination.error === 'not_found' ? 404 : 409;
      return res.status(status).json({
        error: termination.error === 'not_found' ? 'Not found' : 'Could not terminate session',
        code: termination.error,
        detail: termination.detail,
      });
    }

    terminalWindows.delete(req.params.id);
    clearSessionBranchInfo(req.params.id);
    subagentSignatures.delete(req.params.id);
    subagentSnapshots.delete(req.params.id);
    copilotActivitySignatures.delete(req.params.id);
    let ok: boolean;
    try {
      cancelSessionReviews(req.params.id);
      stopDocumentSource(req.params.id);
      ok = deleteSession(req.params.id);
    } catch (error) {
      return res.status(500).json({
        error: 'Could not remove terminated session',
        code: 'session_delete_failed_after_termination',
        detail:
          'The managed runtime was stopped, but the session record remains. ' +
          (error instanceof Error ? error.message : String(error)),
      });
    }
    if (!ok) {
      return res.status(409).json({
        error: 'Session changed while it was being terminated',
        code: 'session_changed',
        detail: 'The managed runtime was stopped, but the session record was already removed.',
      });
    }
    const warnings: string[] = [];
    affectedContextSessions.delete(req.params.id);
    for (const sessionId of affectedContextSessions) {
      try {
        syncWorkspace(sessionId);
      } catch (error) {
        warnings.push(
          `Could not refresh workspace for session ${sessionId}: ` +
          (error instanceof Error ? error.message : String(error))
        );
      }
    }
    try {
      cleanupSessionWorkspace(req.params.id);
    } catch (error) {
      warnings.push(
        'The session was removed, but its local workspace could not be cleaned up: ' +
        (error instanceof Error ? error.message : String(error))
      );
    }
    broadcast({ type: 'session:deleted', id: req.params.id });
    for (const link of removedLinks) {
      broadcast({
        type: 'link:deleted',
        id: link.id,
        sessionIds: [link.source_session_id, link.target_session_id],
      });
    }
    for (const flowId of affectedFlowIds) {
      const flow = getFlow(flowId);
      if (flow) broadcast({ type: 'flow:updated', flow });
    }
    broadcast({ type: 'tabs:changed' });
    if (deletingSession?.container_id) broadcast({ type: 'containers:changed' });
    broadcastSessionContextChanged(affectedContextSessions);
    res.json({ ok: true, warnings });
  } catch (error) {
    next(error);
  }
});

app.get('/api/sessions/:id/linked-context', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Not found' });
  res.json(resolveLinkedContext(req.params.id));
});

app.get('/api/sessions/:id/worktree', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Not found' });
  res.json(getWorktreeForSession(req.params.id));
});

// Sub-agents this session's CLI has spawned
app.get('/api/sessions/:id/subagents', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Not found' });

  res.json(withSubagentPolicy(session.id, readSubagentSummary(session)));
});

// Allowlist of sub-agent types a session may spawn (empty = unrestricted)
app.put('/api/sessions/:id/allowed-subagents', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Not found' });

  const { agentTypes } = req.body;
  if (!Array.isArray(agentTypes) || agentTypes.some(t => typeof t !== 'string')) {
    return res.status(400).json({ error: 'agentTypes must be an array of strings' });
  }

  const allowed = setAllowedSubagents(req.params.id, agentTypes);
  syncWorkspace(req.params.id);
  broadcast({ type: 'session:updated', session: getSession(req.params.id) });
  broadcastSubagentSummary(req.params.id, true);
  broadcastSessionContextChanged([req.params.id]);
  res.json({ allowed });
});

// Executable agent flows
const FLOW_NODE_ROLES: FlowNodeRole[] =
  ['intake', 'orchestrator', 'worker', 'reviewer', 'qa', 'custom'];
const FLOW_TRIGGERS: FlowTrigger[] = ['success', 'reject', 'failure'];

function flowReadRequester(
  req: express.Request,
  res: express.Response,
  flowId?: string
): string | undefined | null {
  const token = readToken(req);
  if (!token) return undefined;
  const session = getSessionByToken(token);
  if (!session) {
    res.status(401).json({ error: 'Invalid session token' });
    return null;
  }
  if (flowId && (!canSessionAccessFlow(session.id, flowId) || !canReadCognitionFlow(session.id, flowId))) {
    res.status(403).json({
      error: 'Access denied',
      reason: 'This flow is outside your project or session execution scope.',
    });
    return null;
  }
  return session.id;
}

app.get('/api/agent-flows', (req, res) => {
  const tabId = typeof req.query.tabId === 'string' ? req.query.tabId : undefined;
  const requesterSessionId = flowReadRequester(req, res);
  if (requesterSessionId === null) return;
  const requester = requesterSessionId ? getSession(requesterSessionId) : null;
  if (requester && tabId && requester.tab_id !== tabId) {
    return res.status(403).json({
      error: 'Access denied',
      reason: 'Agent flow runs are scoped to the caller’s project.',
    });
  }
  res.json(listFlows(requester?.tab_id ?? tabId)
    .filter((flow) => !requester || canReadCognitionFlow(requester.id, flow.id))
    .map(toPublicAgentFlow));
});

app.get('/api/agent-flows/:id/runs', (req, res) => {
  const requesterSessionId = flowReadRequester(req, res, req.params.id);
  if (requesterSessionId === null) return;
  const requestedLimit = Number(req.query.limit);
  const limit = Number.isFinite(requestedLimit) ? requestedLimit : undefined;
  const runs = listFlowRuns(req.params.id, limit, requesterSessionId);
  if (runs.length === 0 && !getFlow(req.params.id)) {
    return res.status(404).json({ error: 'Flow not found' });
  }
  res.json(runs);
});

app.get('/api/agent-flows/:id/runs/:runId', (req, res) => {
  const requesterSessionId = flowReadRequester(req, res, req.params.id);
  if (requesterSessionId === null) return;
  const run = getFlowRunDetail(req.params.id, req.params.runId, requesterSessionId);
  if (!run) return res.status(404).json({ error: 'Flow run not found' });
  res.json(run);
});

app.get('/api/agent-flows/:id', (req, res) => {
  const flow = getFlow(req.params.id);
  if (!flow) return res.status(404).json({ error: 'Flow not found' });
  if (flowReadRequester(req, res, flow.id) === null) return;
  res.json(toPublicAgentFlow(flow));
});

app.post('/api/agent-flows', (req, res) => {
  const { tabId, name, goal } = req.body;
  if (typeof tabId !== 'string' || !getAllTabs().some((tab) => tab.id === tabId)) {
    return res.status(400).json({ error: 'A valid project tab is required' });
  }
  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'name must be a non-empty string' });
  }
  if (typeof goal !== 'string' || !goal.trim()) {
    return res.status(400).json({ error: 'goal must be a non-empty string' });
  }
  const flow = createFlow(tabId, name, goal);
  broadcast({ type: 'flow:updated', flow });
  res.status(201).json(toPublicAgentFlow(flow));
});

app.patch('/api/agent-flows/:id', (req, res) => {
  const { name, goal } = req.body;
  if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
    return res.status(400).json({ error: 'name must be a non-empty string' });
  }
  if (goal !== undefined && (typeof goal !== 'string' || !goal.trim())) {
    return res.status(400).json({ error: 'goal must be a non-empty string' });
  }
  const flow = updateFlow(req.params.id, { name, goal });
  if (!flow) return res.status(409).json({ error: 'Flow not found or currently active' });
  res.json(toPublicAgentFlow(flow));
});

app.delete('/api/agent-flows/:id', (req, res) => {
  if (!deleteFlow(req.params.id)) {
    return res.status(409).json({ error: 'Flow not found or currently active' });
  }
  broadcast({ type: 'flow:deleted', id: req.params.id });
  res.json({ ok: true });
});

app.post('/api/agent-flows/:id/nodes', (req, res) => {
  const { sessionId, name, role, instructions, approvalRequired, maxRetries } = req.body;
  if (typeof sessionId !== 'string') {
    return res.status(400).json({ error: 'sessionId is required' });
  }
  if (!FLOW_NODE_ROLES.includes(role)) {
    return res.status(400).json({ error: 'Invalid flow node role' });
  }
  if (maxRetries !== undefined && (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 10)) {
    return res.status(400).json({ error: 'maxRetries must be an integer from 0 to 10' });
  }
  try {
    const node = addFlowNode(req.params.id, {
      sessionId,
      name: typeof name === 'string' ? name : '',
      role,
      instructions: typeof instructions === 'string' ? instructions : '',
      approvalRequired: approvalRequired === true,
      maxRetries,
    });
    res.status(201).json(node);
  } catch (error) {
    res.status(409).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.delete('/api/agent-flows/:id/nodes/:nodeId', (req, res) => {
  if (!deleteFlowNode(req.params.id, req.params.nodeId)) {
    return res.status(409).json({ error: 'Node not found or flow is active' });
  }
  res.json({ ok: true });
});

app.post('/api/agent-flows/:id/edges', (req, res) => {
  const { sourceNodeId, targetNodeId, trigger } = req.body;
  if (
    typeof sourceNodeId !== 'string' ||
    typeof targetNodeId !== 'string' ||
    !FLOW_TRIGGERS.includes(trigger)
  ) {
    return res.status(400).json({ error: 'Valid sourceNodeId, targetNodeId, and trigger are required' });
  }
  try {
    res.status(201).json(addFlowEdge(req.params.id, sourceNodeId, targetNodeId, trigger));
  } catch (error) {
    res.status(409).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.delete('/api/agent-flows/:id/edges/:edgeId', (req, res) => {
  if (!deleteFlowEdge(req.params.id, req.params.edgeId)) {
    return res.status(409).json({ error: 'Edge not found or flow is active' });
  }
  res.json({ ok: true });
});

app.post('/api/agent-flows/:id/start', (req, res) => {
  const flow = getFlow(req.params.id);
  if (!flow) return res.status(404).json({ error: 'Flow not found' });
  for (const node of flow.nodes) syncWorkspace(node.session_id);
  try {
    startFlow(req.params.id, req.body?.goal);
    res.status(202).json(toPublicAgentFlow(getFlow(req.params.id)!));
  } catch (error) {
    res.status(409).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post('/api/agent-flows/:id/pause', (req, res) => {
  const flow = setFlowPaused(req.params.id, true);
  if (!flow) return res.status(409).json({ error: 'Flow has no active run' });
  res.json(toPublicAgentFlow(flow));
});

app.post('/api/agent-flows/:id/resume', (req, res) => {
  const flow = setFlowPaused(req.params.id, false);
  if (!flow) return res.status(409).json({ error: 'Flow has no paused run' });
  res.json(toPublicAgentFlow(flow));
});

app.post('/api/agent-flows/:id/nodes/:nodeId/approval', (req, res) => {
  if (typeof req.body?.approved !== 'boolean') {
    return res.status(400).json({ error: 'approved must be a boolean' });
  }
  const flow = decideFlowApproval(req.params.id, req.params.nodeId, req.body.approved);
  if (!flow) return res.status(409).json({ error: 'Node is not waiting for approval' });
  res.json(toPublicAgentFlow(flow));
});

app.post('/api/agent-flows/:id/nodes/:nodeId/retry', (req, res) => {
  const flow = retryFlowNode(req.params.id, req.params.nodeId);
  if (!flow) return res.status(409).json({ error: 'Node cannot be retried' });
  res.json(toPublicAgentFlow(flow));
});

// --- Containers ---

app.get('/api/containers', (_req, res) => {
  res.json(getAllContainers());
});

app.post('/api/containers', (req, res) => {
  const { name, kind, color, posX, posY, width, height, tabId, customDefinition } = req.body;
  if (kind && !['context', 'boundary', 'skills', 'agent_pool', 'history', 'custom'].includes(kind)) {
    return res.status(400).json({ error: "kind must be 'context', 'boundary', 'skills', 'agent_pool', 'history' or 'custom'" });
  }
  if (tabId !== undefined && !getAllTabs().some((tab) => tab.id === tabId)) {
    return res.status(404).json({ error: 'Project tab not found' });
  }
  const container = createContainer(
    kind === 'custom' ? name : name || 'New Container',
    kind || 'context',
    { color, position_x: posX, position_y: posY, width, height,
      ...(customDefinition !== undefined ? { custom_definition: customDefinition } : {}) },
    tabId
  );
  broadcast({ type: 'container:created', container });
  broadcast({ type: 'tabs:changed' });
  res.status(201).json(container);
});

app.patch('/api/containers/:id', (req, res) => {
  const { name, color, position_x, position_y, width, height, custom_definition } = req.body;

  if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
    return res.status(400).json({ error: 'name must be a non-empty string' });
  }
  for (const [key, value] of Object.entries({ position_x, position_y, width, height })) {
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
      return res.status(400).json({ error: `${key} must be a finite number` });
    }
  }
  if ((width !== undefined && width < 120) || (height !== undefined && height < 80)) {
    return res.status(400).json({ error: 'Container is too small' });
  }

  const container = updateContainer(req.params.id, {
    ...(name !== undefined ? { name: name.trim() } : {}),
    ...(color !== undefined ? { color } : {}),
    ...(position_x !== undefined ? { position_x } : {}),
    ...(position_y !== undefined ? { position_y } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(custom_definition !== undefined ? { custom_definition } : {}),
  });
  if (!container) return res.status(404).json({ error: 'Not found' });

  // Members quote the container name in their instructions
  if (name !== undefined || custom_definition !== undefined) {
    for (const sessionId of container.session_ids) syncWorkspace(sessionId);
    broadcastSessionContextChanged(container.session_ids);
  }

  broadcast({ type: 'container:updated', container });
  res.json(container);
});

app.delete('/api/containers/:id', (req, res) => {
  const existing = getContainer(req.params.id);
  if (!deleteContainer(req.params.id)) return res.status(404).json({ error: 'Not found' });
  // Members lose implicit sharing, so their instructions must be rewritten
  for (const sessionId of existing?.session_ids ?? []) {
    syncWorkspace(sessionId);
    broadcast({ type: 'session:updated', session: getSession(sessionId) });
  }
  broadcast({ type: 'container:deleted', id: req.params.id });
  broadcast({ type: 'tabs:changed' });
  broadcastSessionContextChanged(existing?.session_ids ?? []);
  res.json({ ok: true });
});

// Move a session into or out of any same-tab container
app.patch('/api/sessions/:id/container', (req, res) => {
  const { containerId } = req.body;
  const previousSession = getSession(req.params.id);
  if (!previousSession) return res.status(404).json({ error: 'Session not found' });
  const previousMembers = previousSession.container_id
    ? getContainer(previousSession.container_id)?.session_ids ?? []
    : [];

  if (containerId) {
    const container = getContainer(containerId);
    if (!container) return res.status(404).json({ error: 'Container not found' });
  }

  if (!setSessionContainer(req.params.id, containerId ?? null)) {
    return res.status(400).json({ error: 'Could not move session' });
  }

  // Entering isolation only severs relationships that cross the boundary.
  // Relationships with sessions already in this boundary container remain valid.
  let removedLinkIds: string[] = [];
  const workspaceIdsToRefresh = new Set([req.params.id]);
  if (containerId && getContainer(containerId)?.kind === 'boundary') {
    const removedLinks = getAllContextLinks()
      .filter(l =>
        (l.source_session_id === req.params.id || l.target_session_id === req.params.id) &&
        !canSessionsRelate(l.source_session_id, l.target_session_id)
      );
    removedLinkIds = removedLinks.map(l => l.id);
    for (const link of removedLinks) {
      workspaceIdsToRefresh.add(link.source_session_id);
      workspaceIdsToRefresh.add(link.target_session_id);
      if (link.link_type === 'worktree') {
        for (const id of getWorktreeForSession(link.source_session_id).groupSessionIds) {
          workspaceIdsToRefresh.add(id);
        }
      }
      deleteContextLink(link.id);
      broadcast({
        type: 'link:deleted',
        id: link.id,
        sessionIds: [link.source_session_id, link.target_session_id],
      });
    }
  }

  const session = getSession(req.params.id);
  const nextMembers = session?.container_id
    ? getContainer(session.container_id)?.session_ids ?? []
    : [];
  for (const id of previousMembers) workspaceIdsToRefresh.add(id);
  for (const id of nextMembers) workspaceIdsToRefresh.add(id);
  for (const id of workspaceIdsToRefresh) syncWorkspace(id);
  broadcast({ type: 'session:updated', session });
  broadcast({ type: 'containers:changed' });
  broadcastSessionContextChanged([
    req.params.id,
    ...previousMembers,
    ...nextMembers,
  ]);
  res.json({ ...session, removedLinkIds });
});

// --- Tabs ---

app.get('/api/tabs', (_req, res) => {
  res.json(getAllTabs());
});

app.get('/api/tab-folders', (_req, res) => {
  res.json(getAllTabFolders());
});

app.post('/api/tab-folders', (req, res) => {
  const { name, parentId = null } = req.body;
  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'name must be a non-empty string' });
  }
  if (parentId !== null && typeof parentId !== 'string') {
    return res.status(400).json({ error: 'parentId must be a string or null' });
  }
  const folder = createTabFolder(name, parentId);
  if (folder === 'unknown_folder') return res.status(400).json({ error: 'Parent galaxy not found' });
  broadcast({ type: 'tabs:changed' });
  res.status(201).json(folder);
});

app.put('/api/tab-folders/order', (req, res) => {
  const folderIds = Array.isArray(req.body) ? req.body : req.body?.folderIds;
  if (!Array.isArray(folderIds) || folderIds.some((id) => typeof id !== 'string')) {
    return res.status(400).json({ error: 'folderIds must be an array of strings' });
  }

  const result = reorderTabFolders(folderIds);
  if (!Array.isArray(result)) {
    if (result.error === 'unknown_ids') {
      return res.status(400).json({
        error: 'Folder order contains unknown folder ids',
        detail: result.unknownIds.join(', '),
      });
    }
    if (result.error === 'duplicate_ids') {
      return res.status(400).json({
        error: 'Folder order contains duplicate folder ids',
        detail: result.duplicateIds.join(', '),
      });
    }
    return res.status(400).json({ error: 'Could not reorder folders', detail: result.detail });
  }

  broadcast({ type: 'tabs:changed' });
  res.json(result);
});

app.patch('/api/tab-folders/:id', (req, res) => {
  const hasName = Object.prototype.hasOwnProperty.call(req.body ?? {}, 'name');
  const hasCollapsed = Object.prototype.hasOwnProperty.call(req.body ?? {}, 'is_collapsed');
  const hasParent = Object.prototype.hasOwnProperty.call(req.body ?? {}, 'parent_id');
  if (!hasName && !hasCollapsed && !hasParent) {
    return res.status(400).json({ error: 'name, is_collapsed or parent_id is required' });
  }
  if (hasParent && req.body.parent_id !== null && typeof req.body.parent_id !== 'string') {
    return res.status(400).json({ error: 'parent_id must be a string or null' });
  }
  if (hasName && (typeof req.body.name !== 'string' || !req.body.name.trim())) {
    return res.status(400).json({ error: 'name must be a non-empty string' });
  }
  if (
    hasCollapsed &&
    req.body.is_collapsed !== 0 &&
    req.body.is_collapsed !== 1 &&
    typeof req.body.is_collapsed !== 'boolean'
  ) {
    return res.status(400).json({ error: 'is_collapsed must be a boolean or 0/1' });
  }

  let folder = hasName
    ? renameTabFolder(param(req, 'id'), req.body.name)
    : getAllTabFolders().find((item) => item.id === param(req, 'id')) ?? 'not_found';
  if (folder === 'not_found') return res.status(404).json({ error: 'Not found' });
  if (hasCollapsed) {
    folder = setTabFolderCollapsed(
      param(req, 'id'),
      req.body.is_collapsed === true || req.body.is_collapsed === 1
    );
  }
  if (folder === 'not_found') return res.status(404).json({ error: 'Not found' });
  if (hasParent) {
    const moved = moveTabFolder(param(req, 'id'), req.body.parent_id);
    if (moved === 'not_found') return res.status(404).json({ error: 'Not found' });
    if (moved === 'unknown_folder') return res.status(400).json({ error: 'Parent galaxy not found' });
    if (moved === 'cycle') {
      return res.status(400).json({ error: 'A galaxy cannot be moved inside itself' });
    }
    folder = moved;
  }

  broadcast({ type: 'tabs:changed' });
  res.json(folder);
});

// Pin or unpin a whole galaxy: every space inside shows in the tab bar or leaves it.
app.put('/api/tab-folders/:id/pinned', (req, res) => {
  const { pinned } = req.body ?? {};
  if (typeof pinned !== 'boolean') {
    return res.status(400).json({ error: 'pinned must be a boolean' });
  }
  const result = setTabFolderPinned(param(req, 'id'), pinned);
  if (result === 'not_found') return res.status(404).json({ error: 'Not found' });
  broadcast({ type: 'tabs:changed' });
  res.json({ tabs: result });
});

app.delete('/api/tab-folders/:id', (req, res) => {
  const result = deleteTabFolder(param(req, 'id'));
  if (result === 'not_found') return res.status(404).json({ error: 'Not found' });
  broadcast({ type: 'tabs:changed' });
  res.json(result);
});

app.post('/api/tabs', (req, res) => {
  const { name, templateId, folderId = null } = req.body;
  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'name must be a non-empty string' });
  }
  if (templateId !== undefined && (typeof templateId !== 'string' || !templateId)) {
    return res.status(400).json({ error: 'templateId must be a non-empty string' });
  }
  if (folderId !== null && typeof folderId !== 'string') {
    return res.status(400).json({ error: 'folderId must be a string or null' });
  }
  if (folderId !== null && !getAllTabFolders().some((folder) => folder.id === folderId)) {
    return res.status(400).json({ error: 'Galaxy not found' });
  }
  if (templateId) {
    try {
      const result = createProjectFromTemplate(templateId, name);
      initializeClonedWorkspaces(result.sessionIds);
      broadcastProjectClone(result);
      if (folderId !== null) {
        const placed = setTabFolder(result.tab.id, folderId);
        if (typeof placed !== 'string') {
          broadcast({ type: 'tabs:changed' });
          return res.status(201).json(placed);
        }
      }
      return res.status(201).json(result.tab);
    } catch (error) {
      if (error instanceof ProjectTemplateError) {
        return res.status(error.code === 'not_found' ? 404 : 400).json({
          error: error.code === 'not_found' ? 'Project template not found' : 'Could not create project',
          detail: error.message,
        });
      }
      console.error('[templates] Could not create project:', error);
      return res.status(500).json({ error: 'Could not create project from template' });
    }
  }
  const tab = createTab(name, folderId);
  broadcast({ type: 'tabs:changed' });
  res.status(201).json(tab);
});

function broadcastProjectClone(result: ProjectCloneResult): void {
  // Document folders travel in the messaging state.
  messagingChanged();
  broadcast({ type: 'tabs:changed' });
  broadcast({ type: 'containers:changed' });
  broadcast({ type: 'context-links:changed' });
  for (const sessionId of result.sessionIds) {
    const session = getSession(sessionId);
    if (session) broadcast({ type: 'session:created', session });
  }
  for (const flowId of result.flowIds) {
    const flow = getFlow(flowId);
    if (flow) broadcast({ type: 'flow:updated', flow });
  }
}

function initializeClonedWorkspaces(sessionIds: string[]): void {
  for (const sessionId of sessionIds) {
    try {
      syncWorkspace(sessionId);
    } catch (error) {
      console.error(`[templates] Could not initialize workspace for ${sessionId}:`, error);
    }
  }
}

app.get('/api/project-templates', (_req, res) => {
  try {
    res.json(listProjectTemplates());
  } catch (error) {
    console.error('[templates] Could not list templates:', error);
    res.status(500).json({ error: 'Could not list project templates' });
  }
});

app.post('/api/project-templates', (req, res) => {
  const { tabId, name } = req.body;
  if (typeof tabId !== 'string' || !tabId) {
    return res.status(400).json({ error: 'tabId must be a non-empty string' });
  }
  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'name must be a non-empty string' });
  }
  try {
    const template = saveProjectTemplate(tabId, name);
    broadcast({ type: 'project-templates:changed' });
    res.status(201).json(template);
  } catch (error) {
    if (error instanceof ProjectTemplateError) {
      const status = error.code === 'not_found' ? 404 : error.code === 'name_conflict' ? 409 : 400;
      return res.status(status).json({ error: 'Could not save project template', detail: error.message });
    }
    console.error('[templates] Could not save template:', error);
    res.status(500).json({ error: 'Could not save project template' });
  }
});

app.delete('/api/project-templates/:id', (req, res) => {
  if (!deleteProjectTemplate(param(req, 'id'))) {
    return res.status(404).json({ error: 'Project template not found' });
  }
  broadcast({ type: 'project-templates:changed' });
  res.json({ ok: true });
});

app.post('/api/tabs/:id/copy', (req, res) => {
  const { name } = req.body;
  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'name must be a non-empty string' });
  }
  try {
    const result = copyProject(param(req, 'id'), name);
    initializeClonedWorkspaces(result.sessionIds);
    broadcastProjectClone(result);
    res.status(201).json(result.tab);
  } catch (error) {
    if (error instanceof ProjectTemplateError) {
      return res.status(error.code === 'not_found' ? 404 : 400).json({
        error: error.code === 'not_found' ? 'Project tab not found' : 'Could not copy project',
        detail: error.message,
      });
    }
    console.error('[templates] Could not copy project:', error);
    res.status(500).json({ error: 'Could not copy project' });
  }
});

const spaceImportJson = express.json({ limit: '64mb' });

function sendTransferError(res: express.Response, error: unknown, fallback: string): void {
  if (error instanceof SpaceTransferError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  console.error(`[space-transfer] ${fallback}:`, error);
  res.status(500).json({ error: fallback });
}

app.get('/api/tabs/:id/export', (req, res) => {
  try {
    res.json(listExportChoices(param(req, 'id')));
  } catch (error) {
    sendTransferError(res, error, 'Could not read the space');
  }
});

app.post('/api/tabs/:id/export', async (req, res) => {
  const { exclude, withData, brief } = req.body ?? {};
  const ids = (value: unknown) => (Array.isArray(value) && value.every((id) => typeof id === 'string') ? value as string[] : undefined);
  if ((exclude !== undefined && !ids(exclude)) || (withData !== undefined && !ids(withData))) {
    return res.status(400).json({ error: 'exclude and withData must be lists of node ids' });
  }
  try {
    const file = await exportSpace(param(req, 'id'), { exclude: ids(exclude), withData: ids(withData), brief: brief === true });
    res.setHeader('Content-Disposition', `attachment; filename="${spaceFileName(file.space.name)}"`);
    res.json(file);
  } catch (error) {
    sendTransferError(res, error, 'Could not export the space');
  }
});

app.post('/api/tabs/import/preview', spaceImportJson, (req, res) => {
  try {
    res.json(summarizeSpaceFile(req.body));
  } catch (error) {
    sendTransferError(res, error, 'Could not read the space file');
  }
});

app.post('/api/tabs/import', spaceImportJson, async (req, res) => {
  const name = typeof req.query.name === 'string' ? req.query.name : undefined;
  const folderId = typeof req.query.folderId === 'string' && req.query.folderId ? req.query.folderId : null;
  try {
    const result = await importSpace(req.body, { name, folderId });
    initializeClonedWorkspaces(result.sessionIds);
    broadcastProjectClone({ tab: result.tab, sessionIds: result.sessionIds, flowIds: result.flowIds, containerIds: [], mappings: { sessions: {}, containers: {}, flows: {} } });
    messagingChanged();
    if (result.createdAgents > 0) broadcast({ type: 'agents:changed' });
    if (result.createdSkills > 0) broadcast({ type: 'skills:changed' });
    for (const agentId of result.scheduledAgentIds) broadcast({ type: 'scheduled-agents:changed', agentId });
    res.status(201).json({ id: result.tab.id, tab: result.tab, notes: result.notes });
  } catch (error) {
    sendTransferError(res, error, 'Could not import the space');
  }
});

app.get('/api/patterns', (_req, res) => {
  res.json(listPatterns());
});

app.post('/api/patterns/:id/apply', async (req, res) => {
  const id = param(req, 'id');
  const { target, tabId, name, folderId, goal, start } = req.body ?? {};
  if (target !== 'new' && target !== 'tab') return res.status(400).json({ error: 'target must be "new" or "tab"' });
  if (target === 'tab' && (typeof tabId !== 'string' || !tabId)) return res.status(400).json({ error: 'tabId is required to add to a space' });
  if (name !== undefined && typeof name !== 'string') return res.status(400).json({ error: 'name must be text' });
  if (goal !== undefined && typeof goal !== 'string') return res.status(400).json({ error: 'goal must be text' });
  if (typeof goal === 'string' && goal.length > MAX_PATTERN_GOAL) {
    return res.status(400).json({ error: `The goal can be at most ${MAX_PATTERN_GOAL} characters` });
  }
  const goalText = typeof goal === 'string' ? goal.trim() : '';
  if (start === true && !goalText) return res.status(400).json({ error: 'Write a goal to start the pattern now' });
  const file = buildPatternFile(id, { name, goal: goalText });
  if (!file) return res.status(404).json({ error: 'Pattern not found' });
  try {
    const result = await importSpace(file, target === 'tab'
      ? { intoTabId: tabId }
      : { name, folderId: typeof folderId === 'string' && folderId ? folderId : null });
    initializeClonedWorkspaces(result.sessionIds);
    broadcastProjectClone({ tab: result.tab, sessionIds: result.sessionIds, flowIds: result.flowIds, containerIds: [], mappings: { sessions: {}, containers: {}, flows: {} } });
    if (result.createdAgents > 0) broadcast({ type: 'agents:changed' });
    if (result.notes.some((note) => note.includes('injector'))) broadcast({ type: 'injectors:changed' });
    const notes = [...result.notes];
    let started = false;
    if (start === true) {
      try {
        notes.push(startPattern(id, result, goalText));
        started = true;
      } catch (error) {
        notes.push(`Added the pattern, but it could not start: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    res.status(201).json({
      id: result.tab.id, tab: result.tab, pattern: getPatternName(id), started, notes,
      sessionIds: result.sessionIds, flowIds: result.flowIds, hubIds: result.hubIds, queueIds: result.queueIds,
    });
  } catch (error) {
    sendTransferError(res, error, 'Could not add the pattern');
  }
});

app.put('/api/tabs/order', (req, res) => {
  const tabIds = Array.isArray(req.body) ? req.body : req.body?.tabIds;
  if (!Array.isArray(tabIds) || tabIds.some((id) => typeof id !== 'string')) {
    return res.status(400).json({ error: 'tabIds must be an array of strings' });
  }

  const result = reorderTabs(tabIds);
  if (!Array.isArray(result)) {
    if (result.error === 'general_is_fixed') {
      return res.status(400).json({
        error: 'The General tab cannot be moved',
        detail: result.detail,
      });
    }
    if (result.error === 'unknown_ids') {
      return res.status(400).json({
        error: 'Tab order contains unknown tab ids',
        detail: result.unknownIds.join(', '),
      });
    }
    if (result.error === 'duplicate_ids') {
      return res.status(400).json({
        error: 'Tab order contains duplicate tab ids',
        detail: result.duplicateIds.join(', '),
      });
    }
    return res.status(400).json({ error: 'Could not reorder tabs', detail: result.detail });
  }

  broadcast({ type: 'tabs:changed' });
  res.json(result);
});

app.patch('/api/tabs/:id', (req, res) => {
  const hasName = Object.prototype.hasOwnProperty.call(req.body ?? {}, 'name');
  const hasNote = Object.prototype.hasOwnProperty.call(req.body ?? {}, 'note');
  if (!hasName && !hasNote) {
    return res.status(400).json({ error: 'name must be a non-empty string' });
  }
  if (hasName && (typeof req.body.name !== 'string' || !req.body.name.trim())) {
    return res.status(400).json({ error: 'name must be a non-empty string' });
  }
  if (hasNote && req.body.note !== null && typeof req.body.note !== 'string') {
    return res.status(400).json({ error: 'note must be a string or null' });
  }

  let result = hasName
    ? renameTab(param(req, 'id'), req.body.name)
    : setTabNote(param(req, 'id'), req.body.note);
  if (result === 'not_found') return res.status(404).json({ error: 'Not found' });
  if (result === 'general_is_fixed') {
    return res.status(400).json({
      error: 'The General tab cannot be renamed',
      detail: 'General is the fallback home for sessions, so its name is fixed.',
    });
  }
  if (hasName && hasNote) {
    result = setTabNote(param(req, 'id'), req.body.note);
    if (result === 'not_found') return res.status(404).json({ error: 'Not found' });
  }

  const sessionIds = getSessionIdsOnTab(param(req, 'id'));
  if (hasName) {
    for (const sessionId of sessionIds) syncWorkspace(sessionId);
  }
  broadcast({ type: 'tabs:changed' });
  if (hasName) broadcastSessionContextChanged(sessionIds);
  res.json(result);
});

app.put('/api/tabs/:id/folder', (req, res) => {
  const { folderId } = req.body;
  if (folderId !== null && typeof folderId !== 'string') {
    return res.status(400).json({ error: 'folderId must be a string or null' });
  }
  const result = setTabFolder(param(req, 'id'), folderId);
  if (result === 'not_found') return res.status(404).json({ error: 'Not found' });
  if (result === 'unknown_folder') {
    return res.status(400).json({ error: 'Galaxy not found' });
  }
  if (result === 'general_is_fixed') {
    return res.status(400).json({
      error: 'The General tab cannot be moved into a galaxy',
      detail: 'General must remain directly reachable.',
    });
  }
  broadcast({ type: 'tabs:changed' });
  res.json(result);
});

// Unpinning a space only hides it from the tab bar; the space stays in the explorer.
app.put('/api/tabs/:id/open', (req, res) => {
  const { open } = req.body ?? {};
  if (typeof open !== 'boolean') {
    return res.status(400).json({ error: 'open must be a boolean' });
  }
  const result = setTabOpen(param(req, 'id'), open);
  if (result === 'not_found') return res.status(404).json({ error: 'Not found' });
  if (result === 'general_is_fixed') {
    return res.status(400).json({ error: 'The General tab is always open' });
  }
  broadcast({ type: 'tabs:changed' });
  res.json(result);
});

/**
 * Project-wide context for a tab. Every session on the page inherits it, so all
 * of their instruction files are rewritten.
 */
app.put('/api/tabs/:id/context', (req, res) => {
  const { context } = req.body;
  if (typeof context !== 'string') {
    return res.status(400).json({ error: 'context must be a string' });
  }

  const tabId = param(req, 'id');
  const tab = setTabContext(tabId, context);
  if (tab === 'not_found') return res.status(404).json({ error: 'Not found' });

  for (const sessionId of getSessionIdsOnTab(tabId)) syncWorkspace(sessionId);
  broadcast({ type: 'tabs:changed' });
  broadcastSessionContextChanged(getSessionIdsOnTab(tabId));
  res.json(tab);
});

/** Replace the explicit list of agents this tab offers. */
app.put('/api/tabs/:id/agents', (req, res) => {
  const { agentIds } = req.body;
  if (!Array.isArray(agentIds) || agentIds.some((id) => typeof id !== 'string')) {
    return res.status(400).json({ error: 'agentIds must be an array of strings' });
  }

  const tab = setTabAgents(param(req, 'id'), agentIds);
  if (tab === 'not_found') return res.status(404).json({ error: 'Not found' });

  broadcast({ type: 'tabs:changed' });
  res.json(tab);
});

function projectCloseStatus(code: ProjectCloseFailureCode): number {
  if (code === 'not_found') return 404;
  if (code === 'close_failed') return 500;
  if (code === 'general_is_fixed' || code === 'invalid_action') return 400;
  return 409;
}

app.delete('/api/tabs/:id', async (req, res, next) => {
  try {
    const requestedAction = req.body?.sessionAction;
    if (
      requestedAction !== undefined &&
      requestedAction !== 'move' &&
      requestedAction !== 'terminate'
    ) {
      return res.status(400).json({
        error: 'Invalid session action',
        code: 'invalid_session_action',
        detail: 'sessionAction must be either "move" or "terminate".',
      });
    }

    const closingIdentityIds = (getDb().prepare('SELECT id FROM sessions WHERE tab_id = ? AND scheduled_agent_id IS NOT NULL')
      .all(param(req, 'id')) as { id: string }[]).map((row) => row.id);
    const outcome = await closeProjectTab(
      param(req, 'id'),
      requestedAction as TabCloseAction | undefined,
      stopManagedTerminal
    );
    if (!outcome.ok) {
      for (const sessionId of outcome.stoppedSessionIds ?? []) {
        terminalWindows.delete(sessionId);
        broadcast({ type: 'session:updated', session: getSession(sessionId) });
        broadcastSubagentSummary(sessionId);
      }
      return res.status(projectCloseStatus(outcome.error)).json({
        error: 'Could not close project',
        code: outcome.error,
        detail: outcome.detail,
        ...(outcome.sessionCount !== undefined ? { sessionCount: outcome.sessionCount } : {}),
        ...(outcome.flowCount !== undefined ? { flowCount: outcome.flowCount } : {}),
        ...(outcome.failedSessionIds ? { failedSessionIds: outcome.failedSessionIds } : {}),
        ...(outcome.stoppedSessionIds ? { stoppedSessionIds: outcome.stoppedSessionIds } : {}),
        ...(outcome.currentSessionIds ? { currentSessionIds: outcome.currentSessionIds } : {}),
        ...(outcome.activeFlowIds ? { activeFlowIds: outcome.activeFlowIds } : {}),
        ...(outcome.currentFlowIds ? { currentFlowIds: outcome.currentFlowIds } : {}),
      });
    }

    const result = outcome.result;
    const warnings: string[] = [];
    for (const identityId of closingIdentityIds) {
      if (getSession(identityId)) continue;
      try { cleanupSessionWorkspace(identityId); } catch { /* the trash sweep removes it later */ }
    }
    syncAgentIdentities();
    try { sweepDatabaseFiles(); } catch (error) { console.warn('[databases] Could not remove files of the closed project:', error); }

    for (const sessionId of result.movedSessionIds) {
      try {
        syncWorkspace(sessionId);
      } catch (error) {
        warnings.push(
          `Could not refresh workspace for session ${sessionId}: ` +
          (error instanceof Error ? error.message : String(error))
        );
      }
      clearSessionBranchInfo(sessionId);
      broadcast({ type: 'session:updated', session: getSession(sessionId) });
      void refreshAndBroadcastSessionBranch(sessionId);
    }
    broadcastSessionContextChanged(result.movedSessionIds);

    for (const sessionId of result.terminatedSessionIds) {
      terminalWindows.delete(sessionId);
      subagentSignatures.delete(sessionId);
      subagentSnapshots.delete(sessionId);
      copilotActivitySignatures.delete(sessionId);
      clearSessionBranchInfo(sessionId);
      try {
        cleanupSessionWorkspace(sessionId);
      } catch (error) {
        warnings.push(
          `Could not remove workspace for session ${sessionId}: ` +
          (error instanceof Error ? error.message : String(error))
        );
      }
      broadcast({ type: 'session:deleted', id: sessionId });
    }

    for (const linkId of result.removedLinkIds) {
      broadcast({ type: 'link:deleted', id: linkId });
    }
    for (const flowId of result.deletedFlowIds) {
      broadcast({ type: 'flow:deleted', id: flowId });
    }
    for (const flowId of result.movedFlowIds) {
      const flow = getFlow(flowId);
      if (flow) broadcast({ type: 'flow:updated', flow });
    }
    broadcast({ type: 'tabs:changed' });
    broadcast({ type: 'containers:changed' });
    // Moved document folders now belong to General.
    messagingChanged();
    res.json({ ok: true, ...result, warnings });
  } catch (error) {
    next(error);
  }
});

// Move a session to another tab
app.patch('/api/sessions/:id/tab', async (req, res, next) => {
  try {
  const { tabId } = req.body;
  if (typeof tabId !== 'string' || !tabId) {
    return res.status(400).json({ error: 'tabId must be a string' });
  }

  const sessionId = param(req, 'id');
  const relatedLinks = getAllContextLinks().filter(
    (link) =>
      link.source_session_id === sessionId ||
      link.target_session_id === sessionId
  );
  const affectedWorkspaceIds = new Set(contextConsumersFor([sessionId]));
  for (const link of relatedLinks) {
    if (link.link_type !== 'worktree') continue;
    for (const id of getWorktreeForSession(link.source_session_id).groupSessionIds) {
      affectedWorkspaceIds.add(id);
    }
    for (const id of getWorktreeForSession(link.target_session_id).groupSessionIds) {
      affectedWorkspaceIds.add(id);
    }
  }

  const result = moveSessionToTab(sessionId, tabId);
  if (result === 'not_found') return res.status(404).json({ error: 'Session not found' });
  if (result === 'unknown_tab') return res.status(404).json({ error: 'Tab not found' });

  // Relationships that would have spanned two tabs were removed
  const linksById = new Map(relatedLinks.map((link) => [link.id, link]));
  for (const linkId of result.removedLinkIds) {
    const link = linksById.get(linkId);
    broadcast({
      type: 'link:deleted',
      id: linkId,
      sessionIds: link ? [link.source_session_id, link.target_session_id] : [],
    });
  }
  for (const id of affectedWorkspaceIds) {
    if (getSession(id)) syncWorkspace(id);
  }

  clearSessionBranchInfo(sessionId);
  const refreshed = await refreshSessionBranchInfo(sessionId);
  const session = refreshed.session ?? getSession(sessionId);
  broadcast({ type: 'session:updated', session });
  broadcast({ type: 'tabs:changed' });
  if (result.leftContainer) broadcast({ type: 'containers:changed' });
  broadcastSessionContextChanged(affectedWorkspaceIds);
  res.json({ session, ...result });
  } catch (err) {
    next(err);
  }
});

// Move a container, and everything in it, to another tab
app.patch('/api/containers/:id/tab', (req, res) => {
  const { tabId } = req.body;
  if (typeof tabId !== 'string' || !tabId) {
    return res.status(400).json({ error: 'tabId must be a string' });
  }

  const existing = getContainer(param(req, 'id'));
  const memberIds = existing?.session_ids ?? [];
  const relatedLinks = getAllContextLinks().filter(
    (link) =>
      memberIds.includes(link.source_session_id) ||
      memberIds.includes(link.target_session_id)
  );
  const affectedWorkspaceIds = new Set(contextConsumersFor(memberIds));
  for (const link of relatedLinks) {
    if (link.link_type !== 'worktree') continue;
    for (const id of getWorktreeForSession(link.source_session_id).groupSessionIds) {
      affectedWorkspaceIds.add(id);
    }
    for (const id of getWorktreeForSession(link.target_session_id).groupSessionIds) {
      affectedWorkspaceIds.add(id);
    }
  }

  const result = moveContainerToTab(param(req, 'id'), tabId);
  if (result === 'not_found') return res.status(404).json({ error: 'Container not found' });
  if (result === 'unknown_tab') return res.status(404).json({ error: 'Tab not found' });

  for (const sessionId of affectedWorkspaceIds) {
    if (!getSession(sessionId)) continue;
    syncWorkspace(sessionId);
  }
  for (const sessionId of result.movedSessionIds) {
    clearSessionBranchInfo(sessionId);
    broadcast({ type: 'session:updated', session: getSession(sessionId) });
    void refreshAndBroadcastSessionBranch(sessionId);
  }
  const linksById = new Map(relatedLinks.map((link) => [link.id, link]));
  for (const linkId of result.removedLinkIds) {
    const link = linksById.get(linkId);
    broadcast({
      type: 'link:deleted',
      id: linkId,
      sessionIds: link ? [link.source_session_id, link.target_session_id] : [],
    });
  }
  broadcast({ type: 'containers:changed' });
  broadcast({ type: 'tabs:changed' });
  broadcastSessionContextChanged(affectedWorkspaceIds);
  res.json({ ok: true, ...result });
});

// --- Plugins ---

function sendPluginError(res: express.Response, error: unknown, next: express.NextFunction) {
  if (error instanceof PluginSourceError) {
    return res.status(error.status).json({ error: error.message });
  }
  next(error);
}

/** Session on the canvas that owns this Copilot conversation, if any. */
function sessionForConversation(copilotSessionId: string): SessionWithAgents | null {
  return getAllSessions().find((session) => session.kind === 'session' && session.copilot_session_id === copilotSessionId) ?? null;
}

function scheduledRunSessionName(agentName: string, startedAt: string): string {
  const when = new Date(startedAt);
  const label = Number.isNaN(when.getTime())
    ? startedAt
    : when.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return `${agentName} · ${label}`.slice(0, 200);
}

// Turn a scheduled run into a canvas session that continues the run's conversation.
app.post('/api/scheduled-agents/runs/:runId/open-session', (req, res) => {
  const found = getRunWithAgent(String(req.params.runId));
  if (!found) return res.status(404).json({ error: 'Run not found.' });
  const { run, agent } = found;
  if (!run.copilot_session_id || !/^[0-9a-f-]{36}$/i.test(run.copilot_session_id)) {
    return res.status(409).json({ error: `This run stopped before ${cliName(run.cli)} started, so there is no conversation to open.` });
  }
  if (isConversationRunning(run.copilot_session_id)) {
    return res.status(409).json({ error: 'The agent is still working in this conversation. Open it when it finishes.' });
  }
  const existing = sessionForConversation(run.copilot_session_id);
  if (existing) return res.json({ session: existing, created: false });

  const { tabId, posX, posY } = req.body ?? {};
  if (tabId !== undefined && tabId !== null && (typeof tabId !== 'string' || !getTab(tabId))) {
    return res.status(404).json({ error: 'Tab not found.' });
  }
  let session = createSession({
    name: scheduledRunSessionName(agent.name, run.started_at),
    posX: Number.isFinite(posX) ? posX : undefined,
    posY: Number.isFinite(posY) ? posY : undefined,
    tabId: typeof tabId === 'string' ? tabId : undefined,
    permissionMode: agent.permission_mode,
    noAskUser: false,
    // Only the CLI that ran it can continue its conversation.
    cli: run.cli,
  });
  updateSession(session.id, { copilot_session_id: run.copilot_session_id });
  // The session works in its own AI Space folder; let it keep using the agent's folder too.
  if (run.cwd && path.isAbsolute(run.cwd) && fs.existsSync(run.cwd)) setSessionAllowedDirs(session.id, [run.cwd]);
  session = getSession(session.id) ?? session;
  syncWorkspace(session.id);
  console.log(`[scheduled-agents] Opened run ${run.id} of "${agent.name}" as session ${session.id}`);
  broadcast({ type: 'session:created', session });
  broadcast({ type: 'tabs:changed' });
  res.status(201).json({ session, created: true });
});

app.use('/api/scheduled-agents', scheduledAgentsRouter());

// --- To-do list ---

/** Runs a terminal route helper and collects its HTTP-style answer. */
function captureTerminalResponse(open: (res: any) => void): Promise<{ status: number; body: any }> {
  return new Promise((resolve) => {
    let status = 200;
    const res = {
      status(code: number) { status = code; return res; },
      json(body: any) { resolve({ status, body }); return res; },
    };
    open(res);
  });
}

/** Why a session cannot take a new terminal right now (so a follow-up goes in as a message), or null. */
function terminalBusyReason(session: SessionWithAgents): string | null {
  if (hasManagedTerminalRuntime(session) || hasRemoteTerminal(session.id)) return 'Its terminal is open.';
  if (session.copilot_app_managed === 1) return 'It lives in the Copilot app.';
  if (isMessageDeliveryRunning(session.id)) return 'It is reading its messages.';
  if (isCaptainAnswering(session.id)) return 'The captain is answering a question in its panel.';
  if (session.copilot_session_id && isConversationRunning(session.copilot_session_id)) return 'A scheduled agent is working in it.';
  if (session.copilot_session_id && isSessionLive(session.copilot_session_id)) return `It is open in another ${cliName(session.cli)} window.`;
  if (session.status !== 'idle') return 'It is busy.';
  return null;
}

function queueTodoFollowUp(session: SessionWithAgents, prompt: string, reason: string): TodoFireResult {
  // It cannot take a new terminal now, so the follow-up waits in its inbox.
  sendMessage({ fromSessionId: null, to: session.id, body: prompt });
  const wait = wakeBlocker(getSession(session.id) ?? session) ?? 'It reads it as soon as it is free.';
  return { outcome: 'queued', detail: `${reason} ${wait}`, sessionId: session.id };
}

/** Opens the session's terminal with the prompt; falls back to a message when a terminal was already there. */
async function openTodoTerminal(session: SessionWithAgents, prompt: string): Promise<TodoFireResult> {
  const opened = await captureTerminalResponse((res) => openSessionTerminal(session.id, prompt, res));
  if (opened.status >= 400) {
    const detail = [opened.body?.error, opened.body?.detail].filter(Boolean).join(': ') || `Could not open the terminal (${opened.status}).`;
    return { outcome: 'failed', detail, sessionId: session.id };
  }
  if (opened.body?.action === 'focused' || opened.body?.action === 'starting') {
    return queueTodoFollowUp(session, prompt, 'Its terminal is open.');
  }
  return { outcome: 'opened', sessionId: session.id };
}

async function runTodo(todo: TodoRow): Promise<TodoFireResult> {
  const prompt = todo.prompt ?? '';
  if (todo.action === 'prompt') {
    if (!todo.tab_id || !getTab(todo.tab_id)) return { outcome: 'failed', detail: 'Its project tab was closed.' };
    if (todo.machine_id && !getMachine(todo.machine_id)) return { outcome: 'failed', detail: 'Its computer was removed.' };
    let session = createSession({
      name: todo.title.slice(0, 200),
      tabId: todo.tab_id,
      permissionMode: todo.permission_mode ?? undefined,
      noAskUser: false,
      cli: todo.machine_id ? REMOTE_CLI : undefined,
    });
    if (todo.machine_id) {
      setSessionMachine(session.id, todo.machine_id);
      session = getSession(session.id) ?? session;
    }
    syncWorkspace(session.id);
    broadcast({ type: 'session:created', session });
    void refreshAndBroadcastSessionBranch(session.id);
    broadcast({ type: 'tabs:changed' });
    console.log(`[todos] Started session ${session.id} for to-do "${todo.title}"`);
    return openTodoTerminal(session, prompt);
  }

  const session = todo.session_id ? getSession(todo.session_id) : null;
  if (!session || session.kind === 'document') return { outcome: 'failed', detail: 'The session was deleted.' };
  const busy = terminalBusyReason(session);
  if (busy) return queueTodoFollowUp(session, prompt, busy);
  return openTodoTerminal(session, prompt);
}

configureTodos({
  checkTargets: ({ action, tabId, sessionId, machineId }) => {
    if (action === 'prompt' && tabId && !getTab(tabId)) return 'Tab not found.';
    if (action === 'prompt' && machineId && !getMachine(machineId)) return 'Computer not found.';
    if (action === 'follow_up' && sessionId) {
      const session = getSession(sessionId);
      if (!session) return 'Session not found.';
      if (session.kind === 'document') return 'Documents cannot follow up on anything; choose a session.';
    }
    return null;
  },
  run: runTodo,
  onChange: () => broadcast({ type: 'todos:changed' }),
  onNotification: (notice) => broadcast({ type: 'todos:notification', notice }),
});
app.use('/api/todos', todosRouter());
app.use('/api/agent/todos', agentTodosRouter((req, res) => requireAgent(req, res)));

// --- Captain: one session per project that reads the whole space ---

function ensureTabCaptain(tabId: string): { session: SessionWithAgents; created: boolean } {
  const result = ensureCaptain(tabId, () => createSession({
    name: CAPTAIN_NAME,
    tabId,
    posX: 0,
    posY: 0,
    // Reading the space should never stop to ask for tool approval.
    permissionMode: 'workspace_tools',
    noAskUser: false,
  }));
  if (result.created) {
    syncWorkspace(result.session.id);
    const session = getSession(result.session.id) ?? result.session;
    broadcast({ type: 'session:created', session });
    broadcast({ type: 'tabs:changed' });
    return { session, created: true };
  }
  return result;
}

function captainRoute(fn: (req: express.Request, res: express.Response) => Promise<unknown> | unknown) {
  return async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof CaptainError) res.status(error.status).json({ error: error.message });
      else next(error);
    }
  };
}

function tabCaptain(req: express.Request): SessionWithAgents {
  const id = captainSessionId(String(req.params.tabId));
  const session = id ? getSession(id) : null;
  if (!session) throw new CaptainError('This project has no captain yet.', 404);
  return session;
}

app.get('/api/tabs/:tabId/captain', captainRoute((req, res) => {
  const id = captainSessionId(String(req.params.tabId));
  const session = id ? getSession(id) : null;
  res.json({ session, turns: session ? listCaptainTurns(session.id) : [] });
}));

app.post('/api/tabs/:tabId/captain', captainRoute((req, res) => {
  const { session, created } = ensureTabCaptain(String(req.params.tabId));
  res.status(created ? 201 : 200).json({ session, created });
}));

/** Asks the captain; it answers in the panel, without opening a terminal. */
app.post('/api/tabs/:tabId/captain/ask', captainRoute((req, res) => {
  const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
  if (!question) return res.status(400).json({ error: 'Type a question for the captain.' });
  if (question.length > 4000) return res.status(400).json({ error: 'Keep the question under 4000 characters.' });
  const { session } = ensureTabCaptain(String(req.params.tabId));
  const turn = askCaptainInPanel(getSession(session.id) ?? session, question);
  res.status(202).json({ session: getSession(session.id) ?? session, turn });
}));

app.post('/api/tabs/:tabId/captain/stop', captainRoute((req, res) => {
  res.json({ stopped: stopCaptain(tabCaptain(req).id) });
}));

app.delete('/api/tabs/:tabId/captain/turns', captainRoute((req, res) => {
  clearCaptainTurns(tabCaptain(req).id);
  res.json({ ok: true });
}));


// --- Space log: one timeline of what happened in a space ---

function logTab(req: express.Request, res: express.Response) {
  const tab = getAllTabs().find((candidate) => candidate.id === req.params.id);
  if (!tab) res.status(404).json({ error: 'Project tab not found' });
  return tab ?? null;
}

app.get('/api/tabs/:id/log', (req, res) => {
  const tab = logTab(req, res);
  if (!tab) return;
  res.json(readSpaceLog(tab.id, parseSpaceLogQuery(req.query as Record<string, unknown>)));
});

app.get('/api/tabs/:id/log/export', (req, res) => {
  const tab = logTab(req, res);
  if (!tab) return;
  const format = req.query.format === 'jsonl' ? 'jsonl' : 'md';
  const text = exportSpaceLog(tab.id, tab.name, format, parseSpaceLogQuery(req.query as Record<string, unknown>));
  const safeName = tab.name.replace(/[^\p{L}\p{N}_ -]+/gu, '').trim().replace(/\s+/g, '-') || 'space';
  res.setHeader('Content-Type', format === 'jsonl' ? 'application/x-ndjson; charset=utf-8' : 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}-log.${format}"`);
  res.send(text);
});

/** The log of the agent's own space; sessions the user keeps private are left out. */
app.get('/api/agent/log', (req, res) => {
  const session = requireAgent(req, res);
  if (!session) return;
  if (!session.tab_id) return res.status(404).json({ error: 'This session is not in a space.' });
  res.json(readSpaceLog(session.tab_id, { ...parseSpaceLogQuery(req.query as Record<string, unknown>), hidePrivate: true }));
});

app.use('/api/agent/captain', agentCaptainRouter((req, res) => requireAgent(req, res)));

// --- Prompt templates ---
app.use('/api/prompt-templates', promptTemplatesRouter());

// --- Injectors: named instructions injected into sessions and whole spaces ---

function sendInjectorError(res: express.Response, error: unknown, next: express.NextFunction) {
  if (error instanceof InjectorError) return res.status(error.status).json({ error: error.message });
  next(error);
}

/** Rewrite the instructions of sessions whose injectors changed, and tell the app. */
function syncInjectedSessions(sessionIds: Iterable<string>): void {
  const unique = [...new Set(sessionIds)];
  for (const id of unique) {
    syncWorkspace(id);
    const session = getSession(id);
    if (session) broadcast({ type: 'session:updated', session });
  }
  broadcastSessionContextChanged(unique);
}

app.get('/api/injectors', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ injectors: listInjectors() });
});

app.post('/api/injectors', (req, res, next) => {
  try {
    const injector = createInjector(req.body ?? {});
    broadcast({ type: 'injectors:changed' });
    res.status(201).json(injector);
  } catch (error) {
    sendInjectorError(res, error, next);
  }
});

app.patch('/api/injectors/:id', (req, res, next) => {
  try {
    const injector = updateInjector(param(req, 'id'), req.body ?? {});
    syncInjectedSessions(sessionIdsUsingInjector(injector.id));
    broadcast({ type: 'injectors:changed' });
    broadcast({ type: 'tabs:changed' });
    res.json(injector);
  } catch (error) {
    sendInjectorError(res, error, next);
  }
});

app.delete('/api/injectors/:id', (req, res, next) => {
  try {
    const affected = deleteInjector(param(req, 'id'));
    syncInjectedSessions(affected);
    broadcast({ type: 'injectors:changed' });
    broadcast({ type: 'tabs:changed' });
    res.status(204).end();
  } catch (error) {
    sendInjectorError(res, error, next);
  }
});

/** Replace a session's injectors with an ordered list of { id, enabled }. */
app.put('/api/sessions/:id/injectors', (req, res, next) => {
  const session = getSession(param(req, 'id'));
  if (!session || session.kind === 'document') return res.status(404).json({ error: 'Session not found' });
  try {
    setSessionInjectors(session.id, req.body?.injectors);
    syncInjectedSessions([session.id]);
    broadcast({ type: 'injectors:changed' });
    res.json(getSession(session.id));
  } catch (error) {
    sendInjectorError(res, error, next);
  }
});

/** Hand a running session its injectors now, as a message from the user. */
app.post('/api/sessions/:id/injectors/send', (req, res, next) => {
  const session = getSession(param(req, 'id'));
  if (!session || session.kind === 'document') return res.status(404).json({ error: 'Session not found' });
  const body = injectorMessage(session.id);
  if (!body) return res.status(400).json({ error: 'This session has no injectors switched on.' });
  if (body.length > MAX_MESSAGE_LENGTH) {
    return res.status(413).json({ error: 'Too long to send as one message. It still applies the next time the session starts.' });
  }
  try {
    const message = sendMessage({ fromSessionId: null, to: session.id, body });
    const detail = wakeBlocker(getSession(session.id) ?? session) ?? 'It reads them as soon as it is free.';
    res.json({ messageId: message.id, detail });
  } catch (error) {
    if (error instanceof MessagingError) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

/** Replace the injectors every session on a space gets. */
app.put('/api/tabs/:id/injectors', (req, res, next) => {
  const tabId = param(req, 'id');
  if (!getAllTabs().some((t) => t.id === tabId)) return res.status(404).json({ error: 'Not found' });
  try {
    setTabInjectors(tabId, req.body?.injectors);
    syncInjectedSessions(getSessionIdsOnTab(tabId));
    broadcast({ type: 'injectors:changed' });
    broadcast({ type: 'tabs:changed' });
    res.json(getAllTabs().find((t) => t.id === tabId));
  } catch (error) {
    sendInjectorError(res, error, next);
  }
});

// --- Feature switch releases ---
configureReleases({ onChange: () => broadcast({ type: 'releases:changed' }) });
app.use('/api/releases', releasesRouter({ deleteAgent: deleteScheduledAgent }));
app.use('/api/agent/releases', agentReleasesRouter((req, res) => requireAgent(req, res)));

function sendDocFolderError(res: express.Response, error: unknown, next: express.NextFunction): void {
  if (error instanceof DocFolderError) { res.status(error.status).json({ error: error.message }); return; }
  next(error);
}

/** Folders live in the messaging state, so one broadcast refreshes every map. */
function docFoldersChanged(sessionIds: Iterable<string> = []): void {
  messagingChanged();
  for (const id of new Set(sessionIds)) {
    const session = getSession(id);
    if (session) broadcast({ type: 'session:updated', session });
  }
}

app.get('/api/doc-folders', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ folders: listDocFolders() });
});

app.post('/api/doc-folders', (req, res, next) => {
  try {
    const folder = createDocFolder(req.body ?? {});
    docFoldersChanged();
    res.status(201).json(folder);
  } catch (error) { sendDocFolderError(res, error, next); }
});

app.patch('/api/doc-folders/:id', (req, res, next) => {
  try {
    const folder = updateDocFolder(param(req, 'id'), req.body ?? {});
    docFoldersChanged();
    res.json(folder);
  } catch (error) { sendDocFolderError(res, error, next); }
});

app.delete('/api/doc-folders/:id', (req, res, next) => {
  try {
    const result = deleteDocFolder(param(req, 'id'));
    docFoldersChanged(result.documentIds);
    res.json({ ok: true, ...result });
  } catch (error) { sendDocFolderError(res, error, next); }
});

app.post('/api/doc-folders/:id/documents', (req, res, next) => {
  try {
    const folder = fileDocuments(param(req, 'id'), req.body?.documentIds);
    docFoldersChanged();
    res.json(folder);
  } catch (error) { sendDocFolderError(res, error, next); }
});

app.delete('/api/doc-folders/documents/:documentId', (req, res, next) => {
  try {
    const documentId = param(req, 'documentId');
    const result = takeOutDocument(documentId);
    docFoldersChanged([documentId]);
    res.json({ ok: true, ...result, folder: getDocFolder(result.folderId) });
  } catch (error) { sendDocFolderError(res, error, next); }
});

app.post('/api/sessions/:id/doc-folder', (req, res, next) => {
  try {
    const result = gatherSessionDocuments(param(req, 'id'));
    docFoldersChanged();
    res.status(result.created ? 201 : 200).json(result);
  } catch (error) { sendDocFolderError(res, error, next); }
});

app.get('/api/plugins', (_req, res) => {
  res.json(getPluginLibrary());
});

app.post('/api/plugins/sources', async (req, res, next) => {
  const { location, ref, name } = req.body ?? {};
  if (typeof location !== 'string' || !location.trim()) {
    return res.status(400).json({ error: 'location must be a folder path or git URL' });
  }
  for (const [key, value] of Object.entries({ ref, name })) {
    if (value !== undefined && value !== null && typeof value !== 'string') {
      return res.status(400).json({ error: `${key} must be a string` });
    }
  }
  try {
    const source = await addPluginSource({ location, ref, name });
    broadcast({ type: 'plugins:changed' });
    res.status(201).json(source);
  } catch (error) {
    sendPluginError(res, error, next);
  }
});

app.post('/api/plugins/sources/:id/refresh', async (req, res, next) => {
  try {
    const source = await refreshPluginSource(param(req, 'id'));
    broadcast({ type: 'plugins:changed' });
    res.json(source);
  } catch (error) {
    broadcast({ type: 'plugins:changed' });
    sendPluginError(res, error, next);
  }
});

app.delete('/api/plugins/sources/:id', (req, res, next) => {
  try {
    const affected = deletePluginSource(param(req, 'id'));
    broadcast({ type: 'plugins:changed' });
    for (const sessionId of affected) {
      const session = getSession(sessionId);
      if (session) broadcast({ type: 'session:updated', session });
    }
    res.json({ ok: true });
  } catch (error) {
    sendPluginError(res, error, next);
  }
});

function pluginTarget(req: express.Request, res: express.Response) {
  const session = getSession(param(req, 'id'));
  if (!session) {
    res.status(404).json({ error: 'Not found' });
    return null;
  }
  if (session.copilot_app_managed === 1) {
    res.status(409).json({
      error: 'Plugins are externally managed',
      detail: 'This session is managed by GitHub Copilot, so AI Space cannot choose its launch plugins.',
    });
    return null;
  }
  const { sourceId, name } = req.body ?? {};
  if (typeof sourceId !== 'string' || !sourceId || typeof name !== 'string' || !name) {
    res.status(400).json({ error: 'sourceId and name are required' });
    return null;
  }
  return { sessionId: session.id, sourceId, name };
}

app.post('/api/sessions/:id/plugins', (req, res, next) => {
  const target = pluginTarget(req, res);
  if (!target) return;
  try {
    attachPlugin(target.sessionId, target.sourceId, target.name);
    const session = getSession(target.sessionId);
    broadcast({ type: 'session:updated', session });
    res.json(session);
  } catch (error) {
    sendPluginError(res, error, next);
  }
});

app.delete('/api/sessions/:id/plugins', (req, res) => {
  const target = pluginTarget(req, res);
  if (!target) return;
  detachPlugin(target.sessionId, target.sourceId, target.name);
  const session = getSession(target.sessionId);
  broadcast({ type: 'session:updated', session });
  res.json(session);
});

// --- Skills one session gets, with per-session on/off switches ---

app.get('/api/sessions/:id/skills', (req, res) => {
  const session = getSession(req.params.id);
  if (!session || session.kind === 'document') return res.status(404).json({ error: 'Session not found' });
  res.json(listSessionSkills(session.id));
});

app.put('/api/sessions/:id/skills/:name', (req, res) => {
  const session = getSession(req.params.id);
  if (!session || session.kind === 'document') return res.status(404).json({ error: 'Session not found' });
  const { enabled } = req.body ?? {};
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be true or false' });
  const skill = listSessionSkills(session.id).find((item) => item.name === req.params.name);
  if (!skill) return res.status(404).json({ error: 'This session does not have that skill' });
  if (!skill.switchable) {
    return res.status(400).json({ error: 'Plugin skills come with their plugin. Detach the plugin to remove them.' });
  }
  setSessionSkillEnabled(session.id, skill.name, enabled);
  syncWorkspace(session.id);
  broadcast({ type: 'session-skills:changed', sessionIds: [session.id] });
  res.json(listSessionSkills(session.id));
});

// --- Skills ---

app.get('/api/skills', (_req, res) => {
  res.json(getAllSkills());
});

app.post('/api/skills', (req, res) => {
  const { name, description, content } = req.body;
  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'name must be a non-empty string' });
  }
  for (const [key, value] of Object.entries({ description, content })) {
    if (value !== undefined && value !== null && typeof value !== 'string') {
      return res.status(400).json({ error: `${key} must be a string` });
    }
  }

  const skill = createSkill({ name, description, content });
  broadcast({ type: 'skills:changed' });
  res.status(201).json(skill);
});

/** Editing a skill rewrites it into every session whose tab offers it. */
app.patch('/api/skills/:id', (req, res) => {
  const { name, description, content } = req.body;
  if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
    return res.status(400).json({ error: 'name must be a non-empty string' });
  }
  for (const [key, value] of Object.entries({ description, content })) {
    if (value !== undefined && value !== null && typeof value !== 'string') {
      return res.status(400).json({ error: `${key} must be a string` });
    }
  }

  const skillId = param(req, 'id');
  const affected = [...new Set([...getSessionIdsUsingSkill(skillId), ...getSessionIdsUsingContainerSkill(skillId)])];
  const skill = updateSkill(skillId, { name, description, content });
  if (!skill) return res.status(404).json({ error: 'Not found' });

  for (const sessionId of affected) syncWorkspace(sessionId);
  broadcast({ type: 'skills:changed' });
  broadcastSessionContextChanged(affected);
  res.json(skill);
});

app.delete('/api/skills/:id', (req, res) => {
  const skillId = param(req, 'id');
  const affected = [...new Set([...getSessionIdsUsingSkill(skillId), ...getSessionIdsUsingContainerSkill(skillId)])];
  if (!deleteSkill(skillId)) return res.status(404).json({ error: 'Not found' });

  // The tab_skills rows cascaded away, so those workspaces lose the skill file
  for (const sessionId of affected) syncWorkspace(sessionId);
  broadcast({ type: 'skills:changed' });
  broadcast({ type: 'tabs:changed' });
  broadcastSessionContextChanged(affected);
  res.json({ ok: true });
});

/** The skills this tab attaches to every one of its sessions. */
app.put('/api/tabs/:id/skills', (req, res) => {
  const { skillIds } = req.body;
  if (!Array.isArray(skillIds) || skillIds.some((id) => typeof id !== 'string')) {
    return res.status(400).json({ error: 'skillIds must be an array of strings' });
  }

  const tabId = param(req, 'id');
  if (!getAllTabs().some((t) => t.id === tabId)) {
    return res.status(404).json({ error: 'Not found' });
  }

  setTabSkills(tabId, skillIds);
  const sessionIds = getSessionIdsOnTab(tabId);
  for (const sessionId of sessionIds) syncWorkspace(sessionId);
  broadcast({ type: 'tabs:changed' });
  broadcastSessionContextChanged(sessionIds);
  res.json(getAllTabs().find((t) => t.id === tabId));
});


/** The skills this skills container attaches to its member sessions. */
app.get('/api/containers/:id/skills', (req, res) => {
  const container = getContainer(param(req, 'id'));
  if (!container) return res.status(404).json({ error: 'Not found' });
  if (container.kind !== 'skills') {
    return res.status(400).json({ error: 'Only skills containers have skills.' });
  }
  res.json(getContainerSkills(container.id));
});

app.put('/api/containers/:id/skills', (req, res) => {
  const { skillIds } = req.body;
  if (!Array.isArray(skillIds) || skillIds.some((id) => typeof id !== 'string')) {
    return res.status(400).json({ error: 'skillIds must be an array of strings' });
  }

  const container = getContainer(param(req, 'id'));
  if (!container) return res.status(404).json({ error: 'Not found' });
  if (container.kind !== 'skills') {
    return res.status(400).json({ error: 'Only skills containers have skills.' });
  }

  setContainerSkills(container.id, skillIds);
  for (const sessionId of container.session_ids) syncWorkspace(sessionId);
  const updated = getContainer(container.id)!;
  broadcast({ type: 'container:updated', container: updated });
  broadcast({ type: 'containers:changed' });
  broadcastSessionContextChanged(container.session_ids);
  res.json(updated);
});

app.post('/api/containers/:id/skills/:skillId', (req, res) => {
  const container = getContainer(param(req, 'id'));
  if (!container) return res.status(404).json({ error: 'Not found' });
  if (container.kind !== 'skills') {
    return res.status(400).json({ error: 'Only skills containers have skills.' });
  }
  const skillIds = [...new Set([...container.skill_ids, param(req, 'skillId')])];
  setContainerSkills(container.id, skillIds);
  for (const sessionId of container.session_ids) syncWorkspace(sessionId);
  const updated = getContainer(container.id)!;
  broadcast({ type: 'container:updated', container: updated });
  broadcast({ type: 'containers:changed' });
  broadcastSessionContextChanged(container.session_ids);
  res.status(201).json(updated);
});

app.delete('/api/containers/:id/skills/:skillId', (req, res) => {
  const container = getContainer(param(req, 'id'));
  if (!container) return res.status(404).json({ error: 'Not found' });
  if (container.kind !== 'skills') {
    return res.status(400).json({ error: 'Only skills containers have skills.' });
  }
  setContainerSkills(container.id, container.skill_ids.filter((id) => id !== param(req, 'skillId')));
  for (const sessionId of container.session_ids) syncWorkspace(sessionId);
  const updated = getContainer(container.id)!;
  broadcast({ type: 'container:updated', container: updated });
  broadcast({ type: 'containers:changed' });
  broadcastSessionContextChanged(container.session_ids);
  res.json(updated);
});

// --- Repositories ---

app.get('/api/repos', (_req, res) => {
  res.json(getAllRepos());
});

/**
 * Link a repository.
 *
 * The repo is scanned for the instruction files Copilot itself reads, and any
 * agents and skills it ships are imported into the shared library. Importing is
 * additive and idempotent: an agent or skill whose name already exists is left
 * alone rather than overwritten, so a local edit is never clobbered by re-adding
 * the repo.
 */
app.post('/api/repos', async (req, res, next) => {
  try {
  const { path: rawInput } = req.body;
  if (typeof rawInput !== 'string' || !rawInput.trim()) {
    return res.status(400).json({ error: 'path must be a non-empty string' });
  }

  const scan = await scanRepo(rawInput);

  if (typeof scan === 'string') {
    const failures: Record<string, { status: number; error: string; detail: string }> = {
      not_found: {
        status: 404,
        error: 'No such directory',
        detail: `Nothing at ${resolveRepoPath(rawInput)}`,
      },
      not_a_directory: {
        status: 400,
        error: 'Path is not a directory',
        detail: resolveRepoPath(rawInput),
      },
      unsupported_url: {
        status: 400,
        error: 'Unsupported repository URL',
        detail: 'Use a local path, an Azure DevOps _git URL, or a github.com URL.',
      },
      ado_auth_unavailable: {
        status: 401,
        error: 'Azure DevOps sign-in unavailable',
        detail: 'Could not get a token from the Azure CLI. Run `az login` and try again.',
      },
      remote_unreadable: {
        status: 404,
        error: 'Repository could not be read',
        detail: 'It may not exist, or the signed-in account may lack access to it.',
      },
    };
    const failure = failures[scan];
    return res.status(failure.status).json(failure);
  }

  const repo = upsertRepo(scan);
  const affectedSessions = getSessionIdsUsingRepo(repo.id);

  const existingAgents = new Set(getAllAgents().map((a) => a.name.toLowerCase()));
  const importedAgents: string[] = [];
  for (const agent of scan.agents) {
    if (existingAgents.has(agent.name.toLowerCase())) continue;
    createAgent({
      name: agent.name,
      description: agent.description ?? `From ${scan.name}`,
      persona: agent.description ?? `You are the ${agent.name} agent.`,
      focus: agent.body.slice(0, 2000) || null,
    });
    existingAgents.add(agent.name.toLowerCase());
    importedAgents.push(agent.name);
  }

  const existingSkills = new Set(getAllSkills().map((s) => s.name.toLowerCase()));
  const importedSkills: string[] = [];
  for (const skill of scan.skills) {
    if (existingSkills.has(skill.name.toLowerCase())) continue;
    createSkill({
      name: skill.name,
      description: skill.description ?? `From ${scan.name}`,
      content: skill.body || null,
    });
    existingSkills.add(skill.name.toLowerCase());
    importedSkills.push(skill.name);
  }

  if (importedAgents.length > 0) broadcast({ type: 'agents:changed' });
  if (importedSkills.length > 0) broadcast({ type: 'skills:changed' });
  for (const sessionId of affectedSessions) syncWorkspace(sessionId);
  broadcast({ type: 'repos:changed' });
  broadcastSessionContextChanged(affectedSessions);
  void refreshAndBroadcastSessionBranches(affectedSessions);

  res.status(201).json({
    repo,
    imported: {
      agents: importedAgents,
      skills: importedSkills,
      agentsFound: scan.agents.length,
      skillsFound: scan.skills.length,
    },
  });
  } catch (err) {
    // Hand async failures to the error middleware instead of rejecting
    next(err);
  }
});

app.delete('/api/repos/:id', (req, res) => {
  const repoId = param(req, 'id');
  const affected = getSessionIdsUsingRepo(repoId);
  if (!deleteRepo(repoId)) return res.status(404).json({ error: 'Not found' });

  for (const sessionId of affected) syncWorkspace(sessionId);
  broadcast({ type: 'repos:changed' });
  broadcast({ type: 'tabs:changed' });
  broadcastSessionContextChanged(affected);
  void refreshAndBroadcastSessionBranches(affected);
  res.json({ ok: true });
});

/** The repositories this project works in. */
app.put('/api/tabs/:id/repos', (req, res) => {
  const { repoIds } = req.body;
  if (!Array.isArray(repoIds) || repoIds.some((id) => typeof id !== 'string')) {
    return res.status(400).json({ error: 'repoIds must be an array of strings' });
  }

  const tabId = param(req, 'id');
  if (!getAllTabs().some((t) => t.id === tabId)) {
    return res.status(404).json({ error: 'Not found' });
  }

  setTabRepos(tabId, repoIds);
  const sessionIds = getSessionIdsOnTab(tabId);
  for (const sessionId of sessionIds) syncWorkspace(sessionId);
  broadcast({ type: 'tabs:changed' });
  broadcastSessionContextChanged(sessionIds);
  void refreshAndBroadcastSessionBranches(sessionIds);
  res.json(getAllTabs().find((t) => t.id === tabId));
});

// --- Shared memory (container scoped) ---

app.get('/api/containers/:id/memory', (req, res) => {
  const container = getContainer(req.params.id);
  if (!container) return res.status(404).json({ error: 'Not found' });
  if (!containerSupportsSharedMemory(container)) {
    return res.status(403).json({ error: 'This container does not support shared memory.' });
  }
  res.json(getSharedMemory(req.params.id));
});

app.put('/api/containers/:id/memory/:key', (req, res) => {
  const container = getContainer(req.params.id);
  if (!container) return res.status(404).json({ error: 'Not found' });
  if (!containerSupportsSharedMemory(container)) {
    return res.status(403).json({ error: 'This container does not support shared memory.' });
  }
  const { value } = req.body;
  if (typeof value !== 'string') {
    return res.status(400).json({ error: 'value must be a string' });
  }
  const entry = setSharedMemory(req.params.id, req.params.key, value, null);
  broadcastMemoryUpdated(req.params.id);
  res.json(entry);
});

app.delete('/api/containers/:id/memory/:key', (req, res) => {
  const container = getContainer(req.params.id);
  if (!container) return res.status(404).json({ error: 'Not found' });
  if (!containerSupportsSharedMemory(container)) {
    return res.status(403).json({ error: 'This container does not support shared memory.' });
  }
  if (!deleteSharedMemory(req.params.id, req.params.key)) {
    return res.status(404).json({ error: 'Not found' });
  }
  broadcastMemoryUpdated(req.params.id);
  res.json({ ok: true });
});

// Copilot sessions
app.get('/api/copilot-sessions', (_req, res) => {
  const sessions = listCopilotSessions();
  res.json(sessions);
});

app.post('/api/copilot-app/sync', (req, res) => {
  const activeSessionId = req.body?.activeSessionId;
  if (
    activeSessionId !== undefined &&
    activeSessionId !== null &&
    !isCopilotSessionId(activeSessionId)
  ) {
    return res.status(400).json({ error: 'activeSessionId must be a Copilot session UUID' });
  }

  const result = syncCopilotApp(activeSessionId);
  broadcastCopilotSync(result);
  res.status(result.available ? 200 : 503).json(result);
});

/**
 * Identify the caller when it presents an agent token, and enforce the
 * boundary rules for that session. Callers without an agent token have already
 * passed the local control-plane capability middleware.
 */
/** Read the agent token header, normalising Express's string | string[] typing. */
function readToken(req: express.Request): string | null {
  const raw = req.header('X-CLI-Manager-Token');
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value && value.trim() ? value.trim() : null;
}

/** Read a route parameter as a plain string. */
function param(req: express.Request, name: string): string {
  const raw = (req.params as Record<string, string | string[]>)[name];
  return Array.isArray(raw) ? raw[0] : raw;
}

function enforceCopilotAccess(req: express.Request, res: express.Response): boolean {
  const token = readToken(req);
  if (!token) return true;

  const requester = getSessionByToken(token);
  if (!requester) {
    res.status(401).json({ error: 'Invalid session token' });
    return false;
  }
  if (!canAccessCopilotSession(requester.id, param(req, 'id'))) {
    res.status(403).json({
      error: 'Access denied',
      reason: 'No sharing link grants this session access to that conversation.',
    });
    return false;
  }
  return true;
}

app.get('/api/copilot-sessions/:id/turns', (req, res) => {
  if (!enforceCopilotAccess(req, res)) return;
  if (!copilotSessionExists(req.params.id)) {
    return res.status(404).json({ error: 'Unknown conversation' });
  }
  const token = readToken(req);
  const requester = token ? getSessionByToken(token) : null;
  const cutoff = requester ? getForkHistoryLimit(requester.id, req.params.id) : null;
  res.json(getCopilotSessionTurns(req.params.id, cutoff === null ? 100 : 500, cutoff, cutoff !== null));
});

app.get('/api/copilot-sessions/:id/summary', (req, res) => {
  if (!enforceCopilotAccess(req, res)) return;
  if (!copilotSessionExists(req.params.id)) {
    return res.status(404).json({ error: 'Unknown conversation' });
  }
  res.json({ summary: getCopilotSessionSummary(req.params.id) });
});

// --- Agent-facing API (token scoped, boundary enforced) ---

function requireAgent(req: express.Request, res: express.Response) {
  const token = readToken(req);
  if (!token) {
    res.status(401).json({ error: 'Missing X-CLI-Manager-Token header' });
    return null;
  }
  const session = getSessionByToken(token);
  if (!session) {
    res.status(401).json({ error: 'Invalid session token' });
    return null;
  }
  return session;
}

function broadcastMachines(): void {
  broadcast({ type: 'machines:updated', machines: listMachines() });
}

let machinesBroadcastTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleMachinesBroadcast(): void {
  if (machinesBroadcastTimer) return;
  machinesBroadcastTimer = setTimeout(() => {
    machinesBroadcastTimer = null;
    broadcastMachines();
  }, 150);
}

function machineErrorResponse(res: express.Response, error: unknown): boolean {
  if (error instanceof MachineError) {
    res.status(error.status).json({ error: error.message });
    return true;
  }
  return false;
}

type PairingTarget = { url: string; token: string | null; tunnelId: string | null; local: boolean };

/** Where a new runner should connect: the tunnel when it is on, else this computer only. */
async function pairingTarget(): Promise<PairingTarget> {
  const status = await getRemoteAccessStatus();
  if (status.enabled) {
    const url = getTunnelUrl();
    const token = getConnectToken();
    if (status.hosting !== 'on' || !url || !token) {
      throw new MachineError('Remote access is still starting. Try again in a few seconds.', 409);
    }
    return { url, token, tunnelId: status.tunnelId, local: false };
  }
  if (!gatewayPort) throw new MachineError('The remote machine gateway is not running.', 409);
  return { url: `http://127.0.0.1:${gatewayPort}`, token: null, tunnelId: null, local: true };
}

const pairingFor = (name: string, secret: string, target: PairingTarget) =>
  buildPairing(name, secret, target.url, target.token, target.local, target.tunnelId);

app.get('/api/machines', async (_req, res, next) => {
  try {
    res.json({ machines: listMachines(), remoteAccess: await getRemoteAccessStatus(_req.query.refresh === '1') });
  } catch (error) { next(error); }
});

app.post('/api/machines', async (req, res, next) => {
  try {
    const target = await pairingTarget();
    const { machine, secret } = createMachine(req.body?.name);
    res.status(201).json({ machine, pairing: pairingFor(machine.name, secret, target) });
  } catch (error) {
    if (!machineErrorResponse(res, error)) next(error);
  }
});

app.post('/api/machines/:id/pair', async (req, res, next) => {
  try {
    const target = await pairingTarget();
    const { machine, secret } = resetMachineSecret(req.params.id);
    res.json({ machine, pairing: pairingFor(machine.name, secret, target) });
  } catch (error) {
    if (!machineErrorResponse(res, error)) next(error);
  }
});

app.patch('/api/machines/:id', (req, res, next) => {
  try {
    res.json(renameMachine(req.params.id, req.body?.name));
  } catch (error) {
    if (!machineErrorResponse(res, error)) next(error);
  }
});

app.delete('/api/machines/:id', (req, res, next) => {
  try {
    if (getMachine(req.params.id)) forgetCodespace(req.params.id);
    const moved = deleteMachine(req.params.id);
    for (const id of moved) {
      const session = getSession(id);
      if (session) broadcast({ type: 'session:updated', session });
    }
    res.json({ ok: true, moved });
  } catch (error) {
    if (!machineErrorResponse(res, error)) next(error);
  }
});

// --- GitHub Codespaces as machines (AI Space connects them over gh) ---

app.get('/api/codespaces', async (_req, res) => {
  try {
    res.json({ available: true, codespaces: await listCodespaces() });
  } catch (error) {
    res.json({ available: false, error: error instanceof Error ? error.message : String(error), codespaces: [] });
  }
});

app.post('/api/codespaces', async (req, res, next) => {
  try {
    const machineId = await addCodespace(req.body?.name);
    if (req.body?.connect !== false) connectCodespace(machineId);
    res.status(201).json({ machine: getMachine(machineId) });
  } catch (error) {
    if (!machineErrorResponse(res, error)) next(error);
  }
});

app.post('/api/codespaces/:machineId/connect', (req, res, next) => {
  try {
    connectCodespace(req.params.machineId);
    res.json({ machine: getMachine(req.params.machineId) });
  } catch (error) {
    if (!machineErrorResponse(res, error)) next(error);
  }
});

app.post('/api/codespaces/:machineId/disconnect', (req, res, next) => {
  try {
    if (!codespaceView(req.params.machineId)) throw new MachineError('Codespace machine not found.', 404);
    disconnectCodespace(req.params.machineId);
    res.json({ machine: getMachine(req.params.machineId) });
  } catch (error) {
    if (!machineErrorResponse(res, error)) next(error);
  }
});

app.post('/api/codespaces/:machineId/stop', async (req, res, next) => {
  try {
    await stopCodespace(req.params.machineId);
    res.json({ machine: getMachine(req.params.machineId) });
  } catch (error) {
    if (!machineErrorResponse(res, error)) next(error);
  }
});

app.post('/api/remote-access/sign-in', async (req, res, next) => {
  try {
    res.json(await startSignIn(req.body?.provider === 'github' ? 'github' : 'microsoft'));
  } catch (error) { next(error); }
});

app.delete('/api/remote-access/sign-in', (_req, res) => {
  cancelSignIn();
  res.json({ ok: true });
});

app.put('/api/remote-access', async (req, res, next) => {
  try {
    if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be true or false' });
    res.json(await setRemoteAccessEnabled(req.body.enabled));
  } catch (error) { next(error); }
});

app.use('/api/messaging', messagingRouter());
app.use('/api/agent/messages', agentMessagingRouter(canCognitionManageNode, nodeRunBlocker));
app.use('/api/hubs', hubsRouter());
app.use('/api/teams', teamsRouter());
function broadcastGraphEvent(event: GraphEvent): void {
  broadcast({ type: 'graph-event:created', event });
}

app.get('/api/graph-events', (req, res) => {
  const tabId = typeof req.query.tabId === 'string' && req.query.tabId ? req.query.tabId : null;
  res.json(listGraphEvents(tabId));
});

app.use('/api/agent/hubs', agentHubsRouter(canCognitionManageNode, broadcastGraphEvent, nodeRunBlocker));
app.use('/api/queues', queuesRouter());
app.use('/api/agent/queues', agentQueuesRouter(canCognitionManageNode, broadcastGraphEvent));
app.use('/api/triggers', triggersRouter());
app.use('/api/agent/triggers', agentTriggersRouter());
app.use('/api/databases', databasesRouter());
app.use('/api/remote-databases', remoteDatabasesRouter());
app.use('/api/agent/databases', agentDatabasesRouter(canCognitionManageNode, broadcastGraphEvent));
app.use('/api/functions', functionsRouter());
app.use('/api/agent/functions', agentFunctionsRouter());
app.use('/api/sources', sourcesRouter());
app.use('/api/agent/sources', agentSourcesRouter());
app.use('/api/agent/mcp', agentMcpRouter());
app.use('/api/hooks', express.text({ type: ['text/*'], limit: '256kb' }), webhookRouter());

app.use('/api/agent/cognition', cognitionRouter((change) => {
  const affected = workspaceContextConsumersFor(change.sessionIds);
  for (const id of affected) {
    syncWorkspace(id);
    const session = getSession(id);
    if (session) {
      if (change.createdSessionIds.includes(id)) broadcast({ type: 'session:created', session });
      else broadcast({ type: 'session:updated', session });
      if (change.renamedSessionIds.includes(id)) retitleTerminal(id, session.name);
    }
  }
  for (const link of change.links) broadcast({ type: 'link:created', link });
  for (const id of change.removedLinkIds) broadcast({ type: 'link:deleted', id, sessionIds: change.sessionIds });
  if (change.containersChanged) broadcast({ type: 'containers:changed' });
  if (change.createdSessionIds.length > 0) broadcast({ type: 'tabs:changed' });
  broadcastSessionContextChanged(affected);
}, broadcastGraphEvent));

app.get('/api/agent/whoami', (req, res) => {
  const session = requireAgent(req, res);
  if (!session) return;
  res.json({
    session_id: session.id,
    name: session.name,
    status: session.status,
    copilot_session_id: session.copilot_session_id,
    agents: session.agents.map(a => ({ name: a.agent_name, role: a.role })),
    machine: whoamiMachine(session.machine_id),
  });
});

function whoamiMachine(machineId: string | null | undefined) {
  const machine = machineId ? getMachine(machineId) : null;
  return machine
    ? { id: machine.id, name: machine.name, platform: machine.info.platform ?? null, hostname: machine.info.hostname ?? null }
    : null;
}

app.get('/api/agent/machines', (req, res) => {
  const session = requireAgent(req, res);
  if (!session) return;
  res.json({
    current: session.machine_id ?? null,
    machines: listMachines().map((machine) => ({
      id: machine.id, name: machine.name, online: machine.online,
      platform: machine.info.platform ?? null, hostname: machine.info.hostname ?? null,
      release: machine.info.release ?? null,
      // A codespace starts when work arrives, so it can be used while offline.
      codespace: machine.codespace
        ? { name: machine.codespace.name, repository: machine.codespace.repository, repoPath: machine.codespace.repoPath, startsOnDemand: true }
        : null,
    })),
  });
});

app.get('/api/agent/context', (req, res) => {
  const session = requireAgent(req, res);
  if (!session) return;
  res.json(resolveLinkedContext(session.id));
});

app.get('/api/agent/links', (req, res) => {
  const session = requireAgent(req, res);
  if (!session) return;
  const links = getAllContextLinks().filter(
    l =>
      (l.source_session_id === session.id || l.target_session_id === session.id) &&
      canSessionsRelate(l.source_session_id, l.target_session_id)
  );
  res.json(links.map(l => ({
    ...l,
    direction: l.target_session_id === session.id ? 'incoming' : 'outgoing',
  })));
});

app.get('/api/agent/worktree', (req, res) => {
  const session = requireAgent(req, res);
  if (!session) return;
  res.json(getWorktreeForSession(session.id));
});

/** Shared memory is only reachable through the session's own container. */
function agentContainer(req: express.Request, res: express.Response) {
  const session = requireAgent(req, res);
  if (!session) return null;

  const containerId = getSessionContainerId(session.id);
  if (!containerId) {
    res.status(404).json({
      error: 'No shared memory',
      reason: 'This session does not belong to a container.',
    });
    return null;
  }
  const container = getContainer(containerId);
  if (!container || !containerSupportsSharedMemory(container)) {
    res.status(404).json({
      error: 'No shared memory',
      reason: 'This session belongs to a container that does not expose shared memory.',
    });
    return null;
  }
  return { session, containerId };
}

app.get('/api/agent/memory', (req, res) => {
  const ctx = agentContainer(req, res);
  if (!ctx) return;
  res.json(getSharedMemory(ctx.containerId));
});

app.put('/api/agent/memory/:key', (req, res) => {
  const ctx = agentContainer(req, res);
  if (!ctx) return;

  const { value } = req.body;
  if (typeof value !== 'string') {
    return res.status(400).json({ error: 'value must be a string' });
  }

  const entry = setSharedMemory(ctx.containerId, param(req, 'key'), value, ctx.session.id);
  broadcastMemoryUpdated(ctx.containerId);
  res.json(entry);
});

app.delete('/api/agent/memory/:key', (req, res) => {
  const ctx = agentContainer(req, res);
  if (!ctx) return;
  if (!deleteSharedMemory(ctx.containerId, param(req, 'key'))) {
    return res.status(404).json({ error: 'Not found' });
  }
  broadcastMemoryUpdated(ctx.containerId);
  res.json({ ok: true });
});

/**
 * Markdown documents for agents. A session may write a document it feeds
 * (session -> document relationship, created automatically when the agent
 * creates the document) and read documents shared with it. Boundaries apply.
 */
function agentDocumentAccess(sessionId: string, documentId: string): 'write' | 'read' | null {
  if (getSession(documentId)?.kind !== 'document' || !canSessionsRelate(sessionId, documentId)) return null;
  const pair = getAllContextLinks().filter((link) =>
    (link.source_session_id === sessionId && link.target_session_id === documentId)
    || (link.source_session_id === documentId && link.target_session_id === sessionId));
  if (pair.some((link) => link.link_type === 'boundary')) return null;
  if (pair.some((link) => link.source_session_id === sessionId && link.link_type !== 'worktree')) return 'write';
  const shared = [...getIncomingLinks(sessionId), ...getContainerSources(sessionId)]
    .some((link) => link.source_session_id === documentId);
  return shared ? 'read' : null;
}

function agentDocumentView(documentId: string, access: 'write' | 'read', includeContent: boolean) {
  const document = getDocument(documentId);
  return {
    id: document.session_id,
    name: document.name,
    version: document.version,
    access: document.source ? 'read' as const : access,
    ...(document.source ? { follows_file: document.source.path } : {}),
    updated_at: document.updated_at,
    ...(includeContent ? { content: document.content } : {}),
  };
}

function broadcastDocumentChange(documentId: string): void {
  const session = getSession(documentId);
  if (!session) return;
  broadcast({ type: 'session:updated', session });
  broadcastSessionContextChanged(contextConsumersFor([documentId]));
}

app.get('/api/agent/documents', (req, res) => {
  const session = requireAgent(req, res);
  if (!session) return;
  const documents = getAllSessions()
    .filter((candidate) => candidate.kind === 'document')
    .map((candidate) => ({ id: candidate.id, access: agentDocumentAccess(session.id, candidate.id) }))
    .filter((candidate): candidate is { id: string; access: 'write' | 'read' } => candidate.access !== null)
    .map((candidate) => agentDocumentView(candidate.id, candidate.access, false));
  res.json(documents);
});

app.post('/api/agent/documents', (req, res, next) => {
  try {
    const session = requireAgent(req, res);
    if (!session) return;
    if (session.kind === 'document') return res.status(403).json({ error: 'Documents cannot create documents' });
    const { name, content } = req.body ?? {};
    const document = createDocument({
      name, content: content ?? '', tabId: session.tab_id ?? undefined, ...nodePositionBeside(session, 'document'),
    });
    const { link } = attachNewNode(session.id, document.session_id, session.id, document.session_id, 'summary');
    if (autoFileDocument(session.id, document.session_id)) messagingChanged();
    rememberCognitionResource(session.id, document.session_id, 'node');
    if (link) rememberCognitionResource(session.id, link.id, 'link');
    try {
      broadcastGraphEvent(recordGraphEvent({
        tab_id: session.tab_id ?? null, actor_session_id: session.id, actor_name: session.name,
        action: 'create_document', target_id: document.session_id, target_name: document.name,
        summary: `wrote document "${document.name}"`,
      }));
    } catch (error) {
      console.warn('[documents] Could not record graph event:', error);
    }
    res.status(201).json({ ...agentDocumentView(document.session_id, link ? 'write' : 'read', false), linked: !!link });
  } catch (error) { next(error); }
});

app.get('/api/agent/documents/:docId', (req, res) => {
  const session = requireAgent(req, res);
  if (!session) return;
  const access = agentDocumentAccess(session.id, param(req, 'docId'));
  if (!access) {
    return res.status(403).json({ error: 'Access denied', reason: 'No relationship shares this document with your session.' });
  }
  res.json(agentDocumentView(param(req, 'docId'), access, true));
});

app.put('/api/agent/documents/:docId', (req, res, next) => {
  try {
    const session = requireAgent(req, res);
    if (!session) return;
    const documentId = param(req, 'docId');
    const access = agentDocumentAccess(session.id, documentId);
    if (access !== 'write') {
      return res.status(403).json({
        error: 'Access denied',
        reason: access ? 'You can read this document but not edit it. Only sessions that feed a document (session -> document relationship) can edit it.'
          : 'No relationship shares this document with your session.',
      });
    }
    const { content, version, name } = req.body ?? {};
    saveDocument(documentId, { content, version, ...(name !== undefined ? { name } : {}) });
    broadcastDocumentChange(documentId);
    res.json(agentDocumentView(documentId, access, false));
  } catch (error) { next(error); }
});

// Link an AI Space session to a Copilot session
app.patch('/api/sessions/:id/copilot-link', async (req, res, next) => {
  try {
  const { copilotSessionId } = req.body;

  if (copilotSessionId !== null && typeof copilotSessionId !== 'string') {
    return res.status(400).json({ error: 'copilotSessionId must be a string or null' });
  }

  // Reject ids that do not exist, so a typo can never look like an empty session
  if (copilotSessionId) {
    if (!isStoreAvailable()) {
      return res.status(503).json({ error: 'The conversation history is not readable' });
    }
    if (!copilotSessionExists(copilotSessionId)) {
      return res.status(404).json({
        error: 'Unknown conversation',
        detail: `No Copilot or Claude conversation with id ${copilotSessionId} exists on this computer.`,
      });
    }
  }

  const session = updateSession(req.params.id, { copilot_session_id: copilotSessionId });
  if (!session) return res.status(404).json({ error: 'Not found' });

  const affectedContextSessions = workspaceContextConsumersFor([req.params.id]);
  for (const sessionId of affectedContextSessions) syncWorkspace(sessionId);
  clearSessionBranchInfo(req.params.id);
  const refreshed = await refreshSessionBranchInfo(req.params.id);
  const payload = refreshed.session ?? session;
  broadcast({ type: 'session:updated', session: payload });
  subagentSignatures.delete(req.params.id);
  subagentSnapshots.delete(req.params.id);
  copilotActivitySignatures.delete(req.params.id);
  broadcastSubagentSummary(req.params.id, true);
  broadcastSessionContextChanged(affectedContextSessions);
  scheduleSessionInvalidations('timeline', [req.params.id]);
  res.json(payload);
  } catch (err) {
    next(err);
  }
});

// Agents
app.get('/api/agents', (_req, res) => {
  res.json(getAllAgents());
});

app.post('/api/agents', (req, res) => {
  const { name, description, color, persona, focus, style } = req.body;
  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'name must be a non-empty string' });
  }
  for (const [key, value] of Object.entries({ description, color, persona, focus, style })) {
    if (value !== undefined && value !== null && typeof value !== 'string') {
      return res.status(400).json({ error: `${key} must be a string` });
    }
  }

  const agent = createAgent({ name, description, color, persona, focus, style });
  broadcast({ type: 'agents:changed' });
  res.status(201).json(agent);
});

/**
 * Edit an agent. Built-ins are editable so their personas can be tuned; only
 * deletion is reserved. Sessions already using the agent have their
 * instructions rewritten, since a rename also changes the launch slug.
 */
app.patch('/api/agents/:id', (req, res) => {
  const { name, description, color, persona, focus, style } = req.body;

  if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
    return res.status(400).json({ error: 'name must be a non-empty string' });
  }
  for (const [key, value] of Object.entries({ description, color, persona, focus, style })) {
    if (value !== undefined && value !== null && typeof value !== 'string') {
      return res.status(400).json({ error: `${key} must be a string` });
    }
  }

  const agentId = param(req, 'id');
  const affected = getSessionIdsUsingAgent(agentId);
  const agent = updateAgent(agentId, { name, description, color, persona, focus, style });
  if (!agent) return res.status(404).json({ error: 'Not found' });

  for (const sessionId of affected) {
    syncWorkspace(sessionId);
    broadcast({ type: 'session:updated', session: getSession(sessionId) });
  }
  broadcastSessionContextChanged(affected);
  broadcast({ type: 'agents:changed' });
  res.json(agent);
});

app.post('/api/agents/merge', (req, res) => {
  const { agentIds, name } = req.body;

  if (!Array.isArray(agentIds) || agentIds.some(id => typeof id !== 'string')) {
    return res.status(400).json({ error: 'agentIds must be an array of strings' });
  }
  if (name !== undefined && typeof name !== 'string') {
    return res.status(400).json({ error: 'name must be a string' });
  }

  const result = mergeAgents(agentIds, name);
  if (isMergeError(result)) {
    const status = result.error === 'unknown_agent' ? 404 : 400;
    return res.status(status).json(result);
  }

  broadcast({ type: 'agents:changed' });
  res.status(201).json(result);
});

app.delete('/api/agents/:id', (req, res) => {
  const agentId = param(req, 'id');
  const affected = getSessionIdsUsingAgent(agentId);

  const outcome = deleteAgent(agentId);
  if (outcome === 'not_found') return res.status(404).json({ error: 'Not found' });
  if (outcome === 'builtin') {
    return res.status(400).json({
      error: 'Built-in agents cannot be deleted',
      detail: 'Built-in roles are permanent. Custom and merged agents can be removed.',
    });
  }

  // The assignment cascaded away, so those sessions need fresh instructions
  for (const sessionId of affected) {
    syncWorkspace(sessionId);
    broadcast({ type: 'session:updated', session: getSession(sessionId) });
  }
  broadcastSessionContextChanged(affected);
  broadcast({ type: 'agents:changed' });
  broadcast({ type: 'tabs:changed' });
  res.json({ ok: true });
});

app.post('/api/sessions/:id/agents', (req, res) => {
  const { agentId, role } = req.body;
  const target = getSession(req.params.id);
  if (!target) return res.status(404).json({ error: 'Not found' });

  // Legacy projects can retain their implicit full roster. Every explicitly
  // configured pool, including an empty one, offers only its stored ids.
  const tab = getTabForSession(req.params.id);
  if (tab?.agent_pool_mode === 'selected' && !tab.agent_ids.includes(agentId)) {
    return res.status(400).json({
      error: 'Agent is not in this tab\'s pool',
      detail: `"${tab.name}" only offers a subset of the roster. Add the agent to the pool first.`,
    });
  }

  assignAgent(req.params.id, agentId, role || 'primary');
  syncWorkspace(req.params.id);
  const session = getSession(req.params.id);
  broadcast({ type: 'session:updated', session });
  broadcastSessionContextChanged([req.params.id]);
  res.json(session);
});

app.delete('/api/sessions/:id/agents/:agentId', (req, res) => {
  const target = getSession(req.params.id);
  if (!target) return res.status(404).json({ error: 'Not found' });

  unassignAgent(req.params.id, req.params.agentId);
  syncWorkspace(req.params.id);
  const session = getSession(req.params.id);
  broadcast({ type: 'session:updated', session });
  broadcastSessionContextChanged([req.params.id]);
  res.json(session);
});

// Context Links
app.get('/api/custom-definitions', (_req, res) => {
  res.json(getCustomDefinitionTemplates());
});

app.post('/api/custom-definitions', (req, res) => {
  const { template, created } = saveCustomDefinitionTemplate(req.body?.kind, req.body);
  if (created) broadcast({ type: 'custom-definitions:changed' });
  res.status(created ? 201 : 200).json(template);
});

app.delete('/api/custom-definitions/:id', (req, res) => {
  if (!deleteCustomDefinitionTemplate(req.params.id)) {
    return res.status(404).json({ error: 'Saved template not found' });
  }
  broadcast({ type: 'custom-definitions:changed' });
  res.json({ ok: true });
});

app.get('/api/context-links', (_req, res) => {
  res.json(getAllContextLinks());
});

app.post('/api/context-links', (req, res) => {
  const { sourceSessionId, targetSessionId, linkType, customDefinition } = req.body;
  const requestedType = linkType ?? 'full_history';

  if (typeof sourceSessionId !== 'string' || typeof targetSessionId !== 'string') {
    return res.status(400).json({ error: 'sourceSessionId and targetSessionId must be strings' });
  }
  if (!getSession(sourceSessionId) || !getSession(targetSessionId)) {
    return res.status(404).json({ error: 'Source or target session not found' });
  }
  if (sourceSessionId === targetSessionId) {
    return res.status(400).json({ error: 'A session cannot link to itself' });
  }
  if (!isContextLinkType(requestedType)) {
    return res.status(400).json({
      error: "linkType must be 'full_history', 'summary', 'boundary', 'worktree' or 'custom'",
    });
  }

  if (!canSessionsRelate(sourceSessionId, targetSessionId)) {
    const isolating =
      getIsolatingContainer(sourceSessionId) ?? getIsolatingContainer(targetSessionId);
    return res.status(400).json({
      error: 'Relationship crosses an isolation boundary',
      detail: `"${isolating?.name ?? 'Boundary container'}" only allows relationships between its own sessions.`,
    });
  }

  const { link, created } = createContextLink(sourceSessionId, targetSessionId, requestedType, customDefinition);

  const affectedWorkspaceIds = new Set([targetSessionId]);
  if (requestedType === 'worktree') {
    for (const id of getWorktreeForSession(sourceSessionId).groupSessionIds) {
      affectedWorkspaceIds.add(id);
    }
    for (const id of getWorktreeForSession(targetSessionId).groupSessionIds) {
      affectedWorkspaceIds.add(id);
    }
  }
  for (const id of affectedWorkspaceIds) syncWorkspace(id);
  if (created) {
    broadcast({ type: 'link:created', link });
    broadcastSessionContextChanged(
      [...affectedWorkspaceIds].filter((id) => id !== targetSessionId)
    );
  }

  res.status(created ? 201 : 200).json(link);
});

app.patch('/api/context-links/:id', (req, res) => {
  const link = updateCustomContextLink(req.params.id, req.body);
  if (!link) return res.status(404).json({ error: 'Relationship not found' });
  syncWorkspace(link.target_session_id);
  broadcast({ type: 'link:updated', link });
  res.json(link);
});

app.delete('/api/context-links/:id', (req, res) => {
  const existing = getAllContextLinks().find(l => l.id === req.params.id);
  const previouslyGrouped = existing?.link_type === 'worktree'
    ? getWorktreeForSession(existing.source_session_id).groupSessionIds
    : [];
  const ok = deleteContextLink(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Not found' });
  if (existing) {
    const affectedWorkspaceIds = new Set([existing.target_session_id, ...previouslyGrouped]);
    if (existing.link_type === 'worktree') {
      for (const id of getWorktreeForSession(existing.source_session_id).groupSessionIds) {
        affectedWorkspaceIds.add(id);
      }
      for (const id of getWorktreeForSession(existing.target_session_id).groupSessionIds) {
        affectedWorkspaceIds.add(id);
      }
    }
    for (const id of affectedWorkspaceIds) syncWorkspace(id);
    broadcastSessionContextChanged(
      [...affectedWorkspaceIds].filter((id) => id !== existing.target_session_id)
    );
  }
  broadcast({
    type: 'link:deleted',
    id: req.params.id,
    sessionIds: existing
      ? [existing.source_session_id, existing.target_session_id]
      : [],
  });
  res.json({ ok: true });
});

// Close a remote session's Copilot window on its machine
app.post('/api/sessions/:id/close-remote-terminal', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Not found' });
  if (!closeRemoteTerminal(session.id)) return res.status(409).json({ error: 'No Copilot terminal is open for this session on its machine.' });
  res.json({ ok: true });
});

// Open native terminal with Copilot (or focus existing one)
app.post('/api/sessions/:id/open-terminal', (req, res) => {
  openSessionTerminal(req.params.id, req.body?.prompt, res);
});

/** Reads an optional first prompt; sends a 400 and returns false when it is not usable. */
function readFirstPrompt(rawPrompt: unknown, res: any): string | null | false {
  if (rawPrompt === undefined || rawPrompt === null) return null;
  if (typeof rawPrompt !== 'string') { res.status(400).json({ error: 'prompt must be text' }); return false; }
  const prompt = cleanTypedText(rawPrompt).trim();
  if (prompt.length > MAX_FIRST_PROMPT) {
    res.status(400).json({ error: `The first prompt is too long (at most ${MAX_FIRST_PROMPT} characters).` });
    return false;
  }
  return prompt || null;
}

/**
 * Opens (or focuses) the session's Copilot terminal. A first prompt runs when
 * a new terminal starts; a terminal that is already open is only focused.
 */
function openSessionTerminal(sessionId: string, rawPrompt: unknown, res: any) {
  const session = getSession(sessionId);
  if (!session) return res.status(404).json({ error: 'Not found' });
  if (isMessageDeliveryRunning(session.id)) {
    return res.status(409).json({
      error: 'This session is reading its messages',
      detail: 'Wait for it to finish, or stop the delivery from Messages, then open it.',
    });
  }
  if (isCaptainAnswering(session.id)) {
    return res.status(409).json({
      error: 'The captain is answering a question',
      detail: 'Open the terminal when it finishes, or stop it from the Captain panel.',
    });
  }
  if (session.copilot_session_id && isConversationRunning(session.copilot_session_id)) {
    return res.status(409).json({
      error: 'A scheduled agent is working in this conversation',
      detail: 'Open the terminal when its run finishes, or stop it from Scheduled agents.',
    });
  }
  if (session.machine_id) {
    openTerminalOnMachine(session, rawPrompt, res);
    return;
  }

  const sessionName = session.name.replace(/[\\\"]/g, '');
  const typedPrompt = readFirstPrompt(rawPrompt, res);
  if (typedPrompt === false) return;
  // Only used when a new terminal starts; a focused one ignores it.
  const firstPrompt = withListenerStart(session.id, typedPrompt);

  if (process.platform === 'win32') {
    if (session.copilot_app_managed === 1) {
      return res.status(409).json({
        error: 'Copilot App sessions are not managed terminal sessions',
        detail: 'Open this conversation in GitHub Copilot instead.',
      });
    }
    if (session.terminal_runtime_state === 'starting') {
      return res.status(202).json({ ok: true, action: 'starting' });
    }
    if (hasManagedTerminalRuntime(session)) {
      if (!session.terminal_runtime_id) {
        return res.status(409).json({
          error: 'Tracked Windows runtime identity is unavailable',
          detail: 'Terminate the stale session state, then start the terminal again.',
        });
      }
      focusWindowsTerminal(session.terminal_runtime_id, res);
      return;
    }
    if (session.copilot_session_id && isSessionLive(session.copilot_session_id)) {
      return res.status(409).json({
        error: `This ${cliName(session.cli)} conversation is already live outside a managed terminal`,
        detail: 'Stop or focus that runtime manually before starting a new managed terminal.',
      });
    }
    spawnNewTerminal(sessionId, sessionName, res, firstPrompt);
    return;
  }

  if (process.platform !== 'darwin') {
    return res.status(501).json({
      error: 'Terminal launch is not supported on this platform',
      detail: 'Supported terminals are Terminal.app on macOS and Windows Terminal on Windows.',
    });
  }
  if (session.copilot_app_managed === 1) {
    return res.status(409).json({
      error: 'Copilot App sessions are not managed terminal sessions',
      detail: 'Open this conversation in GitHub Copilot instead.',
    });
  }

  const { execFile } = require('child_process');
  const existing = terminalWindows.get(sessionId);

  if (existing) {
    // Try to focus the existing window
    const focusScript = [
      'tell application "Terminal"',
      '  activate',
      '  try',
      `    set targetWindow to window id ${existing.windowId}`,
      '    set index of targetWindow to 1',
      '    return "focused"',
      '  on error',
      '    return "not_found"',
      '  end try',
      'end tell',
    ].join('\n');

    execOsascript(['-e', focusScript], (err: any, stdout: string) => {
      if (!err && stdout.trim() === 'focused') {
        console.log(`[terminal] Focused existing window for session ${sessionId}`);
        return res.json({ ok: true, action: 'focused' });
      }
      // Window gone — spawn new
      terminalWindows.delete(sessionId);
      spawnNewTerminal(sessionId, sessionName, res, firstPrompt);
    });

    return;
  }

  if (session.terminal_runtime_state === 'starting') {
    return res.status(202).json({ ok: true, action: 'starting' });
  }

  if (hasManagedTerminalRuntime(session)) {
    return res.status(409).json({
      error: 'Tracked Terminal.app runtime is unavailable',
      detail: 'Terminate the stale session state, then start the terminal again.',
    });
  }

  spawnNewTerminal(sessionId, sessionName, res, firstPrompt);
}

app.post('/api/sessions/:id/open-copilot', async (req, res, next) => {
  try {
    const session = getSession(req.params.id);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (sessionCli(session) === 'claude') {
      return res.status(409).json({ error: 'This session runs Claude Code. Open it with Open terminal instead.' });
    }
    if (!session.copilot_session_id) {
      return res.status(409).json({
        error: 'Session is not linked to Copilot',
        detail: 'Start this session once to create its Copilot conversation.',
      });
    }

    await openCopilotSession(session.copilot_session_id);
    res.json({ ok: true, action: 'opened-in-copilot', sessionId: session.copilot_session_id });
  } catch (err) {
    next(err);
  }
});

const MAX_FIRST_PROMPT = 16_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Opens the session's Copilot chat in a window on its remote machine. */
function openTerminalOnMachine(session: SessionWithAgents, rawPrompt: unknown, res: any) {
  if (rawPrompt !== undefined && rawPrompt !== null && typeof rawPrompt !== 'string') {
    return res.status(400).json({ error: 'prompt must be text' });
  }
  const prompt = typeof rawPrompt === 'string' ? cleanTypedText(rawPrompt).trim() : '';
  if (prompt.length > MAX_FIRST_PROMPT) {
    return res.status(400).json({ error: `The first prompt is too long (at most ${MAX_FIRST_PROMPT} characters).` });
  }
  if (session.copilot_app_managed === 1) {
    return res.status(409).json({ error: 'Copilot App sessions are not managed terminal sessions' });
  }
  if (sessionCli(session) === 'claude') {
    return res.status(409).json({ error: CLAUDE_REMOTE_UNSUPPORTED });
  }
  const firstPrompt = withListenerStart(session.id, prompt || null);
  syncWorkspace(session.id);
  // A fixed conversation id lets the terminal, messages and flows on that
  // machine all continue the same chat.
  let copilotSessionId = session.copilot_session_id;
  if (!copilotSessionId || !/^[A-Za-z0-9_-]+$/.test(copilotSessionId)) {
    copilotSessionId = randomUUID();
    const bound = updateSession(session.id, { copilot_session_id: copilotSessionId });
    if (bound) {
      const affected = workspaceContextConsumersFor([session.id]);
      for (const id of affected) syncWorkspace(id);
      broadcast({ type: 'session:updated', session: bound });
      broadcastSessionContextChanged(affected);
    }
  }
  let args: string[];
  try {
    const agentSlug = getPrimaryAgentSlug(toWorkspaceAgents(session));
    // The remote conversation's saved mode can't be read from here. A prompt
    // the user typed wins; otherwise an assisted session switches on start.
    const startPrompt = session.permission_mode === 'assisted' && prompt
      ? firstPrompt
      : interactiveFirstPrompt({ mode: session.permission_mode }, firstPrompt);
    args = [
      ...buildCopilotPermissionArgs({ mode: session.permission_mode, noAskUser: session.no_ask_user === 1 }),
      ...(agentSlug ? ['--agent', agentSlug] : []),
      `--session-id=${copilotSessionId}`,
      ...(startPrompt ? ['-i', startPrompt] : []),
    ];
  } catch (error) {
    return res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
  openRemoteTerminal(session.id, session.name, args, getWorkspaceDir(session.id)).then(
    () => {
      const machine = getMachine(session.machine_id!);
      console.log(`[terminal] Opened a Copilot terminal for session ${session.id} on ${machine?.name ?? session.machine_id}`);
      res.json({ ok: true, action: 'opened-remote', machine: machine?.name ?? null });
    },
    (error) => {
      const status = error instanceof MachineError ? error.status : 500;
      res.status(status).json({
        error: error instanceof Error ? error.message : String(error),
        ...(error instanceof MachineError && error.code ? { code: error.code } : {}),
      });
    },
  );
}

function spawnNewTerminal(sessionId: string, sessionName: string, res: any, firstPrompt?: string | null) {
  // Get session agents for workspace generation
  const session = getSession(sessionId);
  const agents = session ? toWorkspaceAgents(session) : [];

  // Use the same complete context path as every other workspace refresh so
  // opening a terminal cannot strip project, repository or isolation rules.
  syncWorkspace(sessionId);
  const workspaceDir = getWorkspaceDir(sessionId);

  // Resume the retained conversation after a terminal closes. New sessions
  // still start with their assigned primary agent.
  const agentSlug = getPrimaryAgentSlug(agents);
  const plugins = resolveSessionPluginLaunch(sessionId);
  const launchPermissions = {
    mode: session?.permission_mode ?? 'ask',
    noAskUser: session?.no_ask_user === 1,
    pluginKeys: plugins.keys,
    allowedPaths: session ? sessionAllowedDirs(session) : [],
  };
  const launchOptions = {
    assistedActive: launchPermissions.mode === 'assisted'
      && readCopilotPermissionMode(session?.copilot_session_id) === 'auto',
  };
  if (session && sessionCli(session) === 'claude') {
    // Claude Code takes the conversation id from us, so the card is linked
    // before the terminal opens; an existing transcript is resumed.
    let conversationId = session.copilot_session_id;
    if (!conversationId || !UUID_PATTERN.test(conversationId)) {
      conversationId = randomUUID();
      linkTerminalConversation(sessionId, conversationId);
    }
    const folderNote = projectFolderNote(launchPermissions.allowedPaths);
    const claudeOptions = {
      agentSlug,
      conversationId,
      resume: claudeConversationExists(conversationId),
      permissions: launchPermissions,
      pluginDirs: plugins.dirs,
      modelArgs: [...claudeModelArgs(session), ...(folderNote ? ['--append-system-prompt', folderNote] : [])],
    };
    if (process.platform === 'win32') {
      spawnWindowsTerminal(sessionId, sessionName, workspaceDir,
        buildClaudeLaunchArgs({ ...claudeOptions, initialPrompt: firstPrompt?.replace(/\s*[\r\n]+\s*/g, ' ') }),
        launchPermissions, res, 'claude');
      return;
    }
    spawnMacTerminal(sessionId, sessionName, workspaceDir,
      buildClaudeLaunchCommand({ ...claudeOptions, initialPrompt: firstPrompt }), launchPermissions, res);
    return;
  }
  if (launchPermissions.mode === 'assisted' && !launchOptions.assistedActive && firstPrompt) {
    console.log(`[terminal] Session ${sessionId} turns on Automatic safety review first; its first prompt runs on a later launch.`);
  }
  // Copilot also takes the conversation id from us, so the card is linked
  // before the terminal opens. Found later by folder, it could be another
  // conversation started there, such as a flow run's.
  let copilotSessionId = session?.copilot_session_id ?? null;
  if (session && (!copilotSessionId || !/^[A-Za-z0-9_-]+$/.test(copilotSessionId))) {
    copilotSessionId = randomUUID();
    linkTerminalConversation(sessionId, copilotSessionId);
  }
  const copilotOptions = {
    ...launchOptions,
    // Also covers a linked conversation whose terminal closed before Copilot saved it.
    newConversation: !!copilotSessionId && UUID_PATTERN.test(copilotSessionId)
      && !isCopilotConversationSaved(copilotSessionId),
  };
  if (process.platform === 'win32') {
    const copilotArgs = buildCopilotLaunchArgs(
      agentSlug,
      copilotSessionId,
      launchPermissions,
      plugins.dirs,
      // Windows Terminal takes one command line, so keep the prompt on one line.
      firstPrompt?.replace(/\s*[\r\n]+\s*/g, ' '),
      copilotModelArgs(session),
      copilotOptions
    );
    spawnWindowsTerminal(
      sessionId,
      sessionName,
      workspaceDir,
      copilotArgs,
      launchPermissions,
      res
    );
    return;
  }

  const copilotCommand = buildCopilotLaunchCommand(
    agentSlug,
    copilotSessionId,
    launchPermissions,
    plugins.dirs,
    firstPrompt,
    copilotModelArgs(session),
    copilotOptions
  );
  spawnMacTerminal(
    sessionId,
    sessionName,
    workspaceDir,
    copilotCommand,
    launchPermissions,
    res
  );
}

/** Links a card to the conversation its new terminal starts, and tells everyone who reads it. */
function linkTerminalConversation(sessionId: string, conversationId: string): void {
  const bound = updateSession(sessionId, { copilot_session_id: conversationId });
  if (!bound) return;
  console.log(`[terminal] Linked session ${sessionId} to new conversation ${conversationId}`);
  const affected = workspaceContextConsumersFor([sessionId]);
  for (const id of affected) syncWorkspace(id);
  broadcast({ type: 'session:updated', session: bound });
  broadcastSessionContextChanged(affected);
}

function spawnWindowsTerminal(
  sessionId: string,
  sessionName: string,
  workspaceDir: string,
  copilotArgs: string[],
  launchPermissions: { mode: PermissionMode; noAskUser: boolean; pluginKeys: string[] },
  res: any,
  executable: SessionCli = 'copilot'
) {
  const { execFile } = require('child_process');
  const runtimeId = buildWindowsTerminalRuntimeId(sessionId, randomUUID());
  const started = markSessionTerminalStarted(
    sessionId,
    {
      permissionMode: launchPermissions.mode,
      noAskUser: launchPermissions.noAskUser,
      pluginKeys: launchPermissions.pluginKeys,
    },
    { runtimeId }
  );
  if (!started) return res.status(404).json({ error: 'Session not found' });
  broadcast({ type: 'session:updated', session: started });
  const generation = started.terminal_launch_generation;
  const args = buildWindowsTerminalArgs(runtimeId, sessionName, workspaceDir, copilotArgs, executable);

  execFile('wt.exe', args, (err: any) => {
    if (err) {
      console.error('[terminal] Failed to open Windows Terminal:', err.message);
      const failed = markSessionTerminalClosed(sessionId, generation);
      if (failed) broadcast({ type: 'session:updated', session: failed });
      return res.status(500).json({
        error: 'Failed to open terminal',
        detail: 'Windows Terminal (wt.exe) is required and must be available on PATH.',
      });
    }

    const current = getSession(sessionId);
    if (
      current &&
      current.terminal_launch_generation === generation &&
      hasManagedTerminalRuntime(current)
    ) {
      void probeWindowsRuntimeIdentity(current).catch((error) => {
        console.error('[terminal] Could not discover Windows runtime identity:', error.message);
      });
    }
    console.log(`[terminal] Opened Windows Terminal for session ${sessionId}`);
    res.json({ ok: true, action: 'opened' });
  });
}

function focusWindowsTerminal(runtimeId: string, res: any) {
  const { execFile } = require('child_process');
  execFile('wt.exe', buildWindowsTerminalFocusArgs(runtimeId), (err: any) => {
    if (err) {
      return res.status(409).json({
        error: 'Could not focus the tracked Windows Terminal window',
        detail: 'Wait for startup to finish or terminate the session before launching it again.',
      });
    }
    res.json({ ok: true, action: 'focused' });
  });
}

function spawnMacTerminal(
  sessionId: string,
  sessionName: string,
  workspaceDir: string,
  copilotCommand: string,
  launchPermissions: { mode: PermissionMode; noAskUser: boolean; pluginKeys: string[] },
  res: any
) {
  const { execFile } = require('child_process');

  const started = markSessionTerminalStarted(
    sessionId,
    {
      permissionMode: launchPermissions.mode,
      noAskUser: launchPermissions.noAskUser,
      pluginKeys: launchPermissions.pluginKeys,
    }
  );
  if (!started) return res.status(404).json({ error: 'Session not found' });
  const generation = started.terminal_launch_generation;
  broadcast({ type: 'session:updated', session: started });

  const script = buildMacTerminalScript(sessionName, workspaceDir, copilotCommand);

  execOsascript(['-e', script], (err: any, stdout: string) => {
    if (err) {
      console.error('[terminal] Failed to open:', err.message);
      const failed = markSessionTerminalClosed(sessionId, generation);
      if (failed) broadcast({ type: 'session:updated', session: failed });
      return res.status(500).json({ error: 'Failed to open terminal' });
    }

    const windowId = parseInt(stdout.trim(), 10);
    if (!Number.isSafeInteger(windowId) || windowId <= 0) {
      const failed = markSessionTerminalClosed(sessionId, generation);
      if (failed) broadcast({ type: 'session:updated', session: failed });
      return res.status(500).json({
        error: 'Failed to track terminal',
        detail: 'Terminal.app did not return a valid window identity.',
      });
    }

    const attachment = recordSessionTerminalWindow(sessionId, generation, windowId);
    if (!attachment.ok) {
      const failed = markSessionTerminalClosed(sessionId, generation);
      if (failed) broadcast({ type: 'session:updated', session: failed });

      if (attachment.reason !== 'window_in_use') {
        execOsascript(
          ['-e', buildCloseTerminalScript(windowId)],
          (closeError: Error | null) => {
            if (closeError) {
              console.error('[terminal] Could not close superseded window:', closeError.message);
            }
          }
        );
      }

      if (attachment.reason === 'not_found') {
        return res.status(404).json({ error: 'Session not found' });
      }
      if (attachment.reason === 'window_in_use') {
        console.error(
          `[terminal] Refused duplicate window ${windowId} for session ${sessionId}; `
          + `already owned by ${attachment.conflictingSessionId}`
        );
        return res.status(409).json({
          error: 'Terminal window identity collision',
          detail: 'The returned Terminal window is already assigned to another session.',
        });
      }
      return res.status(409).json({
        error: 'Terminal launch was superseded',
        detail: 'A newer launch replaced this terminal before it could be tracked.',
      });
    }

    const updated = attachment.session;
    terminalWindows.set(sessionId, {
      windowId,
      tabId: 1,
      generation,
    });
    console.log(`[terminal] Opened window ${windowId} for session ${sessionId}`);
    broadcast({ type: 'session:updated', session: updated });
    res.json({ ok: true, action: 'opened' });
  });
}

// Chat with a session from its side panel.
app.get('/api/sessions/:id/chat', async (req, res, next) => {
  try {
    const session = getSession(req.params.id);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    res.setHeader('Cache-Control', 'no-store');
    const selected = session.copilot_session_id;
    const conversation = !selected
      ? { status: 'empty' as const, reason: null, messages: [], earlier: false }
      : sessionCli(session) === 'claude'
        ? readClaudeChatMessages(selected)
        : await readChatMessages(selected);
    const turn = latestChatTurn(session.id);
    res.json({
      copilotSessionId: selected,
      ...conversation,
      ...chatRoute(session),
      busy: !!runningTurnFor(session.id) || (!!selected && (sessionCli(session) === 'claude'
        ? hasManagedTerminalRuntime(session) && isClaudeTurnRunning(selected) : isSessionTurnRunning(selected))),
      turn: turn && {
        id: turn.id, status: turn.status, error: turn.error, prompt: turn.prompt,
        started_at: turn.started_at, completed_at: turn.completed_at,
      },
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/sessions/:id/chat', async (req, res, next) => {
  try {
    const session = getSession(req.params.id);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (chatGoesToTerminal(session)) {
      const prompt = validChatPrompt(req.body?.prompt);
      const result = await typeIntoMacTerminal(session, prompt);
      if (result !== 'typed') return res.status(409).json({ error: TERMINAL_TYPE_ERRORS[result] });
      scheduleSessionInvalidations('timeline', [session.id]);
      return res.status(202).json({ route: 'terminal' });
    }
    const turn = startChatTurn(session, req.body?.prompt);
    scheduleSessionInvalidations('timeline', [session.id]);
    res.status(202).json({ route: 'background', turn: { id: turn.id, status: turn.status, started_at: turn.started_at } });
  } catch (err) {
    if (err instanceof MessagingError) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

app.post('/api/sessions/:id/chat/stop', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  res.json({ stopped: cancelSessionDelivery(session.id, 'Stopped by you.') });
});

/**
 * Failure containment.
 *
 * Express 4 does not catch rejections from async handlers, so a database or
 * network error inside one became an unhandled rejection and took the whole
 * process down — losing every other session's state with it. A managed session
 * canvas has to outlive a single bad request.
 */
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if ((err instanceof CustomDefinitionError || err instanceof ReviewError || err instanceof MarkdownFileError) && !res.headersSent) {
    return res.status(err.status).json({ error: err.message });
  }
  console.error('[http] Unhandled route error:', err?.message ?? err);
  if (res.headersSent) return;
  res.status(500).json({ error: 'Internal error', detail: String(err?.message ?? err) });
});

process.on('unhandledRejection', (reason) => {
  console.error('[server] Unhandled rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[server] Uncaught exception:', err?.message ?? err);
});

// --- WebSocket ---
const wss = new WebSocketServer({
  noServer: true,
  handleProtocols(protocols) {
    return protocols.has(REALTIME_PROTOCOL) ? REALTIME_PROTOCOL : false;
  },
});

function rejectWebSocketUpgrade(
  socket: NodeJS.WritableStream & { destroy(): void },
  status: number,
  error: string
): void {
  const body = JSON.stringify({ error });
  const label = status === 401 ? 'Unauthorized' : status === 403 ? 'Forbidden' : 'Not Found';
  socket.write(
    `HTTP/1.1 ${status} ${label}\r\n` +
    'Content-Type: application/json; charset=utf-8\r\n' +
    'Cache-Control: no-store\r\n' +
    'Connection: close\r\n' +
    `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n` +
    body
  );
  socket.destroy();
}

server.on('upgrade', (req, socket, head) => {
  let pathname: string;
  try {
    pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
  } catch {
    rejectWebSocketUpgrade(socket, 404, 'Not found');
    return;
  }
  if (pathname !== '/ws') {
    rejectWebSocketUpgrade(socket, 404, 'Not found');
    return;
  }
  const authorization = localSecurity.authorizeWebSocket(req);
  if (!authorization.ok) {
    rejectWebSocketUpgrade(socket, authorization.status, authorization.error);
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
  });
});
const lastBroadcastStatus = new Map(
  getAllSessions().map((session) => [session.id, session.status])
);
const lastBroadcastSessionPayloads = new Map(
  getAllSessions().map((session) => [
    session.id,
    JSON.stringify(toRealtimeSession(session)),
  ])
);
const lastBroadcastLinks = new Map(
  getAllContextLinks().map((link) => [link.id, link])
);
const lastBroadcastFlowPayloads = new Map(
  listFlows().map((flow) => [flow.id, JSON.stringify(toPublicAgentFlow(flow))])
);
const conversationWatches = new Map<WebSocket, ReturnType<typeof watchConversationSession>>();

function closeConversationWatch(ws: WebSocket): void {
  conversationWatches.get(ws)?.close();
  conversationWatches.delete(ws);
}

wss.on('connection', (ws) => {
  clients.add(ws);
  clientLiveness.set(ws, true);
  const snapshot = createRealtimeSnapshot();
  ws.send(JSON.stringify(createSessionStatusSnapshot(snapshot.state.sessions)));
  ws.send(JSON.stringify(snapshot));

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      handleWsMessage(ws, msg);
    } catch {}
  });

  ws.on('pong', () => clientLiveness.set(ws, true));
  ws.on('close', () => {
    clients.delete(ws);
    closeConversationWatch(ws);
  });
});

function sendBroadcast(data: any) {
  const event = realtimeSequence.event(data);
  const json = JSON.stringify(event);
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) ws.send(json);
  }
  for (const res of eventClients) sendServerEvent(res, event);
}

function scheduleSessionInvalidations(
  kind: 'timeline' | 'context',
  sessionIds: Iterable<string>
): void {
  const pending = kind === 'timeline'
    ? pendingTimelineInvalidations
    : pendingContextInvalidations;
  for (const id of sessionIds) pending.add(id);
  if (invalidationFlushTimer) return;
  invalidationFlushTimer = setTimeout(() => {
    invalidationFlushTimer = null;
    const existing = new Set(getAllSessions().map((session) => session.id));
    const timeline = [...pendingTimelineInvalidations].filter((id) => existing.has(id));
    const context = [...pendingContextInvalidations].filter((id) => existing.has(id));
    pendingTimelineInvalidations.clear();
    pendingContextInvalidations.clear();
    if (timeline.length > 0) {
      sendBroadcast({ type: 'timeline:changed', sessionIds: timeline });
    }
    if (context.length > 0) {
      sendBroadcast({ type: 'session-context:changed', sessionIds: context });
    }
  }, 40);
  invalidationFlushTimer.unref?.();
}

function safelyRecordSessionActivity(
  sessionIds: string[],
  event: Parameters<typeof recordSessionActivity>[1],
  occurredAt?: string
): void {
  try {
    recordSessionActivity(sessionIds, event, occurredAt);
  } catch (error: any) {
    console.error('[timeline] Could not record activity:', error?.message ?? error);
  }
}

function broadcast(data: any) {
  data = toRealtimePayload(data);
  if ((data?.type === 'session:created' || data?.type === 'session:updated') && data.session?.scheduled_agent_id) {
    // A scheduled agent's identity is drawn as the agent's card, not as a session.
    scheduleMessagePump();
    return;
  }
  if ((data?.type === 'session:created' || data?.type === 'session:updated') && data.session) {
    const signature = JSON.stringify(data.session);
    if (data.type === 'session:updated' && lastBroadcastSessionPayloads.get(data.session.id) === signature) {
      return;
    }
    lastBroadcastSessionPayloads.set(data.session.id, signature);
    scheduleMessagePump();
  } else if (data?.type === 'session:deleted' && typeof data.id === 'string') {
    lastBroadcastSessionPayloads.delete(data.id);
    try { forgetHubSession(data.id); } catch (error) { console.error('[hubs] Could not update hubs:', error); }
    try { forgetQueueSession(data.id); forgetTriggerSession(data.id); } catch (error) { console.error('[queues] Could not update queues or triggers:', error); }
    scheduleMessagingBroadcast();
  } else if (data?.type === 'flow:updated' && data.flow) {
    const signature = JSON.stringify(data.flow);
    if (lastBroadcastFlowPayloads.get(data.flow.id) === signature) return;
    lastBroadcastFlowPayloads.set(data.flow.id, signature);
  } else if (data?.type === 'flow:deleted' && typeof data.id === 'string') {
    lastBroadcastFlowPayloads.delete(data.id);
  }

  const timelineIds = new Set<string>();
  const contextIds = new Set<string>();
  if (data?.type === 'session:created' && data.session) {
    lastBroadcastStatus.set(data.session.id, data.session.status);
  } else if (data?.type === 'session:deleted' && typeof data.id === 'string') {
    lastBroadcastStatus.delete(data.id);
  } else if (data?.type === 'session:updated' && data.session) {
    const previous = lastBroadcastStatus.get(data.session.id);
    lastBroadcastStatus.set(data.session.id, data.session.status);
    if (previous !== undefined && previous !== data.session.status) {
      safelyRecordSessionActivity([data.session.id], {
        kind: 'status',
        title: `Status changed to ${data.session.status}`,
        detail: previous ? `Previously ${previous}` : '',
        state: data.session.status,
      });
      timelineIds.add(data.session.id);
    }
  } else if ((data?.type === 'link:created' || data?.type === 'link:updated') && data.link) {
    lastBroadcastLinks.set(data.link.id, data.link);
    const state = data.type === 'link:created' ? 'created' : 'updated';
    const title = `${data.link.link_type} context link ${state}`;
    safelyRecordSessionActivity(
      [data.link.source_session_id, data.link.target_session_id],
      { kind: 'context_link', title, detail: '', state }
    );
    timelineIds.add(data.link.source_session_id);
    timelineIds.add(data.link.target_session_id);
    contextIds.add(data.link.target_session_id);
  } else if (data?.type === 'link:deleted') {
    const previous = lastBroadcastLinks.get(data.id);
    lastBroadcastLinks.delete(data.id);
    const sessionIds = Array.isArray(data.sessionIds)
      ? data.sessionIds
      : previous ? [previous.source_session_id, previous.target_session_id] : [];
    safelyRecordSessionActivity(sessionIds, {
      kind: 'context_link', title: 'Context link removed', detail: '', state: 'removed',
    });
    for (const id of sessionIds) timelineIds.add(id);
    if (previous) contextIds.add(previous.target_session_id);
  } else if (data?.type === 'subagents:updated' && typeof data.sessionId === 'string') {
    timelineIds.add(data.sessionId);
  }

  sendBroadcast(data);
  if (timelineIds.size > 0 && data?.type !== 'timeline:changed') {
    scheduleSessionInvalidations('timeline', timelineIds);
  }
  if (contextIds.size > 0 && data?.type !== 'session-context:changed') {
    scheduleSessionInvalidations('context', contextIds);
  }
}

function broadcastSessionContextChanged(sessionIds: Iterable<string>): void {
  const unique = [...new Set(sessionIds)];
  if (unique.length > 0) {
    scheduleSessionInvalidations('context', unique);
  }
}

configureFlowRuntime(
  (flow) => {
    broadcast({ type: 'flow:updated', flow });
    for (const node of flow.nodes) {
      if (flow.current_run?.node_runs.some((run) => run.node_id === node.id && run.completed_at)) {
        bindOldSession(node.session_id);
      }
      const session = getSession(node.session_id);
      if (session) broadcast({ type: 'session:updated', session });
    }
  },
  (flowId, runId) => broadcast({ type: 'flow:run-updated', flowId, runId })
);
recoverAgentFlows();
recoverSessionReviews();

let messagingBroadcastTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleMessagingBroadcast(): void {
  if (messagingBroadcastTimer) return;
  messagingBroadcastTimer = setTimeout(() => {
    messagingBroadcastTimer = null;
    broadcast({ type: 'messaging:updated', messaging: getMessagingState() });
    syncChangedTeamWorkspaces();
  }, 100);
}

// The team skill is personal (role, lead, instructions), so a session's files
// are rewritten whenever its team setup changes.
let teamWorkspaceSignatures = teamSignatures();
function syncChangedTeamWorkspaces(): void {
  const next = teamSignatures();
  const changed = new Set<string>();
  for (const [sessionId, signature] of next) {
    if (teamWorkspaceSignatures.get(sessionId) !== signature) changed.add(sessionId);
  }
  for (const sessionId of teamWorkspaceSignatures.keys()) {
    if (!next.has(sessionId)) changed.add(sessionId);
  }
  teamWorkspaceSignatures = next;
  for (const sessionId of changed) {
    try {
      syncWorkspace(sessionId);
    } catch (err) {
      console.warn(`[teams] Could not refresh workspace for ${sessionId}:`, err);
    }
  }
  if (changed.size > 0) broadcast({ type: 'session-skills:changed', sessionIds: [...changed] });
}
recoverCaptainTurns();
try { pruneSpaceLog(); } catch (error: any) { console.error('[space-log] Could not prune:', error?.message ?? error); }
setInterval(() => { try { pruneSpaceLog(); } catch { /* next time */ } }, 24 * 60 * 60 * 1000).unref();
configureCaptainRuns({
  execute: executeWithCopilot,
  buildArgs: (session, prompt, copilotSessionId) => buildWakeArgs(session, prompt, copilotSessionId),
  cwd: (sessionId) => getWorkspaceDir(sessionId),
  busy: (session) => {
    if (hasManagedTerminalRuntime(session) || hasRemoteTerminal(session.id)) return 'its terminal is open. Ask there, or close it first.';
    if (isMessageDeliveryRunning(session.id)) return 'it is reading its messages. Try again in a moment.';
    if (session.copilot_session_id && isConversationRunning(session.copilot_session_id)) return 'a scheduled agent is working in its conversation.';
    if (session.copilot_session_id && isSessionLive(session.copilot_session_id)) return `it is open in another ${cliName(session.cli)} window. Close it first.`;
    return null;
  },
  findCopilotSession: (session) => autoBindCopilotSession(session),
  bindCopilotSession: (sessionId, copilotSessionId) => {
    const current = getSession(sessionId);
    if (!current || current.copilot_session_id) return;
    const updated = updateSession(sessionId, { copilot_session_id: copilotSessionId });
    if (updated) broadcast({ type: 'session:updated', session: updated });
  },
  onChange: (sessionId) => broadcast({ type: 'captain:changed', sessionId }),
});
function osascriptOut(script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execOsascript(['-e', script], (err: any, stdout: string) => (err ? reject(err) : resolve(String(stdout ?? ''))));
  });
}

/**
 * Type a reminder into a session's Terminal.app tab, only when Copilot sits at
 * an empty prompt. Copilot treats a fast burst of keys as a paste and may keep
 * it in the input box, so a separate Return sends it when it is still there.
 */
type TerminalTypeResult = 'typed' | 'not-idle' | 'no-copilot' | 'unsupported';

/**
 * Type one line into a session's open macOS Terminal tab, only when Copilot
 * sits at an empty prompt (never over a draft, a dialog or a running turn).
 */
async function typeIntoMacTerminal(session: SessionWithAgents, text: string): Promise<TerminalTypeResult> {
  const tracked = terminalWindows.get(session.id);
  if (process.platform !== 'darwin' || !tracked) return 'unsupported';
  if (session.copilot_session_id && isSessionTurnRunning(session.copilot_session_id)) return 'not-idle';
  if ((subagentSnapshots.get(session.id)?.running ?? 0) > 0) return 'not-idle';
  const read = async () => parseTabRead((await osascriptOut(buildReadTabScript(tracked.windowId))).replace(/\n$/, ''));
  const before = await read();
  if (!before) return 'unsupported';
  if (!tabRunsCopilot(before.processes)) return 'no-copilot';
  if (!copilotInputIdle(before.screen)) return 'not-idle';
  if (terminalWindows.get(session.id) !== tracked) return 'unsupported';
  await osascriptOut(buildTypeLineScript(tracked.windowId, text));
  await new Promise((resolve) => setTimeout(resolve, 1200));
  // Long text arrives as a paste, and Copilot keeps a paste in the box instead of sending it.
  const after = await read();
  if (after && (copilotInputHolds(after.screen, text) || copilotInputHasText(after.screen))) {
    await osascriptOut(buildTypeLineScript(tracked.windowId, ''));
  }
  return 'typed';
}

async function nudgeMacTerminal(session: SessionWithAgents, text: string): Promise<'typed' | 'not-idle' | 'unsupported'> {
  const result = await typeIntoMacTerminal(session, text);
  return result === 'no-copilot' ? 'not-idle' : result;
}

/** A chat prompt goes into the session's open local terminal when AI Space can type there. */
function chatGoesToTerminal(session: SessionWithAgents): boolean {
  return process.platform === 'darwin' && terminalWindows.has(session.id)
    && sessionCli(session) !== 'claude' && session.copilot_app_managed !== 1;
}

function chatRoute(session: SessionWithAgents): { route: 'background' | 'terminal' | 'blocked'; blocker: string | null } {
  if (chatGoesToTerminal(session)) return { route: 'terminal', blocker: null };
  const blocker = chatBlocker(session);
  return blocker ? { route: 'blocked', blocker } : { route: 'background', blocker: null };
}

const TERMINAL_TYPE_ERRORS: Record<Exclude<TerminalTypeResult, 'typed'>, string> = {
  'not-idle': 'Its terminal is busy: a turn is running, or it has a draft or a question open. Wait, or type there.',
  'no-copilot': 'Copilot is not running in its terminal. Start it there first.',
  unsupported: 'AI Space cannot type into this terminal; type there.',
};

initMessaging({
  onChange: scheduleMessagingBroadcast,
  ...(process.platform === 'darwin' ? { nudgeTerminal: nudgeMacTerminal } : {}),
  conversationBusy: (copilotSessionId) => {
    if (isConversationRunning(copilotSessionId)) return 'A scheduled agent is working in this conversation; it reads messages when that run finishes.';
    const owner = sessionForConversation(copilotSessionId);
    return owner && isCaptainAnswering(owner.id) ? 'The captain is answering a question; it reads messages when it finishes.' : null;
  },
  onSessionChanged: (session) => broadcast({ type: 'session:updated', session }),
  findCopilotSession: (session) => autoBindCopilotSession(session),
  wakeAgent: (agentId, prompt, note, signal) => runAgentForMessages(agentId, prompt, note, signal),
  agentBusy: (agentId) => isAgentRunning(agentId) ? 'Running now; it reads new messages when this run finishes.' : null,
  bindCopilotSession: (sessionId, copilotSessionId) => {
    const current = getSession(sessionId);
    if (!current || current.copilot_session_id) return;
    const updated = updateSession(sessionId, { copilot_session_id: copilotSessionId });
    if (!updated) return;
    console.log(`[messaging] Bound session ${sessionId} to Copilot session ${copilotSessionId}`);
    const affected = workspaceContextConsumersFor([sessionId]);
    for (const id of affected) syncWorkspace(id);
    broadcast({ type: 'session:updated', session: updated });
    broadcastSessionContextChanged(affected);
  },
});
initQueues({ positionBeside: (session) => nodePositionBeside(session) });
initTriggers();
initDatabases({ positionBeside: (session) => nodePositionBeside(session) });
initFunctions();
initSources();
setSourceSessionsChangedHandler((sessionIds) => { for (const id of sessionIds) syncWorkspace(id); });
initHubs({
  positionBeside: (session) => nodePositionBeside(session),
  createSummaryDocument: ({ name, tabId, posX, posY, content }) => {
    const document = createDocument({ name, content, tabId: tabId ?? undefined, posX, posY });
    const session = getSession(document.session_id);
    if (session) broadcast({ type: 'session:created', session });
    broadcast({ type: 'tabs:changed' });
    return document.session_id;
  },
  spawnTeammate: (hub, name, model) => spawnTeammateSession(hub, name, model),
  runCheck: (command, cwd, sessionId) => {
    // A team working in a codespace checks its work there, where the code is.
    const machineId = sessionMachineId(sessionId);
    if (machineId && isCodespaceMachine(machineId)) return runInCodespace(machineId, command, cwd);
    return runCheckCommand(command, cwd, sessionId);
  },
});
configureTeams({
  sessionCreated: (session) => {
    syncWorkspace(session.id);
    broadcast({ type: 'session:created', session: getSession(session.id) ?? session });
    broadcast({ type: 'tabs:changed' });
  },
  tabCreated: () => broadcast({ type: 'tabs:changed' }),
});
let syncingAgentIdentities = false;
configureScheduledAgents({
  appUrl: process.env.CLI_MANAGER_APP_URL || `http://localhost:${Number(process.env.PORT || 3001)}`,
  onChange: (agentId) => {
    syncAgentIdentities();
    broadcast({ type: 'scheduled-agents:changed', agentId });
    if (agentId && !isAgentRunning(agentId)) scheduleMessagePump();
  },
  identity: (agentId) => {
    const identity = getDb().prepare('SELECT id FROM sessions WHERE scheduled_agent_id = ?').get(agentId) as { id: string } | undefined;
    const token = identity ? getSessionToken(identity.id) : null;
    if (!identity || !token) return null;
    try { syncWorkspace(identity.id); } catch (error) { console.error('[scheduled] Could not refresh the agent folder:', error); }
    return { env: { AI_SPACE_TOKEN: token, AI_SPACE_API: listeningApiBase() }, dirs: [getWorkspaceDir(identity.id)] };
  },
  onNotification: (notice) => broadcast({ type: 'scheduled-agents:notification', notice }),
  promptExtra: (agentId) => [releasePromptForAgent(agentId), spacePromptForAgent(agentId)].filter(Boolean).join('\n\n') || null,
  onRunFinished: applyReleaseRun,
  conversationBusy: (copilotSessionId) => {
    const owner = sessionForConversation(copilotSessionId);
    if (owner && hasManagedTerminalRuntime(owner)) {
      return `This conversation is open in the session "${owner.name}". Continue there, or close its terminal first.`;
    }
    if (owner && isMessageDeliveryRunning(owner.id)) {
      return `The session "${owner.name}" is reading its messages in this conversation. Try again when it finishes.`;
    }
    if (owner && owner.status !== 'idle') return `The session "${owner.name}" is busy in this conversation. Try again when it finishes.`;
    if (isSessionLive(copilotSessionId)) return 'This conversation is open in another window. Close it first, then try again.';
    return null;
  },
});
syncAgentIdentities();
startScheduler();
startTodos();
onReviewActivity((sessionId) => {
  const session = getSession(sessionId);
  if (session) broadcast({ type: 'session:updated', session });
});
startDocumentSources((documentId) => broadcastDocumentChange(documentId));

function handleWsMessage(ws: WebSocket, msg: any) {
  if (msg?.type === 'state:request' && ws.readyState === WebSocket.OPEN) {
    const snapshot = createRealtimeSnapshot();
    ws.send(JSON.stringify(createSessionStatusSnapshot(snapshot.state.sessions)));
    ws.send(JSON.stringify(snapshot));
  }
  if (msg?.type === 'conversation:watch') {
    closeConversationWatch(ws);
    if (ws.readyState !== WebSocket.OPEN || typeof msg.sessionId !== 'string') return;
    const session = getSession(msg.sessionId);
    if (!session?.copilot_session_id) return;
    const selected = session.copilot_session_id;
    conversationWatches.set(ws, watchConversationSession(selected, () => {
      if (getSession(session.id)?.copilot_session_id !== selected) {
        closeConversationWatch(ws);
      }
      scheduleSessionInvalidations('timeline', [session.id]);
    }, {
      cli: sessionCli(session),
      onError: (error) => console.error('[conversation] Selected log watcher failed:', error.message),
    }));
    // Close the fetch/subscribe race with one refresh after installing the watch.
    scheduleSessionInvalidations('timeline', [session.id]);
  }
}

// Poll tracked Terminal.app windows for liveness and live status.
//
// Status is derived from the tab's process list (see terminal-status.ts).
// Closing Terminal.app detaches the window but deliberately preserves the
// canvas session, workspace, relationships, and Copilot history binding.
setInterval(() => {
  if (process.platform !== 'darwin') return;
  if (terminalWindows.size === 0) return;

  const { execFile } = require('child_process');

  for (const [sessionId, { windowId, generation }] of terminalWindows) {
    if (terminalPollsInFlight.has(sessionId)) continue;
    terminalPollsInFlight.add(sessionId);
    const tracked = getSession(sessionId);
    const script = buildStatusScript(windowId, tracked?.name);

    execOsascript(['-e', script], (err: any, stdout: string) => {
      terminalPollsInFlight.delete(sessionId);
      const stillTracked = terminalWindows.get(sessionId);
      if (
        stillTracked?.windowId !== windowId ||
        stillTracked.generation !== generation
      ) {
        return;
      }
      if (err) {
        if (!pollErrorLogged) {
          console.error('[terminal] Status poll failed, leaving sessions untouched:', err.message);
          pollErrorLogged = true;
        }
        return;
      }
      pollErrorLogged = false;

      const state = stdout.trim();

      if (state === 'closed') {
        console.log(`[terminal] Window closed for session ${sessionId}, marking stopped`);
        terminalWindows.delete(sessionId);
        const updated = markSessionTerminalClosed(sessionId, generation);
        if (updated) broadcast({ type: 'session:updated', session: updated });
        broadcastSubagentSummary(sessionId);
        return;
      }

      // Window is alive but its tab state is unreadable — hold the last status
      if (!state.startsWith('ok:')) return;

      const current = getSession(sessionId);
      if (!current) return;

      const processStatus = classifyProcesses(state.slice(3).split('|'), isListening(sessionId));
      let turnRunning = false;
      let runningSubagents = 0;
      if (current.copilot_session_id) {
        turnRunning = sessionCli(current) === 'claude'
          ? isClaudeTurnRunning(current.copilot_session_id) : isSessionTurnRunning(current.copilot_session_id);
        runningSubagents =
          subagentSnapshots.get(sessionId)?.running
          ?? readSessionSubagents(current).running;
      }
      const status = resolveLiveStatus(processStatus, turnRunning, runningSubagents);
      const updated = markSessionTerminalObserved(sessionId, generation, status);
      if (updated) broadcast({ type: 'session:updated', session: updated });
    });
  }
}, 3000);

const windowsStatusPolls = new Map<string, number>();
const windowsRuntimePolls = new Set<string>();
let branchPollRunning = false;

function signatureOf(summary: ReturnType<typeof withSubagentPolicy>): string {
  // Topology, metadata and descendant results can change without changing counts.
  return JSON.stringify(summary);
}

function broadcastSubagentSummary(sessionId: string, force = false): boolean {
  const session = getSession(sessionId);
  if (!session) {
    subagentSignatures.delete(sessionId);
    subagentSnapshots.delete(sessionId);
    copilotActivitySignatures.delete(sessionId);
    return false;
  }
  const summary = readSessionSubagents(session);
  const signature = signatureOf(summary);
  const changed = subagentSignatures.get(sessionId) !== signature;
  subagentSignatures.set(sessionId, signature);
  subagentSnapshots.set(sessionId, summary);
  if (force || changed) {
    broadcast({ type: 'subagents:updated', sessionId, summary });
  }
  return changed;
}

function contextConsumersFor(sessionIds: Iterable<string>): string[] {
  const sourceIds = new Set(sessionIds);
  const consumers = new Set(sourceIds);
  for (const link of getAllContextLinks()) {
    if (sourceIds.has(link.source_session_id)) consumers.add(link.target_session_id);
  }
  for (const container of getAllContainers()) {
    if (
      (container.kind === 'context' || container.kind === 'custom' || container.kind === 'history') &&
      container.session_ids.some((id) => sourceIds.has(id))
    ) {
      for (const id of container.session_ids) consumers.add(id);
    }
  }
  return [...consumers];
}

function workspaceContextConsumersFor(sessionIds: Iterable<string>): string[] {
  const sourceIds = [...new Set(sessionIds)];
  const consumers = new Set(contextConsumersFor(sourceIds));
  for (const sessionId of sourceIds) {
    for (const id of getWorktreeForSession(sessionId).groupSessionIds) consumers.add(id);
  }
  return [...consumers];
}

function refreshCopilotDerivedState(sessions: SessionWithAgents[]): void {
  const activityChanged: string[] = [];
  const derivedChanged: string[] = [];
  for (const session of sessions) {
    if (!session.copilot_session_id) {
      broadcastSubagentSummary(session.id);
      copilotActivitySignatures.delete(session.id);
      continue;
    }

    const subagentsChanged = broadcastSubagentSummary(session.id);
    const signature = getCopilotEventLogSignature(session.copilot_session_id);
    const previous = copilotActivitySignatures.get(session.id);
    copilotActivitySignatures.set(session.id, signature);
    if (previous !== signature) {
      derivedChanged.push(session.id);
      if (!subagentsChanged) activityChanged.push(session.id);
    }
  }

  if (activityChanged.length > 0) {
    scheduleSessionInvalidations('timeline', activityChanged);
  }
  if (derivedChanged.length > 0) {
    broadcastSessionContextChanged(contextConsumersFor(derivedChanged));
  }
}

let conversationStoreSignature = getCopilotStoreSignature();

// Claude Code writes its own transcript files, which Copilot's watcher does not see.
const claudeTranscriptSignatures = new Map<string, string>();
setInterval(() => {
  const changed: string[] = [];
  const seen = new Set<string>();
  for (const session of getAllSessions()) {
    if (sessionCli(session) !== 'claude' || !session.copilot_session_id) continue;
    seen.add(session.id);
    const signature = claudeHistorySignature(session.copilot_session_id);
    const updated = claudeTranscriptSignatures.get(session.id) !== signature;
    // A sub-agent that stops without a word only shows by the time that passes.
    if (updated || subagentSnapshots.get(session.id)?.running) broadcastSubagentSummary(session.id);
    if (updated) {
      if (claudeTranscriptSignatures.has(session.id)) changed.push(session.id);
      claudeTranscriptSignatures.set(session.id, signature);
    }
  }
  for (const id of claudeTranscriptSignatures.keys()) if (!seen.has(id)) claudeTranscriptSignatures.delete(id);
  if (changed.length) {
    scheduleSessionInvalidations('timeline', changed);
    broadcastSessionContextChanged(contextConsumersFor(changed));
  }
}, 3000);

function refreshConversationProjection(): void {
  const signature = getCopilotStoreSignature();
  if (signature === conversationStoreSignature) return;
  conversationStoreSignature = signature;
  scheduleSessionInvalidations('timeline',
    getAllSessions().filter((session) => session.copilot_session_id).map((session) => session.id));
}

function seedCopilotDerivedState(): void {
  for (const session of getAllSessions()) cacheSessionSubagents(session);
}

function sessionsAffectedByCopilotChange(
  copilotSessionIds: string[],
  allCopilotSessions: boolean
): SessionWithAgents[] {
  const sessions = getAllSessions().filter((session) => session.copilot_session_id);
  if (allCopilotSessions) return sessions;
  const changed = new Set(copilotSessionIds);
  return sessions.filter((session) => {
    if (changed.has(session.copilot_session_id!)) return true;
    return subagentSnapshots.get(session.id)?.subagents.some(
      (subagent) =>
        (subagent.childSessionId && changed.has(subagent.childSessionId)) ||
        (subagent.sourceSessionId && changed.has(subagent.sourceSessionId))
    );
  });
}

/**
 * Bind a canvas session to the Copilot session running in its workspace.
 *
 * Opening a terminal starts Copilot inside the session's own workspace
 * directory, and Copilot records that directory as its cwd. Matching on it means
 * sub-agent activity shows up without the user having to link anything by hand.
 * Done here rather than at spawn time because Copilot writes its session row a
 * moment after launch, and because this way it also recovers after a restart.
 */
/** Old sessions may never have been bound; their workspace folder still identifies their Copilot session. */
function bindOldSession(sessionId: string): void {
  const session = getSession(sessionId);
  if (session && session.kind !== 'document' && !session.copilot_session_id) autoBindCopilotSession(session);
}

/**
 * Finish placing a node created beside an anchor: join the anchor's boundary
 * container if it has one (so the relationship is allowed), connect the pair,
 * and tell every client. Other containers are not joined: sharing stays
 * limited to the one explicit relationship.
 */
function attachNewNode(
  anchorId: string, nodeId: string, sourceId: string, targetId: string, linkType: 'summary' | 'full_history'
): { session: SessionWithAgents; link: ContextLink | null } {
  const anchor = getSession(anchorId);
  const container = anchor?.container_id ? getContainer(anchor.container_id) : null;
  const joined = container?.kind === 'boundary' && setSessionContainer(nodeId, container.id);
  const link = canSessionsRelate(sourceId, targetId) ? createContextLink(sourceId, targetId, linkType).link : null;
  syncWorkspace(nodeId);
  syncWorkspace(targetId);
  const session = getSession(nodeId)!;
  broadcast({ type: 'session:created', session });
  if (link) broadcast({ type: 'link:created', link });
  if (joined) broadcast({ type: 'containers:changed' });
  broadcast({ type: 'tabs:changed' });
  broadcastSessionContextChanged(contextConsumersFor([nodeId, targetId]));
  return { session, link };
}

/** This server's own URL for agents on this computer (the real port, even when started with PORT=0). */
function listeningApiBase(): string {
  const address = server.address();
  const port = address && typeof address !== 'string' ? address.port : PORT;
  const host = !HOST || HOST === '0.0.0.0' || HOST === '::' ? 'localhost' : HOST.includes(':') ? `[${HOST}]` : HOST;
  return `http://${host}:${port}`;
}

/** Remove a hidden agent identity session with the same cleanup as deleting a session. */
function removeIdentitySession(sessionId: string): void {
  const removedLinks = getAllContextLinks().filter(
    (link) => link.source_session_id === sessionId || link.target_session_id === sessionId
  );
  const affected = new Set(contextConsumersFor([sessionId]));
  stopDocumentSource(sessionId);
  deleteSession(sessionId);
  affected.delete(sessionId);
  for (const id of affected) {
    try { syncWorkspace(id); } catch (error) { console.error(`[scheduled] Could not refresh workspace for ${id}:`, error); }
  }
  try { cleanupSessionWorkspace(sessionId); } catch (error) { console.error('[scheduled] Could not clean up an agent folder:', error); }
  broadcast({ type: 'session:deleted', id: sessionId });
  for (const link of removedLinks) {
    broadcast({ type: 'link:deleted', id: link.id, sessionIds: [link.source_session_id, link.target_session_id] });
  }
  broadcastSessionContextChanged(affected);
}

/** Keep one hidden identity session per space agent (see agent-identity.ts). */
function syncAgentIdentities(): void {
  if (syncingAgentIdentities) return;
  syncingAgentIdentities = true;
  try {
    const changes = reconcileAgentIdentities(removeIdentitySession);
    for (const session of changes.created) {
      try { syncWorkspace(session.id); } catch (error) { console.error('[scheduled] Could not prepare an agent folder:', error); }
    }
    for (const session of changes.renamed) {
      try { syncWorkspace(session.id); } catch { /* refreshed on the next run */ }
    }
    if (changes.created.length || changes.renamed.length || changes.removed.length) {
      messagingChanged();
      broadcast({ type: 'scheduled-agents:changed', agentId: '' });
    }
  } catch (error) {
    console.error('[scheduled] Could not sync agent identities:', error);
  } finally {
    syncingAgentIdentities = false;
  }
}

function autoBindCopilotSession(session: SessionWithAgents): string | null {
  if (session.kind === 'document' || session.scheduled_agent_id || sessionCli(session) === 'claude') return null;
  const found = findCopilotSessionIdByCwd(getWorkspaceDir(session.id));
  if (!found || found === session.copilot_session_id) return null;

  const updated = updateSession(session.id, { copilot_session_id: found });
  if (!updated) return null;

  console.log(`[sessions] Bound session ${session.id} to conversation ${found}`);
  const affected = workspaceContextConsumersFor([session.id]);
  for (const sessionId of affected) syncWorkspace(sessionId);
  broadcast({ type: 'session:updated', session: updated });
  broadcastSessionContextChanged(affected);
  void refreshAndBroadcastSessionBranch(session.id);
  return found;
}

function markCopilotStopped(sessionId: string, generation: number): void {
  const current = getSession(sessionId);
  if (
    !current ||
    current.terminal_launch_generation !== generation ||
    !hasManagedTerminalRuntime(current) ||
    isTerminalStartupGraceActive(current)
  ) {
    return;
  }
  const updated = markSessionTerminalClosed(sessionId, generation);
  subagentSignatures.delete(sessionId);
  subagentSnapshots.delete(sessionId);
  copilotActivitySignatures.delete(sessionId);
  if (updated) broadcast({ type: 'session:updated', session: updated });
  broadcastSubagentSummary(sessionId, true);
}

function pollWindowsSessionStatus(
  sessionId: string,
  copilotSessionId: string,
  generation: number
): void {
  if (windowsStatusPolls.get(sessionId) === generation) return;
  const processId = getLiveSessionProcessId(copilotSessionId);
  if (processId === null) {
    markCopilotStopped(sessionId, generation);
    return;
  }

  windowsStatusPolls.set(sessionId, generation);
  const { execFile } = require('child_process');
  execFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', buildWindowsProcessStatusScript(processId, isListening(sessionId))],
    { timeout: 2500, windowsHide: true },
    (err: any, stdout: string) => {
      if (windowsStatusPolls.get(sessionId) === generation) {
        windowsStatusPolls.delete(sessionId);
      }
      const current = getSession(sessionId);
      if (
        !current ||
        current.terminal_launch_generation !== generation ||
        !hasManagedTerminalRuntime(current)
      ) {
        return;
      }
      if (err) {
        if (!pollErrorLogged) {
          console.error('[terminal] Windows status poll failed, leaving sessions untouched:', err.message);
          pollErrorLogged = true;
        }
        return;
      }
      pollErrorLogged = false;

      const state = stdout.trim();
      if (state === 'closed') {
        markCopilotStopped(sessionId, generation);
      } else if (state === 'running' || state === 'waiting') {
        // A listening session's shells are ignored, so its turn events decide.
        const observed = isListening(sessionId)
          ? resolveLiveStatus(state, isSessionTurnRunning(copilotSessionId), 0)
          : state;
        const updated = markSessionTerminalObserved(
          sessionId,
          generation,
          observed
        );
        if (updated) broadcast({ type: 'session:updated', session: updated });
      }
    }
  );
}

async function pollWindowsManagedRuntime(sessionId: string): Promise<void> {
  if (windowsRuntimePolls.has(sessionId)) return;
  windowsRuntimePolls.add(sessionId);
  try {
    let session = getSession(sessionId);
    if (!session || !hasManagedTerminalRuntime(session)) return;
    const generation = session.terminal_launch_generation;

    let wrapperLive = false;
    try {
      wrapperLive = Boolean(await probeWindowsRuntimeIdentity(session));
    } catch (error) {
      if (!pollErrorLogged) {
        console.error(
          '[terminal] Windows runtime identity poll failed, leaving the session untouched:',
          error instanceof Error ? error.message : error
        );
        pollErrorLogged = true;
      }
      return;
    }

    session = getSession(sessionId);
    if (
      !session ||
      session.terminal_launch_generation !== generation ||
      !hasManagedTerminalRuntime(session)
    ) {
      return;
    }

    if (sessionCli(session) === 'claude') {
      // Claude writes no Copilot lock files, so its transcript tells whether a turn runs.
      if (!wrapperLive) {
        markCopilotStopped(session.id, generation);
        return;
      }
      const status = session.copilot_session_id && isClaudeTurnRunning(session.copilot_session_id) ? 'running' : 'waiting';
      const updated = markSessionTerminalObserved(session.id, generation, status);
      if (updated) broadcast({ type: 'session:updated', session: updated });
      return;
    }

    let copilotId = session.copilot_session_id;
    if (!copilotId) copilotId = autoBindCopilotSession(session);
    if (!copilotId) {
      subagentSignatures.delete(session.id);
      if (!wrapperLive) markCopilotStopped(session.id, generation);
      return;
    }

    let summary: ReturnType<typeof withSubagentPolicy>;
    try {
      summary = withSubagentPolicy(session.id, readSubagentSummary({ ...session, copilot_session_id: copilotId }));
    } catch {
      return;
    }

    if (summary.live) {
      pollWindowsSessionStatus(session.id, copilotId, generation);
    } else if (!wrapperLive) {
      markCopilotStopped(session.id, generation);
    }
    broadcastSubagentSummary(session.id);
    pollErrorLogged = false;
  } finally {
    windowsRuntimePolls.delete(sessionId);
  }
}

// Poll only explicitly tracked native Windows runtimes. Generic session status
// can also be driven by agent flows or the external Copilot app and is not
// evidence that AI Space owns a process.
setInterval(() => {
  if (process.platform !== 'win32') return;
  for (const session of getAllSessions()) {
    if (hasManagedTerminalRuntime(session)) {
      void pollWindowsManagedRuntime(session.id);
    }
  }
}, 2000);

setInterval(() => {
  if (branchPollRunning) return;
  branchPollRunning = true;
  const candidates = getAllSessions()
    .filter((session) =>
      session.copilot_session_id ||
      getReposForSession(session.id).some((repo) => repo.source === 'local')
    )
    .map((session) => session.id);
  refreshAndBroadcastSessionBranches(candidates)
    .catch((err) => console.error('[branch] Poll failed:', err?.message ?? err))
    .finally(() => {
      branchPollRunning = false;
    });
}, 5000);

watchCopilotAppChanges((change) => {
  if (change.appChanged) reconcileCopilotApp();
  if (change.storeChanged) refreshConversationProjection();

  // The Copilot session row is created shortly after the terminal starts.
  for (const session of getAllSessions()) {
    if (
      !session.copilot_session_id &&
      hasManagedTerminalRuntime(session)
    ) {
      autoBindCopilotSession(session);
    }
  }

  const affected = sessionsAffectedByCopilotChange(
    change.copilotSessionIds,
    change.allCopilotSessions
  );
  refreshCopilotDerivedState(affected);
  void refreshAndBroadcastSessionBranches(affected.map((session) => session.id));
}, {
  onError: (error) => {
    console.error('[copilot-app] Real-time watcher failed:', error.message);
  },
});

seedCopilotDerivedState();

// Reconcile periodically as a low-frequency recovery path if the OS drops a
// Copilot filesystem event. Normal sub-agent and timeline updates are watcher
// driven rather than polling every session every few seconds.
setInterval(() => {
  reconcileCopilotApp();
  refreshConversationProjection();
  for (const session of getAllSessions()) {
    if (
      !session.copilot_session_id &&
      hasManagedTerminalRuntime(session)
    ) {
      autoBindCopilotSession(session);
    }
  }
  refreshCopilotDerivedState(
    getAllSessions().filter((session) => session.copilot_session_id)
  );
}, 30_000);

setInterval(() => {
  for (const ws of clients) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    if (clientLiveness.get(ws) === false) {
      ws.terminate();
      continue;
    }
    clientLiveness.set(ws, false);
    ws.ping();
  }
  for (const res of eventClients) res.write(': keepalive\n\n');
}, 20_000);

const PORT = Number(process.env.PORT || 3001);
const HOST = localSecurityConfig.bindHost;

/**
 * A failure to bind is fatal and must stay fatal.
 *
 * The process-level guards above keep a bad request from killing the server,
 * but they would also swallow this — leaving a process that looks alive while
 * listening to nothing.
 */
server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[server] ${HOST}:${PORT} is already in use. Is another instance running?`);
  } else {
    console.error('[server] Failed to start:', err.message);
  }
  process.exit(1);
});

/**
 * The gateway is the only port a Dev Tunnel forwards. It serves the runner
 * protocol and proxies remote sessions' agent API calls; nothing else.
 */
let gatewayPort: number | null = null;
function configuredGatewayPort(): number | null {
  const raw = process.env.CLI_MANAGER_GATEWAY_PORT?.trim();
  if (raw === 'off') return null;
  if (raw) return Number(raw);
  return PORT === 3001 ? 3002 : 0;
}

function startGateway(apiPort: number): void {
  configureMachines({
    onChange: scheduleMachinesBroadcast,
    bindCopilotSession: (sessionId, copilotSessionId) => {
      const current = getSession(sessionId);
      if (!current || current.copilot_session_id) return;
      const updated = updateSession(sessionId, { copilot_session_id: copilotSessionId });
      if (!updated) return;
      console.log(`[machines] Bound session ${sessionId} to Copilot session ${copilotSessionId} on its machine`);
      const affected = workspaceContextConsumersFor([sessionId]);
      for (const id of affected) syncWorkspace(id);
      broadcast({ type: 'session:updated', session: updated });
      broadcastSessionContextChanged(affected);
    },
    connectToken: getConnectToken,
    localApiPort: () => apiPort,
    codespace: codespaceView,
    wakeMachine: wakeCodespace,
    wakeClaimTimeoutMs: CODESPACE_CLAIM_TIMEOUT_MS,
    sessionFolders: teamFoldersForSession,
  });
  configureCodespaces({ gatewayPort: () => gatewayPort, onChange: scheduleMachinesBroadcast });
  const requested = configuredGatewayPort();
  if (requested === null || !Number.isInteger(requested) || requested < 0) {
    configureRemoteAccess({ gatewayPort: null, onChange: scheduleMachinesBroadcast });
    return;
  }
  const gateway = http.createServer(createGatewayApp(path.resolve(__dirname, '../../runner/ai-space-runner.mjs')));
  gateway.requestTimeout = 0;
  gateway.on('error', (error: NodeJS.ErrnoException) => {
    console.error(`[gateway] Could not listen on 127.0.0.1:${requested}: ${error.message}. Remote machines are unavailable.`);
    configureRemoteAccess({ gatewayPort: null, onChange: scheduleMachinesBroadcast });
  });
  gateway.listen(requested, '127.0.0.1', () => {
    const address = gateway.address();
    gatewayPort = address && typeof address !== 'string' ? address.port : requested;
    console.log(`[gateway] Remote machine gateway on http://127.0.0.1:${gatewayPort}`);
    configureRemoteAccess({ gatewayPort, onChange: scheduleMachinesBroadcast });
  });
}

process.once('exit', () => { stopRemoteAccess(); stopAllCodespaceLinks(); });
// Stop the tunnel host on shutdown, then let the signal end the process as before.
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
  process.once(signal, () => {
    stopRemoteAccess();
    stopAllCodespaceLinks();
    process.kill(process.pid, signal);
  });
}

server.listen(PORT, HOST, () => {
  const address = server.address();
  const actualPort =
    address && typeof address !== 'string' ? address.port : PORT;
  startGateway(actualPort);
  const displayHost = HOST.includes(':') ? `[${HOST}]` : HOST;
  for (const session of getAllSessions()) syncWorkspace(session.id);
  void purgeWorkspaceTrash();
  void ensureGuiHelper();
  console.log(`AI Space server running on http://${displayHost}:${actualPort}`);
  void refreshAndBroadcastSessionBranches();
});
