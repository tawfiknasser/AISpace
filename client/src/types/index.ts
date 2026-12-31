export type SessionCli = 'copilot' | 'claude';

export type SessionStatus = 'idle' | 'running' | 'waiting';

export interface Session {
  id: string;
  kind?: 'session' | 'document';
  document?: { version: number; preview: string; line_count: number; source?: DocumentSource | null };
  /** Set while an AI review reply or revision is running for this node. */
  review_activity?: {
    review_id: string;
    action: 'revision' | 'comments' | null;
    model: string | null;
    started_at: string | null;
  } | null;
  name: string;
  status: SessionStatus;
  shell: string;
  copilot_session_id: string | null;
  copilot_workspace_id: string | null;
  copilot_app_managed: number;
  /** The coding CLI the session runs. Missing means GitHub Copilot CLI. */
  cli?: SessionCli;
  /** Set once the first conversation exists; the CLI can no longer change. */
  cli_locked?: boolean;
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
  /** Plugins loaded on the next launch. */
  plugins: SessionPluginRef[];
  /** Plugins the running terminal was launched with; null when unknown or inactive. */
  active_plugins: string[] | null;
  /** Instructions injected into this session, in order; later ones win. */
  injectors?: InjectorRef[];
  /** Set on the project's captain, which reads the whole space; it is not drawn on the map. */
  captain?: boolean;
  container_id: string | null;
  tab_id: string | null;
  /** Remote machine this session runs on; null runs on this computer. */
  machine_id?: string | null;
  /** Copilot model for wakes and the terminal; null uses Copilot's default. */
  model?: string | null;
  reasoning_effort?: string | null;
  /** 1 when status-change notifications for this session are muted. */
  notifications_muted?: number;
  /** Card size picked from the node menu; null is the default (medium). */
  card_size?: 'small' | 'large' | null;
  /** Card background color picked from the node menu; null is the default. */
  card_color?: 'blue' | 'green' | 'amber' | 'rose' | null;
  branch: string | null;
  branch_source: 'copilot' | 'linked_repo' | null;
  branch_repository: string | null;
  branch_repo_path: string | null;
  position_x: number;
  position_y: number;
  created_at: string;
  updated_at: string;
  agents: SessionAgent[];
}

export interface DocumentSource {
  path: string;
  mode: 'working' | 'remote';
  repo: string | null;
  branch: string | null;
  commit: string | null;
  synced_at: string | null;
  error: string | null;
}

export interface MarkdownDocument {
  session_id: string;
  name: string;
  content: string;
  version: number;
  local_file: { path: string; error: string | null } | null;
  /** Set while the document follows a file in a repository. */
  source?: DocumentSource | null;
  created_at: string;
  updated_at: string;
}

export interface SessionPluginRef {
  key: string;
  source_id: string;
  name: string;
}

export interface PluginInfo {
  key: string;
  source_id: string;
  name: string;
  description: string | null;
  version: string | null;
  path: string;
  skills: string[];
}

export interface PluginSource {
  id: string;
  kind: 'local' | 'git';
  name: string;
  location: string;
  ref: string | null;
  checkout_path: string;
  last_synced_at: string | null;
  last_error: string | null;
  created_at: string;
  plugins: PluginInfo[];
}

export type PermissionMode =
  | 'ask'
  | 'assisted'
  | 'workspace_tools'
  | 'workspace_tools_network'
  | 'full_access';

export type TerminalRuntimeState =
  | 'inactive'
  | 'starting'
  | 'running'
  | 'waiting';

export interface Container {
  id: string;
  name: string;
  kind: 'context' | 'boundary' | 'skills' | 'agent_pool' | 'history' | 'custom';
  custom_definition?: string;
  color: string;
  tab_id: string | null;
  position_x: number;
  position_y: number;
  width: number;
  height: number;
  session_ids: string[];
  skill_ids: string[];
  memory_count: number;
  created_at: string;
  updated_at: string;
}

export interface Skill {
  id: string;
  name: string;
  description: string | null;
  content: string | null;
  created_at: string;
  updated_at: string;
}

export interface Repo {
  id: string;
  name: string;
  repo_path: string;
  source: 'local' | 'ado' | 'github';
  remote_url: string | null;
  base_context: string | null;
  created_at: string;
  last_used_at: string;
}

export interface TabFolder {
  id: string;
  name: string;
  position: number;
  is_collapsed: number;
  /** The folder this one sits in; null at the top level. */
  parent_id: string | null;
  created_at: string;
}

export interface Tab {
  id: string;
  name: string;
  position: number;
  is_general: number;
  context: string | null;
  note: string | null;
  folder_id: string | null;
  /** 1 when the space shows in the tab bar; closed spaces stay in the explorer. */
  is_open: number;
  copilot_project_id: string | null;
  copilot_project_path: string | null;
  agent_pool_mode: 'all' | 'selected';
  session_count: number;
  container_count: number;
  agent_ids: string[];
  skill_ids: string[];
  repo_ids: string[];
  /** Injectors every session on this space gets, before its own. */
  injectors?: InjectorRef[];
  created_at: string;
}

export interface InjectorRef {
  id: string;
  name: string;
  enabled: boolean;
}

export interface Injector {
  id: string;
  name: string;
  body: string;
  created_at: string;
  updated_at: string;
  session_count: number;
  space_count: number;
}

export type TabCloseAction = 'move' | 'terminate';

export interface TabCloseResult {
  ok: true;
  action: TabCloseAction | 'empty';
  tabId: string;
  generalTabId: string;
  movedSessionIds: string[];
  terminatedSessionIds: string[];
  movedContainerIds: string[];
  deletedContainerIds: string[];
  removedLinkIds: string[];
  movedFlowIds: string[];
  deletedFlowIds: string[];
  tabs: Tab[];
  warnings: string[];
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

export interface MemoryEntry {
  id: string;
  container_id: string;
  key: string;
  value: string;
  author_session_id: string | null;
  created_at: string;
  updated_at: string;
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

export interface Agent {
  id: string;
  name: string;
  description: string | null;
  color: string;
  persona: string | null;
  focus: string | null;
  style: string | null;
  is_merged: number;
  is_builtin: number;
  source_agent_ids: string | null;
  sources: { id: string; name: string; color: string }[];
}

export type CustomDefinitionKind = 'relationship' | 'container';

export interface CustomDefinition {
  name: string;
  definition: string;
}

export interface CustomDefinitionTemplate extends CustomDefinition {
  id: string;
  kind: CustomDefinitionKind;
  created_at: string;
}

export interface CustomDefinitionEditor {
  kind: CustomDefinitionKind;
  initial?: CustomDefinition;
  onApply: (definition: CustomDefinition) => void | Promise<void>;
}

export function isSessionContainer(container: Pick<Container, 'kind'>): boolean {
  return container.kind === 'context'
    || container.kind === 'boundary'
    || container.kind === 'skills'
    || container.kind === 'agent_pool'
    || container.kind === 'history'
    || container.kind === 'custom';
}

/**
 * Containers that own a shared read/write scratchpad.
 *
 * Only context and custom containers are about sharing arbitrary state between
 * members. A skills container supplies skills, a boundary container exists to
 * deny sharing, an agent pool scopes an agent roster, and a history container
 * shares conversation history rather than a scratchpad — none of them should
 * surface shared-memory UI.
 */
export function containerSupportsSharedMemory(
  container: Pick<Container, 'kind'>
): boolean {
  return container.kind === 'context' || container.kind === 'custom';
}

export interface ContextLink {
  id: string;
  source_session_id: string;
  target_session_id: string;
  link_type: 'full_history' | 'summary' | 'boundary' | 'worktree' | 'custom';
  custom_name?: string;
  custom_definition?: string;
  created_at: string;
}

export interface ContextBlockTurn {
  turn_index: number;
  user_message: string | null;
  assistant_response: string | null;
  timestamp: string;
}

export interface ContextBlock {
  id: string;
  sequence: number;
  title: string;
  goal: string;
  outcome: string;
  decisions: string[];
  start_turn_index: number;
  end_turn_index: number;
  turn_count: number;
  started_at: string;
  ended_at: string;
  turns: ContextBlockTurn[];
}

export interface LiveConversation {
  scope: 'selected_session';
  status: 'available' | 'empty' | 'unavailable';
  reason: string | null;
  messages: Array<{
    id: string;
    role: 'user' | 'assistant';
    content: string;
    timestamp: string | null;
    state: 'recorded' | 'streaming';
    truncated: boolean;
  }>;
  partial: boolean;
  truncated: boolean;
  warnings: Array<{ code: string; message: string }>;
  retained?: boolean;
}

export interface ContextBlocksResponse {
  linked: boolean;
  copilotSessionId?: string;
  totalTurns?: number;
  truncated?: boolean;
  truncationReason?: string | null;
  blocks: ContextBlock[];
  history?: { status: 'available' | 'pending' | 'unavailable'; reason: string | null };
  live?: LiveConversation;
  error?: string;
}

export interface InstructionSource {
  id: string;
  kind:
    | 'generated-copilot'
    | 'generated-agents'
    | 'repository-instructions'
    | 'repository-readme';
  label: string;
  origin: string;
  repository_id: string | null;
  exists: boolean;
  can_open: boolean;
  displayed_characters: number | null;
  total_characters: number | null;
  truncated: boolean;
  truncation_reason: string | null;
}

export interface LinkedContextItem {
  document?: { name: string; content: string; version: number };
  source_name: string;
  type: string;
  via: string;
  custom_name?: string;
  custom_definition?: string;
  turn_count?: number;
  total_turn_count?: number;
  truncated?: boolean;
  truncation_reason?: string | null;
  summary?: string;
  error?: string;
  note?: string;
}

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
  status: 'running' | 'completed' | 'failed';
  startedAt: string | null;
  finishedAt: string | null;
  resultPreview: string | null;
  id?: string;
  sourceSessionId?: string;
  childSessionId?: string;
  agentId?: string;
  lineage?: SubagentLineage;
}

export interface SubagentSummary {
  live: boolean;
  running: number;
  completed: number;
  failed: number;
  subagents: Subagent[];
  rootSessionId?: string;
  lineageWarnings?: string[];
  allowed: string[];
  violations: string[];
}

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
  stream: 'system' | 'stdout' | 'stderr';
  message: string;
  created_at: string;
}

export interface AgentFlowNodeRunDetail {
  node_id: string;
  node_name: string;
  role: FlowNodeRole;
  session_id: string;
  session_name: string;
  session_status: SessionStatus;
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

export interface ReviewComment {
  id: string;
  line: number;
  text: string;
  resolved?: boolean;
  replies?: Array<{ id: string; role: 'user' | 'assistant'; text: string; created_at: string; model?: string | null }>;
}

export interface ReviewRound {
  id: string;
  review_id: string;
  position: number;
  content: string;
  comments: ReviewComment[];
  note: string;
  state: 'draft' | 'running' | 'submitted' | 'failed';
  active_action?: 'revision' | 'comments' | null;
  error: string | null;
  version: number;
  created_at: string;
  local_file?: { path: string; error: string | null; version: number } | null;
}

export interface AnswerReview {
  id: string;
  session_id: string;
  copilot_session_id: string | null;
  source_kind?: 'answer' | 'document';
  document_version?: number | null;
  question: string;
  created_at: string;
  rounds: ReviewRound[];
  /** Explains when the captured answer is not the very last turn. */
  notice?: string;
}

export interface ReviewRun {
  id: string;
  review_id: string;
  round_id: string;
  action: 'revision' | 'comments';
  model: string | null;
  copilot_session_id: string | null;
  state: 'running' | 'succeeded' | 'failed';
  log: string;
  reasoning: string;
  output: string;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface ReviewSummary {
  id: string;
  created_at: string;
  title: string;
}

export type MessageChannelDirection = 'one_way' | 'two_way';
export type SessionMessageStatus = 'queued' | 'held' | 'delivered' | 'read' | 'answered' | 'failed';

export interface MessageChannel {
  id: string;
  tab_id: string | null;
  source_session_id: string;
  target_session_id: string;
  direction: MessageChannelDirection;
  paused: number;
  created_by_session_id: string | null;
  created_at: string;
}

export interface SessionMessage {
  id: string;
  tab_id: string | null;
  channel_id: string | null;
  /** null means the user. */
  from_session_id: string | null;
  from_name: string;
  /** null means the user. */
  to_session_id: string | null;
  to_name: string;
  body: string;
  body_length: number;
  reply_to_id: string | null;
  /** Set when this is a member's copy of a group chat (message hub) post. */
  hub_id?: string | null;
  hub_name?: string | null;
  /** Set when a queue or trigger node sent it (from_name names the node). */
  source_kind?: 'queue' | 'trigger' | null;
  source_id?: string | null;
  hop: number;
  status: SessionMessageStatus;
  delivery_id: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface MessageDelivery {
  id: string;
  session_id: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  hop: number;
  output: string | null;
  error: string | null;
  started_at: string;
  completed_at: string | null;
  /** 'chat' is a prompt typed in the session panel; older servers omit it. */
  kind?: 'messages' | 'chat';
}

export interface SessionChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string | null;
  state: 'recorded' | 'streaming';
  truncated: boolean;
}

export interface SessionChat {
  copilotSessionId: string | null;
  status: 'available' | 'empty' | 'unavailable';
  reason: string | null;
  messages: SessionChatMessage[];
  /** Older messages exist that are not shown. */
  earlier: boolean;
  /** 'terminal': typed into its open terminal; 'background': AI Space runs the turn; 'blocked': see blocker. */
  route: 'background' | 'terminal' | 'blocked';
  blocker: string | null;
  /** A turn is running (in the background or in its terminal). */
  busy: boolean;
  turn: {
    id: string;
    status: MessageDelivery['status'];
    error: string | null;
    prompt: string | null;
    started_at: string;
    completed_at: string | null;
  } | null;
}

export interface MessagingState {
  paused: boolean;
  channels: MessageChannel[];
  messages: SessionMessage[];
  deliveries: MessageDelivery[];
  /** Why a receiver with waiting messages is not being woken. */
  waiting: Record<string, string>;
  maxHops: number;
  /** Sessions whose terminal runs a message listener, so they hear new messages right away. */
  listening?: string[];
  /** Group chats (message hubs) with their members, board and recent posts. */
  hubs?: MessageHub[];
  /** Queue nodes with their links and items. */
  queues?: WorkQueue[];
  /** Trigger nodes with their targets and recent events. */
  triggers?: Trigger[];
  /** Database nodes (SQLite, or remote) with their links and recent queries. */
  databases?: DatabaseNode[];
  /** Remote database connections defined in Machines. Never includes passwords. */
  remoteDatabases?: RemoteDatabase[];
  /** Deterministic function nodes with their links and recent calls. */
  functions?: FunctionNode[];
  /** Map folders that hold Markdown documents. */
  docFolders?: DocFolder[];
  /** External sources (web pages, repositories, APIs) with the sessions they are connected to. */
  sources?: SourceNode[];
  /** Shared TODO nodes with their items. Separate from the user's own to-do list. */
  todoLists?: TodoListNode[];
}

export type TodoListItemStatus = 'open' | 'in_progress' | 'done';

export interface TodoListItem {
  id: string;
  list_id: string;
  title: string;
  notes: string;
  status: TodoListItemStatus;
  owner_session_id: string | null;
  owner_name: string | null;
  added_by: string;
  created_at: string;
  updated_at: string;
  done_at: string | null;
}

/** A shared checklist on the map. The sessions it is connected to read it and work through it. */
export interface TodoListNode {
  id: string;
  tab_id: string | null;
  name: string;
  description: string;
  position_x: number;
  position_y: number;
  card_size: CardSize | null;
  card_color: CardColor | null;
  created_by_session_id: string | null;
  created_at: string;
  updated_at: string;
  links: { list_id: string; session_id: string; session_name: string; created_at: string }[];
  items: TodoListItem[];
}

export type SourceKind = 'web' | 'repo' | 'api' | 'other';
export type SourceProvider = 'github' | 'azure_devops' | null;

export interface SourceLink {
  source_id: string;
  session_id: string;
  session_name: string;
  created_at: string;
}

/** An external source on the map. Sessions it has a line to are told about it. Holds a link and notes, never secrets. */
export interface SourceNode {
  id: string;
  tab_id: string | null;
  name: string;
  kind: SourceKind;
  /** http(s) link; '' only for kind "other". */
  url: string;
  /** Code host, for repositories. */
  provider: SourceProvider;
  notes: string;
  position_x: number;
  position_y: number;
  card_size: CardSize | null;
  card_color: CardColor | null;
  created_by_session_id: string | null;
  created_at: string;
  updated_at: string;
  links: SourceLink[];
}

/** A map-only folder of Markdown documents. Links and sharing stay on the documents. */
export interface DocFolder {
  id: string;
  tab_id: string | null;
  name: string;
  /** The session whose new documents land here, if any. */
  owner_session_id: string | null;
  owner_name: string | null;
  /** True when new documents from the owner session are filed here. */
  auto_file: boolean;
  position_x: number;
  position_y: number;
  /** Documents in the folder, oldest first. */
  document_ids: string[];
  created_at: string;
  updated_at: string;
}

export type CardSize = 'small' | 'medium' | 'large';
export type CardColor = 'blue' | 'green' | 'amber' | 'rose';

export type QueueItemStatus = 'waiting' | 'taken' | 'done' | 'failed';

export interface QueueItem {
  id: string;
  queue_id: string;
  title: string;
  body: string;
  status: QueueItemStatus;
  owner_session_id: string | null;
  owner_name: string | null;
  attempts: number;
  result: string | null;
  error: string | null;
  added_by: string;
  lease_until: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

export interface QueueLink {
  queue_id: string;
  session_id: string;
  session_name: string;
  /** producer: session → queue (adds items). worker: queue → session (takes items). */
  role: 'producer' | 'worker';
  last_wake_at: string | null;
  last_take_at: string | null;
  created_at: string;
}

export interface WorkQueue {
  id: string;
  tab_id: string | null;
  name: string;
  description: string;
  position_x: number;
  position_y: number;
  paused: number;
  auto_wake: number;
  lease_minutes: number;
  max_attempts: number;
  card_size: CardSize | null;
  card_color: CardColor | null;
  created_by_session_id: string | null;
  created_at: string;
  updated_at: string;
  counts: Record<QueueItemStatus, number>;
  links: QueueLink[];
  items: QueueItem[];
}

export interface DatabaseLink {
  database_id: string;
  session_id: string;
  session_name: string;
  /** write: session → database (reads and writes). read: database → session (only reads). */
  access: 'read' | 'write';
  created_at: string;
}

export interface DatabaseQueryLog {
  id: string;
  by_name: string;
  by_session_id: string | null;
  sql: string;
  ok: number;
  summary: string;
  ms: number;
  created_at: string;
}

export type RemoteEngine = 'postgres' | 'mysql' | 'sqlserver';
export type RemoteAuth = 'password' | 'env' | 'entra' | 'none';
export type RemoteTls = 'off' | 'require' | 'verify';

/** A connection to an existing database server, defined once in Machines. */
export interface RemoteDatabase {
  id: string;
  name: string;
  engine: RemoteEngine;
  engine_label: string;
  host: string;
  port: number | null;
  database_name: string;
  username: string;
  auth: RemoteAuth;
  env_var: string | null;
  tls: RemoteTls;
  read_only: boolean;
  has_password: boolean;
  last_check_at: string | null;
  last_check_ok: boolean | null;
  last_check_message: string | null;
  secret_store: string;
  node_count: number;
  created_at: string;
  updated_at: string;
}

export interface DatabaseNode {
  id: string;
  tab_id: string | null;
  /** local: a SQLite file on this computer. remote: uses a connection from Machines. */
  kind?: 'local' | 'remote';
  remote_id?: string | null;
  remote?: {
    id: string; name: string; engine: RemoteEngine; engine_label: string; host: string; port: number | null; database_name: string;
    read_only: boolean; last_check_ok: boolean | null; last_check_message: string | null;
  } | null;
  name: string;
  description: string;
  position_x: number;
  position_y: number;
  card_size: CardSize | null;
  card_color: CardColor | null;
  table_count: number;
  row_count: number;
  size_bytes: number;
  tables: { name: string; type: 'table' | 'view'; rows: number | null }[];
  last_query_at: string | null;
  last_query_by: string | null;
  created_by_session_id: string | null;
  created_at: string;
  updated_at: string;
  links: DatabaseLink[];
  queries: DatabaseQueryLog[];
}

export interface DatabaseColumn { name: string; type: string; notnull: boolean; pk: number; default: string | null }
export interface DatabaseIndex { name: string; unique: boolean; columns: string[]; sql: string | null }
export interface DatabaseTable { name: string; type: 'table' | 'view'; rows: number | null; sql: string | null; columns: DatabaseColumn[]; indexes: DatabaseIndex[] }
export interface DatabaseSchema { tables: DatabaseTable[]; size_bytes: number }

export type DatabaseQueryResult =
  | { kind: 'rows'; columns: string[]; rows: Record<string, unknown>[]; truncated: boolean; ms: number }
  | { kind: 'run'; changes: number; last_insert_rowid: number | null; ms: number }
  | { kind: 'script'; changes: number; ms: number };

export interface FunctionLink {
  function_id: string;
  session_id: string;
  session_name: string;
  created_at: string;
}

export interface FunctionCallLog {
  id: string;
  by_name: string;
  by_session_id: string | null;
  /** JSON text of the input, cut to a few KB. */
  input: string;
  /** JSON text of the output, cut to a few KB; null when the call failed. */
  output: string | null;
  error: string | null;
  ok: number;
  ms: number;
  version: number;
  created_at: string;
}

export interface FunctionNode {
  id: string;
  tab_id: string | null;
  name: string;
  /** Tool name agents see over MCP, e.g. fn_add_numbers. */
  tool_name: string;
  description: string;
  /** JavaScript that defines function main(input) { return output }. */
  code: string;
  /** Optional JSON Schema text for the input; '' when none. */
  input_schema: string;
  /** Goes up by one each time the code or schema changes. */
  version: number;
  position_x: number;
  position_y: number;
  card_size: CardSize | null;
  card_color: CardColor | null;
  call_count: number;
  last_call_at: string | null;
  last_call_by: string | null;
  created_by_session_id: string | null;
  created_at: string;
  updated_at: string;
  links: FunctionLink[];
  calls: FunctionCallLog[];
}

export type FunctionRunResult =
  | { ok: true; output: unknown; ms: number; version: number }
  | { ok: false; error: string; ms: number; version: number };

export type TriggerKind = 'webhook' | 'file' | 'github_pr' | 'command';

export interface TriggerConfig {
  path?: string;
  extensions?: string[];
  repo?: string;
  command?: string;
  cwd?: string;
  intervalSeconds?: number;
}

export interface TriggerEvent {
  id: string;
  trigger_id: string;
  summary: string;
  detail: string;
  status: 'sent' | 'skipped';
  note: string | null;
  created_at: string;
}

export interface Trigger {
  id: string;
  tab_id: string | null;
  name: string;
  kind: TriggerKind;
  config: TriggerConfig;
  instructions: string;
  enabled: number;
  secret: string;
  max_per_hour: number;
  last_checked_at: string | null;
  last_fired_at: string | null;
  last_error: string | null;
  fire_count: number;
  position_x: number;
  position_y: number;
  card_size: CardSize | null;
  card_color: CardColor | null;
  created_at: string;
  updated_at: string;
  /** Polled kinds: true once the first quiet look is taken. */
  baseline: boolean;
  targets: { trigger_id: string; target_id: string; target_kind: 'session' | 'queue'; target_name: string; created_at: string }[];
  events: TriggerEvent[];
}

export type HubPostKind = 'message' | 'system' | 'pass' | 'decision' | 'done';

export interface HubPost {
  id: string;
  hub_id: string;
  /** null means the user or AI Space (see author_name). */
  author_session_id: string | null;
  author_name: string;
  kind: HubPostKind;
  body: string;
  to: string[] | null;
  round: number;
  created_at: string;
}

export interface HubTask {
  id: string;
  hub_id: string;
  title: string;
  detail: string;
  status: 'open' | 'claimed' | 'done';
  owner_session_id: string | null;
  owner_name: string | null;
  depends_on: string[];
  areas: string[];
  result: string | null;
  created_by_session_id: string | null;
  lease_until: string | null;
  plan: string | null;
  plan_status: 'submitted' | 'approved' | 'rejected' | null;
  plan_feedback: string | null;
  created_at: string;
  updated_at: string;
}

export interface HubMember {
  session_id: string;
  name: string;
  muted: boolean;
  done_vote: boolean;
  busy: boolean;
  joined_at: string;
  role: string;
  /** What the user told this member to do; only it reads them, on every wake. */
  instructions: string;
  state: 'active' | 'shutdown_requested' | 'stopped';
}

export interface MessageHub {
  id: string;
  tab_id: string | null;
  name: string;
  goal: string;
  position_x: number;
  position_y: number;
  status: 'open' | 'paused' | 'closed';
  pause_reason: string | null;
  activity: 'talking' | 'quiet' | 'paused' | 'closed';
  lead_session_id: string | null;
  max_rounds: number;
  max_messages: number;
  max_minutes: number;
  budget_started_at: string;
  round: number;
  agent_posts: number;
  waiting: number;
  held: number;
  summary_document_id: string | null;
  is_team: boolean;
  /** Flag color of an agent team, shown on its members' cards; null for group chats. */
  color: string | null;
  require_plan: boolean;
  check_command: string | null;
  project_dir: string | null;
  created_by_session_id: string | null;
  created_at: string;
  updated_at: string;
  members: HubMember[];
  tasks: HubTask[];
  decisions: { id: string; text: string; by_session_id: string | null; by_name: string; created_at: string }[];
  /** The newest page of the chat; older posts load with fetchHubPosts. */
  posts: HubPost[];
  has_older_posts?: boolean;
  post_count: number;
  last_post_at: string | null;
  card_size?: 'small' | 'large' | null;
  card_color?: 'blue' | 'green' | 'amber' | 'rose' | null;
}

export interface MachineInfo {
  hostname?: string;
  platform?: string;
  arch?: string;
  release?: string;
  node?: string;
  copilot?: string | null;
  workDir?: string;
  runnerVersion?: number;
}

export interface Machine {
  id: string;
  name: string;
  online: boolean;
  last_seen_at: string | null;
  created_at: string;
  info: MachineInfo;
  running: number;
  queued: number;
  sessions: number;
  /** Sessions with a Copilot terminal open on this machine right now. */
  terminals?: string[];
  /** Set when the machine is a GitHub codespace that AI Space connects by itself. */
  codespace?: CodespaceView | null;
}

/** off: not connected (it connects when work arrives). connecting: starting the codespace and its runner. */
export type CodespaceLink = 'off' | 'connecting' | 'online' | 'error';

export interface CodespaceView {
  name: string;
  displayName: string | null;
  repository: string | null;
  repoPath: string;
  /** GitHub's state (Available, Shutdown, ...), when known. */
  state: string | null;
  branch: string | null;
  webUrl: string;
  link: CodespaceLink;
  error: string | null;
}

export interface CodespaceSummary {
  name: string;
  displayName: string | null;
  repository: string | null;
  state: string | null;
  branch: string | null;
  machineType: string | null;
  lastUsedAt: string | null;
  webUrl: string;
  machineId: string | null;
}

export interface RemoteAccessStatus {
  installed: boolean;
  version: string | null;
  signedIn: boolean;
  user: string | null;
  signIn: { message: string; url: string | null; code: string | null } | null;
  enabled: boolean;
  tunnelId: string | null;
  url: string | null;
  hosting: 'off' | 'starting' | 'on' | 'error';
  error: string | null;
  gatewayPort: number | null;
}

export interface MachinePairing {
  code: string;
  url: string;
  local: boolean;
  commands: { unix: string; windows: string };
}

export interface RealtimeState {
  sessions: Session[];
  agents: Agent[];
  contextLinks: ContextLink[];
  customDefinitions: CustomDefinitionTemplate[];
  containers: Container[];
  tabs: Tab[];
  skills: Skill[];
  repos: Repo[];
  projectTemplates: ProjectTemplate[];
  flows: AgentFlow[];
  subagents: Record<string, SubagentSummary>;
  messaging?: MessagingState;
  machines?: Machine[];
}

interface RealtimeMetadata {
  streamId?: string;
  revision?: number;
}

type WsEvent =
  | {
      type: 'sessions:status-snapshot';
      sessions: { id: string; status: SessionStatus }[];
    }
  | { type: 'session:created'; session: Session }
  | { type: 'session:updated'; session: Session }
  | { type: 'session:deleted'; id: string }
  | { type: 'link:created'; link: ContextLink }
  | { type: 'link:updated'; link: ContextLink }
  | { type: 'link:deleted'; id: string; sessionIds?: string[] }
  | { type: 'context-links:changed' }
  | { type: 'timeline:changed'; sessionIds: string[] }
  | { type: 'subagents:updated'; sessionId: string; summary: SubagentSummary }
  | { type: 'flow:updated'; flow: AgentFlow }
  | { type: 'flow:run-updated'; flowId: string; runId: string }
  | { type: 'flow:deleted'; id: string }
  | { type: 'container:created'; container: Container }
  | { type: 'container:updated'; container: Container }
  | { type: 'container:deleted'; id: string }
  | { type: 'containers:changed' }
  | { type: 'memory:updated'; containerId: string; count?: number }
  | { type: 'agents:changed' }
  | { type: 'skills:changed' }
  | { type: 'plugins:changed' }
  | { type: 'injectors:changed' }
  | { type: 'repos:changed' }
  | { type: 'custom-definitions:changed' }
  | { type: 'project-templates:changed' }
  | { type: 'copilot:sync' }
  | { type: 'tabs:changed' }
  | { type: 'session-context:changed'; sessionIds: string[] }
  | { type: 'messaging:updated'; messaging: MessagingState }
  | { type: 'machines:updated'; machines: Machine[] }
  | { type: 'scheduled-agents:changed'; agentId: string }
  | { type: 'scheduled-agents:notification'; notice: ScheduledAgentNotice }
  | { type: 'todos:changed' }
  | { type: 'space-log:changed'; tabId: string }
  | { type: 'releases:changed' }
  | { type: 'todos:notification'; notice: import('../lib/projects/todos').TodoNotice }
  | { type: 'graph-event:created'; event: GraphEvent }
  | { type: 'session-skills:changed'; sessionIds: string[] };

export interface ScheduledAgentNotice {
  runId: string;
  agentId: string;
  agentName: string;
  message: string;
  status: 'succeeded' | 'failed' | 'cancelled' | 'running';
}

export type WsMessage =
  | ({
      type: 'state:snapshot';
      streamId: string;
      revision: number;
      state: RealtimeState;
    })
  | (WsEvent & RealtimeMetadata);

/** A graph change made by an agent (worker created, fork, link, document…). */
export interface GraphEvent {
  id: string;
  tab_id: string | null;
  actor_session_id: string;
  actor_name: string;
  action: string;
  target_id: string | null;
  target_name: string | null;
  summary: string;
  created_at: string;
}

/** Tokens one model used in a session. */
export interface SessionUsageModel {
  model: string;
  calls: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  total: number;
}

/** What a session's Copilot run has used so far (sub-agents included). */
export interface SessionUsage {
  available: boolean;
  reason: string | null;
  calls: number;
  tokens: { input: number; cacheRead: number; cacheWrite: number; output: number; total: number };
  premiumRequests: number | null;
  aiCredits: number | null;
  models: SessionUsageModel[];
  updatedAt: string | null;
}

/** A skill one session gets, and whether the user left it on. */
export interface SessionSkill {
  name: string;
  description: string | null;
  source: 'built-in' | 'project' | 'container' | 'plugin';
  enabled: boolean;
  switchable: boolean;
  plugin?: string;
}
