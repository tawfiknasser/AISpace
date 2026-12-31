import type { ScheduledAgent } from '../projects/scheduledAgents';
import type { Todo } from '../projects/todos';
import { create } from 'zustand';
import type { Machine, MessagingState, MessageHub, WorkQueue, DatabaseNode, FunctionNode, SourceNode, TodoListNode, DocFolder, Trigger, AgentFlow, Session, Agent, ContextLink, SubagentSummary, Container, MemoryEntry, Tab, TabFolder, Skill, PluginSource, Injector, Repo, ProjectTemplate, CustomDefinitionTemplate, CustomDefinitionEditor, TabCloseResult, RealtimeState, GraphEvent } from '../../types';
import {
  enqueueBoundedNotification, enqueueAgentGraphNotification, reconcileSessionStatusSnapshot,
  meetsNotificationLevel, persistNotificationLevel, readNotificationLevel,
  type AppNotification, type NotificationSeverity, type SessionStatusSnapshotEntry,
} from './notifications';
import { getScopedContainer } from '../graph/memoryScope';
import { matchesMedia, PHONE_QUERY } from './responsive';
import {
  persistActiveTabId,
  readPersistedActiveTabId,
  resolveActiveTabId,
} from './uiPersistence';

export type SessionsPanelTab = 'sessions' | 'messages';
export type SessionGrouping = 'none' | 'container' | 'status' | 'agent' | 'relations';
export type RightPanelKind =
  | 'session-context'
  | 'session-manager'
  | 'memory'
  | 'project-settings'
  | 'agent-flow'
  | 'machines'
  | 'todos'
  | 'hub'
  | 'queue'
  | 'trigger'
  | 'database'
  | 'function'
  | 'source'
  | 'todoList'
  | 'scheduled-agent'
  | 'space-log';

export interface SessionFilters {
  search: string;
  statuses: ('idle' | 'running' | 'waiting')[];
  containerId: string | null;
  agentId: string | null;
  liveOnly: boolean;
}

export const EMPTY_FILTERS: SessionFilters = {
  search: '',
  statuses: [],
  containerId: null,
  agentId: null,
  liveOnly: false,
};

interface AppState {
  sessions: Session[];
  agents: Agent[];
  contextLinks: ContextLink[];
  customDefinitions: CustomDefinitionTemplate[];
  customEditor: CustomDefinitionEditor | null;
  containers: Container[];
  tabs: Tab[];
  /** Folders that hold spaces, nested like a file system. */
  tabFolders: TabFolder[];
  /** The space explorer drawer on the left. */
  explorerOpen: boolean;
  /** The open export or import dialog for a space file. */
  spaceTransfer: { mode: 'export'; tabId: string } | { mode: 'import'; folderId: string | null } | null;
  /** The agentic pattern gallery: where a chosen pattern goes by default. */
  patternLibrary: { target: 'new' | 'tab'; folderId: string | null } | null;
  skills: Skill[];
  /** Plugin library; null until first loaded. */
  pluginLibrary: PluginSource[] | null;
  injectorLibrary: Injector[] | null;
  repos: Repo[];
  projectTemplates: ProjectTemplate[];
  flows: AgentFlow[];
  flowRunInvalidations: Record<string, number>;
  timelineInvalidations: Record<string, number>;
  sessionDetailInvalidations: Record<string, number>;
  realtimeEpoch: number;
  activeFlowId: string | null;
  activeTabId: string | null;
  memory: Record<string, MemoryEntry[]>;
  subagents: Record<string, SubagentSummary>;
  messaging: MessagingState | null;
  machines: Machine[];
  /** Bumped by realtime machine updates, so open views can re-read related status. */
  machinesRevision: number;
  /** Session the Messages tab is focused on; null shows the whole project. */
  messagesSessionId: string | null;
  activeSessionId: string | null;
  activeContainerId: string | null;
  contextTimelineSessionId: string | null;
  reviewSessionId: string | null;
  documentEditorId: string | null;
  /** Where a new Markdown document lands on the map; null lets the server pick. */
  newDocumentSpot: { posX: number; posY: number } | null;
  showTabSettings: boolean;
  showAgentPanel: boolean;
  showFlowPanel: boolean;
  activeRightPanel: RightPanelKind | null;
  collapsedRightPanels: Partial<Record<RightPanelKind, boolean>>;
  notifications: AppNotification[];
  notificationCenterOpen: boolean;
  /** Lowest severity that is shown; anything below it is dropped. */
  notificationLevel: NotificationSeverity;
  statusNotificationsEnabled: boolean;
  /** Full-screen Scheduled Agents space. */
  scheduledSpaceOpen: boolean;
  /** Run to show when the space opens (from a notification or link). */
  scheduledFocusRunId: string | null;
  /** Bumped by realtime events so the space and badge refetch. */
  scheduledVersion: number;
  /** Agent to show when the space opens (from its map card). */
  scheduledFocusAgentId: string | null;
  /** When set, the space opens a new agent form already in this project tab. */
  scheduledNewInTab: string | null;
  /** Every scheduled agent, kept fresh for the map cards. */
  scheduledAgents: ScheduledAgent[];
  setScheduledAgents: (agents: ScheduledAgent[]) => void;
  upsertScheduledAgent: (agent: ScheduledAgent) => void;
  /** Scheduled agent shown in the right panel. */
  scheduledAgentId: string | null;
  openScheduledAgentPanel: (agentId: string) => void;
  closeScheduledAgentPanel: () => void;
  openScheduledAgent: (agentId: string) => void;
  newScheduledAgentInTab: (tabId: string) => void;
  /** Bumped whenever the to-do list changes on the server. */
  todosVersion: number;
  /** The space log shows only entries about this node when set. */
  spaceLogNodeId: string | null;
  /** Bumped when the server logs something in a space, keyed by space id. */
  spaceLogVersion: Record<string, number>;
  /** Graph changes made by agents, oldest first, for the timeline. */
  graphEvents: GraphEvent[];
  /** Bumped per session when its skills change, so open panels refetch. */
  sessionSkillsVersion: Record<string, number>;
  todos: Todo[];
  /** To-do the panel should highlight when it opens. */
  todoFocusId: string | null;
  scheduledUnread: number;
  /** Whether the live-update WebSocket is open. */
  realtimeConnected: boolean;
  setRealtimeConnected: (connected: boolean) => void;
  /** System dashboard, opened from the toolbar. */
  systemDashboardOpen: boolean;
  setSystemDashboardOpen: (open: boolean) => void;
  /** Full-screen feature switch Releases view. */
  releasesSpaceOpen: boolean;
  settingsOpen: boolean;
  /** Bumped whenever a release row changes on the server. */
  releasesVersion: number;
  /** Releases that need you (action needed or blocked), for the toolbar badge. */
  releasesAttention: number;

  sessionsPanelOpen: boolean;
  /** What the left panel lists: the sessions, or the messages between them. */
  sessionsPanelTab: SessionsPanelTab;
  filters: SessionFilters;
  grouping: SessionGrouping;
  /** Bumped to ask the canvas to centre on activeSessionId. */
  focusRequest: number;
  /** Session whose context panel should scroll to its Plugins section. */
  pluginsRevealSessionId: string | null;

  setSessions: (sessions: Session[]) => void;
  setAgents: (agents: Agent[]) => void;
  setContextLinks: (links: ContextLink[]) => void;
  setCustomDefinitions: (definitions: CustomDefinitionTemplate[]) => void;
  setCustomEditor: (editor: CustomDefinitionEditor | null) => void;
  setContainers: (containers: Container[]) => void;
  setTabs: (tabs: Tab[]) => void;
  setTabFolders: (tabFolders: TabFolder[]) => void;
  setExplorerOpen: (explorerOpen: boolean) => void;
  setSpaceTransfer: (spaceTransfer: AppState['spaceTransfer']) => void;
  setPatternLibrary: (patternLibrary: AppState['patternLibrary']) => void;
  setSkills: (skills: Skill[]) => void;
  setPluginLibrary: (pluginLibrary: PluginSource[]) => void;
  setInjectorLibrary: (injectorLibrary: Injector[]) => void;
  setRepos: (repos: Repo[]) => void;
  setProjectTemplates: (templates: ProjectTemplate[]) => void;
  setFlows: (flows: AgentFlow[]) => void;
  upsertFlow: (flow: AgentFlow) => void;
  removeFlow: (id: string) => void;
  invalidateFlowRun: (runId: string) => void;
  invalidateTimelines: (sessionIds: string[]) => void;
  invalidateSessionDetails: (sessionIds: string[]) => void;
  applyRealtimeSnapshot: (snapshot: RealtimeState) => void;
  markRealtimeConnected: () => void;
  setActiveFlow: (id: string | null) => void;
  setActiveTab: (id: string) => void;
  upsertContainer: (container: Container) => void;
  removeContainer: (id: string) => void;
  setMemory: (containerId: string, entries: MemoryEntry[]) => void;
  setSubagents: (sessionId: string, summary: SubagentSummary) => void;
  setMessaging: (messaging: MessagingState) => void;
  /** Apply a hub returned by the server before the next broadcast arrives. */
  upsertHub: (hub: MessageHub) => void;
  upsertQueue: (queue: WorkQueue) => void;
  upsertDatabase: (database: DatabaseNode) => void;
  upsertFunction: (fn: FunctionNode) => void;
  upsertSource: (source: SourceNode) => void;
  removeSource: (id: string) => void;
  upsertTodoList: (todoList: TodoListNode) => void;
  removeTodoList: (id: string) => void;
  /** Apply a document folder returned by the server, or drop one by id. */
  upsertDocFolder: (folder: DocFolder) => void;
  removeDocFolder: (id: string) => void;
  upsertTrigger: (trigger: Trigger) => void;
  setMachines: (machines: Machine[]) => void;
  receiveMachines: (machines: Machine[]) => void;
  openMachines: () => void;
  openTodos: (todoId?: string | null) => void;
  bumpTodos: () => void;
  openSpaceLog: (nodeId?: string | null) => void;
  bumpSpaceLog: (tabId: string) => void;
  setGraphEvents: (events: GraphEvent[]) => void;
  addGraphEvent: (event: GraphEvent) => void;
  bumpSessionSkills: (sessionIds: string[]) => void;
  setTodos: (todos: Todo[]) => void;
  openMessages: (sessionId: string | null) => void;
  setSessionsPanelTab: (tab: SessionsPanelTab) => void;
  hubId: string | null;
  openHub: (hubId: string) => void;
  closeHub: () => void;
  queueId: string | null;
  openQueue: (queueId: string) => void;
  closeQueue: () => void;
  databaseId: string | null;
  openDatabase: (databaseId: string) => void;
  closeDatabase: () => void;
  functionId: string | null;
  openFunction: (functionId: string) => void;
  closeFunction: () => void;
  sourceId: string | null;
  openSource: (sourceId: string) => void;
  closeSource: () => void;
  todoListId: string | null;
  openTodoList: (todoListId: string) => void;
  closeTodoList: () => void;
  /** Where a new card should go: the middle of what the map shows now. Set by the map; null when no map is shown. */
  mapCenterSpot: ((size?: { width: number; height: number }, avoid?: boolean) => { posX: number; posY: number }) | null;
  setMapCenterSpot: (getter: ((size?: { width: number; height: number }, avoid?: boolean) => { posX: number; posY: number }) | null) => void;
  triggerId: string | null;
  openTrigger: (triggerId: string) => void;
  closeTrigger: () => void;
  setActiveSession: (id: string | null) => void;
  setActiveContainer: (id: string | null) => void;
  setContextTimelineSession: (id: string | null) => void;
  setReviewSession: (id: string | null) => void;
  setDocumentEditor: (id: string | null, spot?: { posX: number; posY: number } | null) => void;
  setShowTabSettings: (show: boolean) => void;
  setShowAgentPanel: (show: boolean) => void;
  setShowFlowPanel: (show: boolean) => void;
  setRightPanelCollapsed: (panel: RightPanelKind, collapsed: boolean) => void;
  enableStatusNotifications: () => void;
  reconcileSessionStatuses: (statuses: SessionStatusSnapshotEntry[]) => void;
  enqueueNotification: (notification: AppNotification) => void;
  dismissNotification: (id: string) => void;
  dismissToast: (id: string) => void;
  clearNotifications: () => void;
  setNotificationLevel: (level: NotificationSeverity) => void;
  setNotificationCenterOpen: (open: boolean) => void;
  openScheduledSpace: (runId?: string | null) => void;
  closeScheduledSpace: () => void;
  bumpScheduled: () => void;
  setScheduledUnread: (count: number) => void;
  openReleasesSpace: () => void;
  closeReleasesSpace: () => void;
  openSettings: () => void;
  closeSettings: () => void;
  bumpReleases: () => void;
  setReleasesAttention: (count: number) => void;

  setSessionsPanelOpen: (open: boolean) => void;
  setFilters: (patch: Partial<SessionFilters>) => void;
  resetFilters: () => void;
  setGrouping: (grouping: SessionGrouping) => void;
  focusSession: (id: string) => void;
  revealSessionPlugins: (id: string) => void;
  clearPluginsReveal: () => void;

  addSession: (session: Session) => void;
  updateSession: (session: Session) => void;
  removeSession: (id: string) => void;
  applyTabClose: (result: TabCloseResult) => void;
  addContextLink: (link: ContextLink) => void;
  removeContextLink: (id: string) => void;
}

export const useStore = create<AppState>((set, get) => ({
  sessions: [],
  agents: [],
  contextLinks: [],
  customDefinitions: [],
  customEditor: null,
  containers: [],
  tabs: [],
  tabFolders: [],
  explorerOpen: false,
  spaceTransfer: null,
  patternLibrary: null,
  skills: [],
  pluginLibrary: null,
  injectorLibrary: null,
  repos: [],
  projectTemplates: [],
  flows: [],
  flowRunInvalidations: {},
  timelineInvalidations: {},
  sessionDetailInvalidations: {},
  realtimeEpoch: 0,
  activeFlowId: null,
  activeTabId: readPersistedActiveTabId(),
  memory: {},
  subagents: {},
  messaging: null,
  machines: [],
  machinesRevision: 0,
  messagesSessionId: null,
  hubId: null,
  queueId: null,
  databaseId: null,
  functionId: null,
  sourceId: null,
  todoListId: null,
  mapCenterSpot: null,
  triggerId: null,
  activeSessionId: null,
  activeContainerId: null,
  contextTimelineSessionId: null,
  reviewSessionId: null,
  documentEditorId: null,
  newDocumentSpot: null,
  setDocumentEditor: (documentEditorId, spot) => set({ documentEditorId, newDocumentSpot: spot ?? null }),
  setReviewSession: (reviewSessionId) => set({ reviewSessionId }),
  showTabSettings: false,
  showAgentPanel: false,
  showFlowPanel: false,
  // The to-do list greets you on load, except on phones where it would cover the map.
  activeRightPanel: matchesMedia(PHONE_QUERY) ? null : 'todos',
  collapsedRightPanels: {},
  notifications: [],
  notificationCenterOpen: false,
  notificationLevel: readNotificationLevel(),
  statusNotificationsEnabled: false,
  scheduledSpaceOpen: false,
  scheduledFocusRunId: null,
  scheduledVersion: 0,
  scheduledFocusAgentId: null,
  scheduledNewInTab: null,
  scheduledAgents: [],
  setScheduledAgents: (scheduledAgents) => set({ scheduledAgents }),
  upsertScheduledAgent: (agent) =>
    set((state) => ({
      scheduledAgents: state.scheduledAgents.some((item) => item.id === agent.id)
        ? state.scheduledAgents.map((item) => (item.id === agent.id ? agent : item))
        : [...state.scheduledAgents, agent],
    })),
  scheduledAgentId: null,
  openScheduledAgentPanel: (scheduledAgentId) =>
    set({
      scheduledAgentId,
      activeRightPanel: 'scheduled-agent',
      showTabSettings: false,
      showAgentPanel: false,
      activeContainerId: null,
      contextTimelineSessionId: null,
    }),
  closeScheduledAgentPanel: () =>
    set((state) => ({
      scheduledAgentId: null,
      activeRightPanel: state.activeRightPanel === 'scheduled-agent' ? null : state.activeRightPanel,
    })),
  openScheduledAgent: (agentId) =>
    set({ scheduledSpaceOpen: true, scheduledFocusRunId: null, scheduledFocusAgentId: agentId, scheduledNewInTab: null, notificationCenterOpen: false }),
  newScheduledAgentInTab: (tabId) =>
    set({ scheduledSpaceOpen: true, scheduledFocusRunId: null, scheduledFocusAgentId: null, scheduledNewInTab: tabId, notificationCenterOpen: false }),
  todosVersion: 0,
  spaceLogNodeId: null,
  spaceLogVersion: {},
  graphEvents: [],
  sessionSkillsVersion: {},
  todos: [],
  todoFocusId: null,
  scheduledUnread: 0,
  realtimeConnected: false,
  setRealtimeConnected: (realtimeConnected) => set({ realtimeConnected }),
  systemDashboardOpen: false,
  setSystemDashboardOpen: (systemDashboardOpen) => set({ systemDashboardOpen }),
  releasesSpaceOpen: false,
  settingsOpen: false,
  releasesVersion: 0,
  releasesAttention: 0,

  sessionsPanelOpen: false,
  sessionsPanelTab: 'sessions',
  filters: EMPTY_FILTERS,
  grouping: 'none',
  focusRequest: 0,
  pluginsRevealSessionId: null,

  setSessions: (sessions) => set((state) => {
    const sessionIds = new Set(sessions.map((session) => session.id));
    const activeSessionRemoved =
      state.activeSessionId !== null && !sessionIds.has(state.activeSessionId);
    const timelineSessionRemoved =
      state.contextTimelineSessionId !== null &&
      !sessionIds.has(state.contextTimelineSessionId);
    return {
      sessions,
      subagents: Object.fromEntries(
        Object.entries(state.subagents).filter(([sessionId]) => sessionIds.has(sessionId))
      ),
      timelineInvalidations: Object.fromEntries(
        Object.entries(state.timelineInvalidations)
          .filter(([sessionId]) => sessionIds.has(sessionId))
      ),
      sessionDetailInvalidations: Object.fromEntries(
        Object.entries(state.sessionDetailInvalidations)
          .filter(([sessionId]) => sessionIds.has(sessionId))
      ),
      activeSessionId: activeSessionRemoved ? null : state.activeSessionId,
      contextTimelineSessionId: timelineSessionRemoved
        ? null
        : state.contextTimelineSessionId,
      showAgentPanel: activeSessionRemoved ? false : state.showAgentPanel,
      activeRightPanel:
        activeSessionRemoved &&
        (state.activeRightPanel === 'session-context' ||
          state.activeRightPanel === 'session-manager')
          ? null
          : state.activeRightPanel,
    };
  }),
  setAgents: (agents) => set({ agents }),
  setContextLinks: (links) => set({ contextLinks: links }),
  setCustomDefinitions: (customDefinitions) => set({ customDefinitions }),
  setCustomEditor: (customEditor) => set({ customEditor }),
  setContainers: (containers) => set((state) => {
    const containerIds = new Set(containers.map((container) => container.id));
    const activeContainerRemoved =
      state.activeContainerId !== null &&
      getScopedContainer(containers, state.activeContainerId, state.activeTabId) === undefined;
    return {
      containers,
      memory: Object.fromEntries(
        Object.entries(state.memory).filter(([containerId]) => containerIds.has(containerId))
      ),
      activeContainerId: activeContainerRemoved ? null : state.activeContainerId,
      activeRightPanel:
        activeContainerRemoved && state.activeRightPanel === 'memory'
          ? null
          : state.activeRightPanel,
    };
  }),
  setTabs: (tabs) =>
    set((state) => {
      const activeTabId = resolveActiveTabId(tabs, state.activeTabId);
      const activeTabChanged = activeTabId !== state.activeTabId;
      if (activeTabChanged) persistActiveTabId(activeTabId);
      return {
        tabs,
        activeTabId,
        activeContainerId: activeTabChanged ? null : state.activeContainerId,
        activeRightPanel:
          activeTabChanged && state.activeRightPanel === 'memory'
            ? null
            : state.activeRightPanel,
      };
    }),
  setTabFolders: (tabFolders) => set({ tabFolders }),
  setExplorerOpen: (explorerOpen) => set({ explorerOpen }),
  setSpaceTransfer: (spaceTransfer) => set({ spaceTransfer }),
  setPatternLibrary: (patternLibrary) => set({ patternLibrary }),
  setSkills: (skills) => set({ skills }),
  setPluginLibrary: (pluginLibrary) => set({ pluginLibrary }),
  setInjectorLibrary: (injectorLibrary) => set({ injectorLibrary }),
  setRepos: (repos) => set({ repos }),
  setProjectTemplates: (projectTemplates) => set({ projectTemplates }),
  setFlows: (flows) => set((state) => ({
    flows,
    activeFlowId: state.activeFlowId && flows.some((flow) => flow.id === state.activeFlowId)
      ? state.activeFlowId
      : flows[0]?.id ?? null,
  })),
  upsertFlow: (flow) => set((state) => ({
    flows: state.flows.some((item) => item.id === flow.id)
      ? state.flows.map((item) => item.id === flow.id ? flow : item)
      : [flow, ...state.flows],
  })),
  removeFlow: (id) => set((state) => ({
    flows: state.flows.filter((flow) => flow.id !== id),
    activeFlowId: state.activeFlowId === id ? null : state.activeFlowId,
  })),
  invalidateFlowRun: (runId) => set((state) => {
    const previous = state.flowRunInvalidations[runId] ?? 0;
    const remaining = { ...state.flowRunInvalidations };
    delete remaining[runId];
    const next = {
      ...remaining,
      [runId]: previous + 1,
    };
    const ids = Object.keys(next);
    for (const staleId of ids.slice(0, Math.max(0, ids.length - 100))) delete next[staleId];
    return { flowRunInvalidations: next };
  }),
  invalidateTimelines: (sessionIds) => set((state) => {
    const timelineInvalidations = { ...state.timelineInvalidations };
    const existing = new Set(state.sessions.map((session) => session.id));
    for (const id of new Set(sessionIds)) {
      if (!existing.has(id)) continue;
      timelineInvalidations[id] = (timelineInvalidations[id] ?? 0) + 1;
    }
    return { timelineInvalidations };
  }),
  invalidateSessionDetails: (sessionIds) => set((state) => {
    const sessionDetailInvalidations = { ...state.sessionDetailInvalidations };
    const existing = new Set(state.sessions.map((session) => session.id));
    for (const id of new Set(sessionIds)) {
      if (!existing.has(id)) continue;
      sessionDetailInvalidations[id] = (sessionDetailInvalidations[id] ?? 0) + 1;
    }
    return { sessionDetailInvalidations };
  }),
  applyRealtimeSnapshot: (snapshot) => set((state) => {
    const sessionIds = new Set(snapshot.sessions.map((session) => session.id));
    const containerIds = new Set(snapshot.containers.map((container) => container.id));
    const flowIds = new Set(snapshot.flows.map((flow) => flow.id));
    const memory = Object.fromEntries(
      Object.entries(state.memory).filter(([containerId]) => containerIds.has(containerId))
    );
    const timelineInvalidations = Object.fromEntries(
      Object.entries(state.timelineInvalidations).filter(([sessionId]) => sessionIds.has(sessionId))
    );
    const sessionDetailInvalidations = Object.fromEntries(
      Object.entries(state.sessionDetailInvalidations).filter(([sessionId]) => sessionIds.has(sessionId))
    );
    const activeSessionRemoved =
      state.activeSessionId !== null && !sessionIds.has(state.activeSessionId);
    const timelineSessionRemoved =
      state.contextTimelineSessionId !== null &&
      !sessionIds.has(state.contextTimelineSessionId);
    const activeFlowRemoved =
      state.activeFlowId !== null && !flowIds.has(state.activeFlowId);
    const activeTabId = resolveActiveTabId(snapshot.tabs, state.activeTabId);
    if (activeTabId !== state.activeTabId) persistActiveTabId(activeTabId);
    const activeContainerRemoved =
      state.activeContainerId !== null &&
      getScopedContainer(snapshot.containers, state.activeContainerId, activeTabId) === undefined;

    return {
      sessions: snapshot.sessions,
      agents: snapshot.agents,
      contextLinks: snapshot.contextLinks,
      customDefinitions: snapshot.customDefinitions,
      containers: snapshot.containers,
      tabs: snapshot.tabs,
      skills: snapshot.skills,
      repos: snapshot.repos,
      projectTemplates: snapshot.projectTemplates,
      flows: snapshot.flows,
      subagents: snapshot.subagents,
      messaging: snapshot.messaging ?? state.messaging,
      machines: snapshot.machines ?? state.machines,
      memory,
      timelineInvalidations,
      sessionDetailInvalidations,
      activeTabId,
      activeSessionId: activeSessionRemoved ? null : state.activeSessionId,
      activeContainerId: activeContainerRemoved ? null : state.activeContainerId,
      activeFlowId:
        activeFlowRemoved
          ? snapshot.flows.find((flow) => flow.tab_id === activeTabId)?.id ?? null
          : state.activeFlowId,
      contextTimelineSessionId: timelineSessionRemoved
        ? null
        : state.contextTimelineSessionId,
      showAgentPanel: activeSessionRemoved ? false : state.showAgentPanel,
      showFlowPanel: activeFlowRemoved ? false : state.showFlowPanel,
      activeRightPanel:
        (activeSessionRemoved &&
          (state.activeRightPanel === 'session-context' ||
            state.activeRightPanel === 'session-manager')) ||
        (activeContainerRemoved && state.activeRightPanel === 'memory') ||
        (activeFlowRemoved && state.activeRightPanel === 'agent-flow')
          ? null
          : state.activeRightPanel,
    };
  }),
  markRealtimeConnected: () => set((state) => ({ realtimeEpoch: state.realtimeEpoch + 1 })),
  setActiveFlow: (id) => set({ activeFlowId: id }),
  setActiveTab: (id) =>
    set((state) => {
      persistActiveTabId(id);
      return {
        activeTabId: id,
        activeSessionId: null,
        activeContainerId: state.activeTabId === id ? state.activeContainerId : null,
        showAgentPanel: false,
        activeRightPanel:
          state.activeRightPanel === 'session-context' ||
          state.activeRightPanel === 'session-manager' ||
          (state.activeTabId !== id && state.activeRightPanel === 'memory')
            ? null
            : state.activeRightPanel,
      };
    }),
  upsertContainer: (container) =>
    set((s) => ({
      containers: s.containers.some((c) => c.id === container.id)
        ? s.containers.map((c) => (c.id === container.id ? container : c))
        : [...s.containers, container],
    })),
  removeContainer: (id) =>
    set((s) => {
      const memory = { ...s.memory };
      delete memory[id];
      return {
        containers: s.containers.filter((c) => c.id !== id),
        memory,
        activeContainerId: s.activeContainerId === id ? null : s.activeContainerId,
        activeRightPanel:
          s.activeContainerId === id && s.activeRightPanel === 'memory'
            ? null
            : s.activeRightPanel,
      };
    }),
  setMemory: (containerId, entries) =>
    set((s) => ({ memory: { ...s.memory, [containerId]: entries } })),
  setSubagents: (sessionId, summary) =>
    set((s) => ({ subagents: { ...s.subagents, [sessionId]: summary } })),
  setMessaging: (messaging) => set({ messaging }),
  upsertHub: (hub) =>
    set((state) => state.messaging ? {
      messaging: {
        ...state.messaging,
        hubs: (state.messaging.hubs ?? []).some((item) => item.id === hub.id)
          ? (state.messaging.hubs ?? []).map((item) => (item.id === hub.id ? hub : item))
          : [...(state.messaging.hubs ?? []), hub],
      },
    } : {}),
  upsertQueue: (queue) =>
    set((state) => state.messaging ? {
      messaging: {
        ...state.messaging,
        queues: (state.messaging.queues ?? []).some((item) => item.id === queue.id)
          ? (state.messaging.queues ?? []).map((item) => (item.id === queue.id ? queue : item))
          : [...(state.messaging.queues ?? []), queue],
      },
    } : {}),
  upsertDatabase: (database) =>
    set((state) => state.messaging ? {
      messaging: {
        ...state.messaging,
        databases: (state.messaging.databases ?? []).some((item) => item.id === database.id)
          ? (state.messaging.databases ?? []).map((item) => (item.id === database.id ? database : item))
          : [...(state.messaging.databases ?? []), database],
      },
    } : {}),
  upsertDocFolder: (folder) =>
    set((state) => state.messaging ? {
      messaging: {
        ...state.messaging,
        // A document is in one folder at a time, so filing it here takes it out of any other.
        docFolders: [
          ...(state.messaging.docFolders ?? []).filter((item) => item.id !== folder.id).map((item) => ({
            ...item, document_ids: item.document_ids.filter((id) => !folder.document_ids.includes(id)),
          })),
          folder,
        ].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)),
      },
    } : {}),
  removeDocFolder: (id) =>
    set((state) => state.messaging ? {
      messaging: { ...state.messaging, docFolders: (state.messaging.docFolders ?? []).filter((item) => item.id !== id) },
    } : {}),
  upsertFunction: (fn) =>
    set((state) => state.messaging ? {
      messaging: {
        ...state.messaging,
        functions: (state.messaging.functions ?? []).some((item) => item.id === fn.id)
          ? (state.messaging.functions ?? []).map((item) => (item.id === fn.id ? fn : item))
          : [...(state.messaging.functions ?? []), fn],
      },
    } : {}),
  upsertSource: (source) =>
    set((state) => state.messaging ? {
      messaging: {
        ...state.messaging,
        sources: (state.messaging.sources ?? []).some((item) => item.id === source.id)
          ? (state.messaging.sources ?? []).map((item) => (item.id === source.id ? source : item))
          : [...(state.messaging.sources ?? []), source],
      },
    } : {}),
  removeSource: (id) =>
    set((state) => state.messaging ? {
      messaging: { ...state.messaging, sources: (state.messaging.sources ?? []).filter((item) => item.id !== id) },
    } : {}),
  upsertTodoList: (todoList) =>
    set((state) => state.messaging ? {
      messaging: {
        ...state.messaging,
        todoLists: (state.messaging.todoLists ?? []).some((item) => item.id === todoList.id)
          ? (state.messaging.todoLists ?? []).map((item) => (item.id === todoList.id ? todoList : item))
          : [...(state.messaging.todoLists ?? []), todoList],
      },
    } : {}),
  removeTodoList: (id) =>
    set((state) => state.messaging ? {
      messaging: { ...state.messaging, todoLists: (state.messaging.todoLists ?? []).filter((item) => item.id !== id) },
    } : {}),
  upsertTrigger: (trigger) =>
    set((state) => state.messaging ? {
      messaging: {
        ...state.messaging,
        triggers: (state.messaging.triggers ?? []).some((item) => item.id === trigger.id)
          ? (state.messaging.triggers ?? []).map((item) => (item.id === trigger.id ? trigger : item))
          : [...(state.messaging.triggers ?? []), trigger],
      },
    } : {}),
  setMachines: (machines) => set({ machines }),
  receiveMachines: (machines) => set((state) => ({ machines, machinesRevision: state.machinesRevision + 1 })),
  openMachines: () =>
    set({
      activeRightPanel: 'machines',
      showTabSettings: false,
      showAgentPanel: false,
      activeContainerId: null,
      contextTimelineSessionId: null,
    }),
  openTodos: (todoId = null) =>
    set({
      activeRightPanel: 'todos',
      todoFocusId: todoId,
      notificationCenterOpen: false,
      showTabSettings: false,
      showAgentPanel: false,
      activeContainerId: null,
      contextTimelineSessionId: null,
    }),
  bumpTodos: () => set((state) => ({ todosVersion: state.todosVersion + 1 })),
  openSpaceLog: (nodeId = null) =>
    set({
      activeRightPanel: 'space-log',
      spaceLogNodeId: nodeId,
      notificationCenterOpen: false,
      showTabSettings: false,
      showAgentPanel: false,
      activeContainerId: null,
      contextTimelineSessionId: null,
    }),
  bumpSpaceLog: (tabId) => set((state) => ({ spaceLogVersion: { ...state.spaceLogVersion, [tabId]: (state.spaceLogVersion[tabId] ?? 0) + 1 } })),
  setGraphEvents: (graphEvents) => set({ graphEvents }),
  addGraphEvent: (event) =>
    set((state) => state.graphEvents.some((item) => item.id === event.id)
      ? state
      : { graphEvents: [...state.graphEvents, event].slice(-1000) }),
  bumpSessionSkills: (sessionIds) =>
    set((state) => {
      const next = { ...state.sessionSkillsVersion };
      for (const id of sessionIds) next[id] = (next[id] ?? 0) + 1;
      return { sessionSkillsVersion: next };
    }),
  setTodos: (todos) => set({ todos }),
  openMessages: (sessionId) =>
    set({ messagesSessionId: sessionId, sessionsPanelTab: 'messages', sessionsPanelOpen: true }),
  openHub: (hubId) =>
    set({
      hubId,
      activeRightPanel: 'hub',
      showTabSettings: false,
      showAgentPanel: false,
      activeContainerId: null,
      contextTimelineSessionId: null,
    }),
  closeHub: () =>
    set((state) => ({
      hubId: null,
      activeRightPanel: state.activeRightPanel === 'hub' ? null : state.activeRightPanel,
    })),
  openQueue: (queueId) =>
    set({
      queueId,
      activeRightPanel: 'queue',
      showTabSettings: false,
      showAgentPanel: false,
      activeContainerId: null,
      contextTimelineSessionId: null,
    }),
  closeQueue: () =>
    set((state) => ({
      queueId: null,
      activeRightPanel: state.activeRightPanel === 'queue' ? null : state.activeRightPanel,
    })),
  openDatabase: (databaseId) =>
    set({
      databaseId,
      activeRightPanel: 'database',
      showTabSettings: false,
      showAgentPanel: false,
      activeContainerId: null,
      contextTimelineSessionId: null,
    }),
  closeDatabase: () =>
    set((state) => ({
      databaseId: null,
      activeRightPanel: state.activeRightPanel === 'database' ? null : state.activeRightPanel,
    })),
  openFunction: (functionId) =>
    set({
      functionId,
      activeRightPanel: 'function',
      showTabSettings: false,
      showAgentPanel: false,
      activeContainerId: null,
      contextTimelineSessionId: null,
    }),
  closeFunction: () =>
    set((state) => ({
      functionId: null,
      activeRightPanel: state.activeRightPanel === 'function' ? null : state.activeRightPanel,
    })),
  openSource: (sourceId) =>
    set({
      sourceId,
      activeRightPanel: 'source',
      showTabSettings: false,
      showAgentPanel: false,
      activeContainerId: null,
      contextTimelineSessionId: null,
    }),
  closeSource: () =>
    set((state) => ({
      sourceId: null,
      activeRightPanel: state.activeRightPanel === 'source' ? null : state.activeRightPanel,
    })),
  openTodoList: (todoListId) =>
    set({
      todoListId,
      activeRightPanel: 'todoList',
      showTabSettings: false,
      showAgentPanel: false,
      activeContainerId: null,
      contextTimelineSessionId: null,
    }),
  closeTodoList: () =>
    set((state) => ({
      todoListId: null,
      activeRightPanel: state.activeRightPanel === 'todoList' ? null : state.activeRightPanel,
    })),
  setMapCenterSpot: (getter) => set({ mapCenterSpot: getter }),
  openTrigger: (triggerId) =>
    set({
      triggerId,
      activeRightPanel: 'trigger',
      showTabSettings: false,
      showAgentPanel: false,
      activeContainerId: null,
      contextTimelineSessionId: null,
    }),
  closeTrigger: () =>
    set((state) => ({
      triggerId: null,
      activeRightPanel: state.activeRightPanel === 'trigger' ? null : state.activeRightPanel,
    })),
  setSessionsPanelTab: (sessionsPanelTab) => set({ sessionsPanelTab }),
  setActiveSession: (id) =>
    set((state) =>
      id
        ? {
            activeSessionId: id,
            activeContainerId: null,
            contextTimelineSessionId: null,
            showTabSettings: false,
            showAgentPanel: false,
            activeRightPanel: 'session-context',
          }
        : {
            activeSessionId: null,
            activeRightPanel:
              state.activeRightPanel === 'session-context' ||
              state.activeRightPanel === 'session-manager'
                ? null
                : state.activeRightPanel,
            showAgentPanel: false,
          }
    ),
  setActiveContainer: (id) =>
    set((state) => {
      const scopedId =
        id && getScopedContainer(state.containers, id, state.activeTabId) ? id : null;
      return {
        activeContainerId: scopedId,
        contextTimelineSessionId: scopedId ? null : state.contextTimelineSessionId,
        showTabSettings: scopedId ? false : state.showTabSettings,
        showAgentPanel: scopedId ? false : state.showAgentPanel,
        showFlowPanel: scopedId ? false : state.showFlowPanel,
        activeRightPanel: scopedId
          ? 'memory'
          : state.activeRightPanel === 'memory'
            ? null
            : state.activeRightPanel,
      };
    }),
  setContextTimelineSession: (id) =>
    set((state) =>
      id
        ? {
            contextTimelineSessionId: id,
            activeRightPanel: null,
            showTabSettings: false,
            showAgentPanel: false,
            activeContainerId: null,
          }
        : {
            contextTimelineSessionId: null,
            activeRightPanel: state.activeRightPanel,
          }
    ),
  setShowTabSettings: (show) =>
    set((state) => ({
      showTabSettings: show,
      showAgentPanel: show ? false : state.showAgentPanel,
      showFlowPanel: show ? false : state.showFlowPanel,
      activeContainerId: show ? null : state.activeContainerId,
      contextTimelineSessionId: show ? null : state.contextTimelineSessionId,
      activeRightPanel: show
        ? 'project-settings'
        : state.activeRightPanel === 'project-settings'
          ? null
          : state.activeRightPanel,
    })),
  setShowAgentPanel: (show) =>
    set((state) => ({
      showAgentPanel: show,
      showTabSettings: show ? false : state.showTabSettings,
      showFlowPanel: show ? false : state.showFlowPanel,
      activeContainerId: show ? null : state.activeContainerId,
      contextTimelineSessionId: show ? null : state.contextTimelineSessionId,
      activeRightPanel: show
        ? 'session-manager'
        : state.activeRightPanel === 'session-manager'
          ? null
          : state.activeRightPanel,
    })),
  setShowFlowPanel: (show) =>
    set((state) => {
      // The flow stays "clicked" while another right panel borrows the slot
      // (e.g. session details). A toggle asking to hide it while it isn't the
      // panel on screen therefore means "bring it back", not "unclick it".
      const nextShow =
        !show && state.showFlowPanel && state.activeRightPanel !== 'agent-flow'
          ? true
          : show;
      return {
        showFlowPanel: nextShow,
        showTabSettings: nextShow ? false : state.showTabSettings,
        showAgentPanel: nextShow ? false : state.showAgentPanel,
        activeContainerId: nextShow ? null : state.activeContainerId,
        contextTimelineSessionId: nextShow ? null : state.contextTimelineSessionId,
        activeRightPanel: nextShow
          ? 'agent-flow'
          : state.activeRightPanel === 'agent-flow'
            ? null
            : state.activeRightPanel,
      };
    }),
  setRightPanelCollapsed: (panel, collapsed) =>
    set((state) => ({
      collapsedRightPanels: {
        ...state.collapsedRightPanels,
        [panel]: collapsed,
      },
    })),
  enableStatusNotifications: () => set({ statusNotificationsEnabled: true }),
  reconcileSessionStatuses: (statuses) =>
    set((state) => ({
      sessions: reconcileSessionStatusSnapshot(state.sessions, statuses),
    })),
  enqueueNotification: (notification) =>
    set((state) => meetsNotificationLevel(notification.severity, state.notificationLevel) ? {
      notifications: notification.type === 'agent-graph'
        ? enqueueAgentGraphNotification(state.notifications, notification)
        : enqueueBoundedNotification(state.notifications, notification),
    } : state),
  dismissNotification: (id) =>
    set((state) => ({
      notifications: state.notifications.filter((notification) => notification.id !== id),
    })),
  dismissToast: (id) =>
    set((state) => ({
      notifications: state.notifications.map((notification) =>
        notification.id === id
          ? { ...notification, toastVisible: false }
          : notification
      ),
    })),
  clearNotifications: () => set({ notifications: [] }),
  setNotificationLevel: (level) => {
    persistNotificationLevel(level);
    set((state) => ({
      notificationLevel: level,
      notifications: state.notifications.filter((item) => meetsNotificationLevel(item.severity, level)),
    }));
  },
  setNotificationCenterOpen: (open) =>
    set((state) => ({
      notificationCenterOpen: open,
      notifications: open
        ? state.notifications.map((notification) =>
            notification.read ? notification : { ...notification, read: true }
          )
        : state.notifications,
    })),

  openScheduledSpace: (runId = null) =>
    set({ scheduledSpaceOpen: true, scheduledFocusRunId: runId, scheduledFocusAgentId: null, scheduledNewInTab: null, notificationCenterOpen: false }),
  closeScheduledSpace: () => set({ scheduledSpaceOpen: false, scheduledFocusRunId: null, scheduledFocusAgentId: null, scheduledNewInTab: null }),
  bumpScheduled: () => set((state) => ({ scheduledVersion: state.scheduledVersion + 1 })),
  setScheduledUnread: (scheduledUnread) => set({ scheduledUnread }),
  openReleasesSpace: () => set({ releasesSpaceOpen: true, notificationCenterOpen: false }),
  closeReleasesSpace: () => set({ releasesSpaceOpen: false }),
  openSettings: () => set({ settingsOpen: true, notificationCenterOpen: false }),
  closeSettings: () => set({ settingsOpen: false }),
  bumpReleases: () => set((state) => ({ releasesVersion: state.releasesVersion + 1 })),
  setReleasesAttention: (releasesAttention) => set({ releasesAttention }),

  setSessionsPanelOpen: (open) => set({ sessionsPanelOpen: open }),
  setFilters: (patch) => set((s) => ({ filters: { ...s.filters, ...patch } })),
  resetFilters: () => set({ filters: EMPTY_FILTERS }),
  setGrouping: (grouping) => set({ grouping }),
  focusSession: (id) =>
    set((s) => ({
      activeSessionId: id,
      activeContainerId: null,
      contextTimelineSessionId: null,
      showTabSettings: false,
      showAgentPanel: false,
      showFlowPanel: false,
      activeRightPanel: 'session-context',
      focusRequest: s.focusRequest + 1,
    })),
  revealSessionPlugins: (id) => {
    get().setActiveSession(id);
    set({ pluginsRevealSessionId: id });
  },
  clearPluginsReveal: () => set({ pluginsRevealSessionId: null }),

  addSession: (session) =>
    set((s) => ({
      sessions: s.sessions.some((item) => item.id === session.id)
        ? s.sessions.map((item) => item.id === session.id ? session : item)
        : [...s.sessions, session],
    })),

  updateSession: (session) =>
    set((s) => ({
      sessions: s.sessions.some((item) => item.id === session.id)
        ? s.sessions.map((item) => (item.id === session.id ? session : item))
        : [...s.sessions, session],
    })),

  removeSession: (id) =>
    set((s) => {
      const timelineInvalidations = { ...s.timelineInvalidations };
      delete timelineInvalidations[id];
      const sessionDetailInvalidations = { ...s.sessionDetailInvalidations };
      delete sessionDetailInvalidations[id];
      const subagents = { ...s.subagents };
      delete subagents[id];
      return {
      sessions: s.sessions.filter((sess) => sess.id !== id),
      contextLinks: s.contextLinks.filter(
        (l) => l.source_session_id !== id && l.target_session_id !== id
      ),
      timelineInvalidations,
      sessionDetailInvalidations,
      subagents,
      activeSessionId: s.activeSessionId === id ? null : s.activeSessionId,
      contextTimelineSessionId:
        s.contextTimelineSessionId === id ? null : s.contextTimelineSessionId,
      showAgentPanel: s.activeSessionId === id ? false : s.showAgentPanel,
      activeRightPanel:
        s.activeSessionId === id &&
        (s.activeRightPanel === 'session-context' || s.activeRightPanel === 'session-manager')
          ? null
          : s.activeRightPanel,
    };
    }),

  applyTabClose: (result) =>
    set((state) => {
      const terminated = new Set(result.terminatedSessionIds);
      const moved = new Set(result.movedSessionIds);
      const deletedContainers = new Set(result.deletedContainerIds);
      const movedContainers = new Set(result.movedContainerIds);
      const movedFlows = new Set(result.movedFlowIds);
      const deletedFlows = new Set(result.deletedFlowIds);
      const removedLinks = new Set(result.removedLinkIds);
      const closeAlreadyApplied = !state.tabs.some((tab) => tab.id === result.tabId);
      const tabs = closeAlreadyApplied ? state.tabs : result.tabs;
      const sessions = state.sessions
        .filter((session) => !terminated.has(session.id))
        .map((session) =>
          moved.has(session.id) && session.tab_id === result.tabId
            ? { ...session, tab_id: result.generalTabId }
            : session
        );
      const containers = state.containers
        .filter((container) => !deletedContainers.has(container.id))
        .map((container) =>
          movedContainers.has(container.id) && container.tab_id === result.tabId
            ? { ...container, tab_id: result.generalTabId }
            : container
        );
      const activeSessionRemoved =
        state.activeSessionId !== null && terminated.has(state.activeSessionId);
      const timelineSessionRemoved =
        state.contextTimelineSessionId !== null &&
        terminated.has(state.contextTimelineSessionId);
      const activeContainerRemoved =
        state.activeContainerId !== null && deletedContainers.has(state.activeContainerId);
      const activeFlowRemoved =
        state.activeFlowId !== null && deletedFlows.has(state.activeFlowId);
      const subagents = { ...state.subagents };
      for (const id of terminated) delete subagents[id];
      const memory = { ...state.memory };
      for (const id of deletedContainers) delete memory[id];
      const timelineInvalidations = { ...state.timelineInvalidations };
      const sessionDetailInvalidations = { ...state.sessionDetailInvalidations };
      for (const id of terminated) {
        delete timelineInvalidations[id];
        delete sessionDetailInvalidations[id];
      }

      return {
        tabs,
        activeTabId:
          state.activeTabId === result.tabId ||
          !tabs.some((tab) => tab.id === state.activeTabId)
            ? result.generalTabId
            : state.activeTabId,
        sessions,
        containers,
        contextLinks: state.contextLinks.filter(
          (link) =>
            !removedLinks.has(link.id) &&
            !terminated.has(link.source_session_id) &&
            !terminated.has(link.target_session_id)
        ),
        flows: state.flows
          .filter((flow) => !deletedFlows.has(flow.id))
          .map((flow) =>
            movedFlows.has(flow.id) && flow.tab_id === result.tabId
              ? { ...flow, tab_id: result.generalTabId }
              : flow
          ),
        activeFlowId: activeFlowRemoved ? null : state.activeFlowId,
        activeSessionId: activeSessionRemoved ? null : state.activeSessionId,
        activeContainerId: activeContainerRemoved ? null : state.activeContainerId,
        contextTimelineSessionId: timelineSessionRemoved
          ? null
          : state.contextTimelineSessionId,
        showAgentPanel: activeSessionRemoved ? false : state.showAgentPanel,
        showFlowPanel: activeFlowRemoved ? false : state.showFlowPanel,
        activeRightPanel:
          (activeSessionRemoved &&
            (state.activeRightPanel === 'session-context' ||
              state.activeRightPanel === 'session-manager')) ||
          (activeContainerRemoved && state.activeRightPanel === 'memory') ||
          (activeFlowRemoved && state.activeRightPanel === 'agent-flow')
            ? null
            : state.activeRightPanel,
        subagents,
        memory,
        timelineInvalidations,
        sessionDetailInvalidations,
      };
    }),

  addContextLink: (link) =>
    set((s) => ({
      contextLinks: s.contextLinks.some((item) => item.id === link.id)
        ? s.contextLinks.map((item) => item.id === link.id ? link : item)
        : [...s.contextLinks, link],
    })),

  removeContextLink: (id) =>
    set((s) => ({ contextLinks: s.contextLinks.filter((l) => l.id !== id) })),
}));
