import { matchesMedia, TOUCH_QUERY } from '../../lib/state/responsive';
import React, { useCallback, useEffect, useState } from 'react';
import { AlarmClock, Box, Cloud, Crosshair, Database as DatabaseIcon, FilePlus2, FolderInput, FolderPlus, GitBranch, Hand, Link2, ListOrdered, ListTodo, Mail, MessagesSquare, Server, Square, SquareFunction, Users, Workflow, X, Zap } from 'lucide-react';
import {
  ReactFlow,
  Background,
  Controls,
  ControlButton,
  Panel,
  MiniMap,
  useNodesState,
  useEdgesState,
  addEdge,
  type Node,
  type Edge,
  type Connection,
  type OnNodesChange,
  type OnEdgesChange,
  BackgroundVariant,
  MarkerType,
  Position,
  SelectionMode,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import SessionNode from '../nodes/SessionNode';
import DocumentNode from '../nodes/DocumentNode';
import DocFolderNode, { DOC_FOLDER_COLOR } from '../nodes/DocFolderNode';
import { documentFolderIndex, folderAt, foldLinks, type FolderEdge } from '../../lib/graph/docFolders';
import ContextEdge from '../edges/ContextEdge';
import FlowEdge from '../edges/FlowEdge';
import MessageEdge, { MESSAGE_EDGE_COLOR } from '../edges/MessageEdge';
import ContainerNode from '../nodes/ContainerNode';
import HubNode, { HUB_COLOR } from '../nodes/HubNode';
import QueueNode, { QUEUE_COLOR } from '../nodes/QueueNode';
import DatabaseNode, { DATABASE_COLOR, REMOTE_DATABASE_COLOR } from '../nodes/DatabaseNode';
import { ADD_REMOTE_DATABASE_EVENT } from '../spaces/RemoteDatabasesSection';
import FunctionNode, { DEFAULT_FUNCTION_CODE, FUNCTION_COLOR } from '../nodes/FunctionNode';
import SourceNode, { SOURCE_COLOR, SOURCE_KINDS, SourceIcon } from '../nodes/SourceNode';
import TodoListNode, { TODO_LIST_COLOR } from '../nodes/TodoListNode';
import ScheduledAgentNode, { SCHEDULED_AGENT_COLOR, agentNextText } from '../nodes/ScheduledAgentNode';
import type { ScheduledAgent } from '../../lib/projects/scheduledAgents';
import TriggerNode, { TRIGGER_COLOR, TRIGGER_KIND_LABEL, TriggerKindIcon } from '../nodes/TriggerNode';
import TeamDialog from '../dialogs/TeamDialog';
import CaptainCard from '../nodes/CaptainCard';
import SpaceLogButton from '../spaces/SpaceLogButton';
import ContainerMenu from './ContainerMenu';
import SubagentNode from '../nodes/SubagentNode';
import { SubagentGraphDetails } from './SubagentGraph';
import { buildCanvasSubagents, CANVAS_SUBAGENT_LAYOUT, traceCanvasSubagentPath } from '../../lib/graph/canvasSubagents';
import { useStore } from '../../lib/state/store';
import {
  updateSession, createContextLink, updateContainer, setSessionContainer, deleteContextLink, deleteContainer,
  createMessageChannel, deleteMessageChannel, addHubMember, removeHubMember, createHub, deleteHub, updateHub, fetchTabs,
  createQueue, updateQueue, deleteQueue, addQueueLink, removeQueueLink,
  createDatabase, updateDatabase, deleteDatabase, setDatabaseLink, removeDatabaseLink,
  createFunction, updateFunction, deleteFunction, setFunctionLink, removeFunctionLink,
  createSource, updateSource, deleteSource, setSourceLink, removeSourceLink,
  createTodoList, updateTodoList, deleteTodoList, setTodoListLink, removeTodoListLink,
  createTrigger, updateTrigger, deleteTrigger, addTriggerTarget, removeTriggerTarget,
  fetchScheduledAgents, moveScheduledAgentNode, setScheduledAgentSpace,
  createDocFolder, updateDocFolder, fileDocuments, gatherSessionDocuments,
} from '../../lib/api/api';
import type { AgentFlow, Session, ContextLink, Container, MessageChannel, MessagingState, MessageHub, SessionMessage, WorkQueue, DatabaseNode as DatabaseNodeData, FunctionNode as FunctionNodeData, SourceNode as SourceNodeData, SourceKind, TodoListNode as TodoListData, Trigger, TriggerKind, DocFolder } from '../../types';
import { channelPending, channelsForTab } from '../../lib/sessions/messagingView';
import { isSessionContainer, type CustomDefinition } from '../../types';
import { routeRelationships, type RouteOffset } from '../../lib/graph/edgeLanes';
import { deleteSessionWithRecovery } from '../../lib/sessions/sessionDeletion';
import { buildMapScene, hiddenAt, type MapMode, type MapNode3D } from '../../lib/graph/map3d';
import StarSky from './StarSky';
import MapSparks2D from './MapSparks2D';
import Patrol2D from './Patrol2D';
import { PatrolButton, PatrolPanel, usePatrol, usePatrolSummary } from './Patrol';
import { Timeline, useMapTimeline } from './MapTimeline';
import { persistMapMode, readPersistedMapMode } from '../../lib/state/uiPersistence';
import { PREF_KEYS, PREFS_CHANGED_EVENT } from '../../lib/state/settings';
import NodeContextMenu, { type NodeMenuTarget } from './NodeContextMenu';
import { focusNodeIds, latestTime, type CardColor, type CardSize } from '../../lib/graph/nodeLook';

// three.js is large; load it only when the 3D map is turned on.
const Map3D = React.lazy(() => import('./Map3D'));

const nodeTypes = { session: SessionNode, document: DocumentNode, container: ContainerNode, subagent: SubagentNode, hub: HubNode, queue: QueueNode, trigger: TriggerNode, database: DatabaseNode, function: FunctionNode, source: SourceNode, todoList: TodoListNode, agent: ScheduledAgentNode, docFolder: DocFolderNode };
const edgeTypes = { context: ContextEdge, flow: FlowEdge, message: MessageEdge };

type ConnectMode = ContextLink['link_type'] | 'messaging';

function sessionsToNodes(sessions: Session[], zIndex: number): Node[] {
  return sessions.map((s) => ({
    id: s.id,
    type: s.kind === 'document' ? 'document' : 'session',
    position: { x: s.position_x, y: s.position_y },
    data: { session: s },
    zIndex,
  }));
}

function hubsToNodes(hubs: MessageHub[], zIndex: number): Node[] {
  return hubs.map((hub) => ({
    id: hub.id,
    type: 'hub',
    position: { x: hub.position_x, y: hub.position_y },
    data: { hub },
    zIndex,
  }));
}

/** A line from each member session to its group chat. Deleting it removes the member. */
function hubsToEdges(hubs: MessageHub[], zIndex: number): Edge[] {
  return hubs.flatMap((hub) => hub.members.map((member) => ({
    id: `hub:${hub.id}:${member.session_id}`,
    source: member.session_id,
    target: hub.id,
    type: 'default',
    zIndex,
    ariaLabel: `${member.name} is in group chat ${hub.name}`,
    style: {
      stroke: hub.is_team && hub.color ? hub.color : HUB_COLOR,
      strokeWidth: 1.5,
      opacity: member.muted || hub.status === 'closed' ? 0.35 : 0.8,
      strokeDasharray: member.muted ? '2 6' : '6 4',
    },
    data: { hubMember: { hubId: hub.id, sessionId: member.session_id } },
  })));
}

function queuesToNodes(queues: WorkQueue[], zIndex: number): Node[] {
  return queues.map((queue) => ({
    id: queue.id, type: 'queue', position: { x: queue.position_x, y: queue.position_y }, data: { queue }, zIndex,
  }));
}

function databasesToNodes(databases: DatabaseNodeData[], zIndex: number): Node[] {
  return databases.map((database) => ({
    id: database.id, type: 'database', position: { x: database.position_x, y: database.position_y }, data: { database }, zIndex,
  }));
}

/** The scheduled agent behind an agent card on the map. */
function cardAgentId(node: Node): string {
  return (node.data as { agent?: ScheduledAgent }).agent?.id ?? node.id;
}

/** A scheduled agent placed on this space's map. */
interface SpaceAgentCard { id: string; agent: ScheduledAgent; position_x: number; position_y: number }

/** Space agents with their saved spot, or a column left of the map until they are moved. */
function spaceAgentCards(agents: ScheduledAgent[]): SpaceAgentCard[] {
  let unplaced = 0;
  return agents.map((agent) => {
    const position = agent.position ?? { x: -360, y: (unplaced++) * 140 };
    // A space agent's card stands for its identity session, so lines drawn to it become that session's links.
    return { id: agent.identitySessionId ?? agent.id, agent, position_x: position.x, position_y: position.y };
  });
}

function agentsToNodes(cards: SpaceAgentCard[], zIndex: number): Node[] {
  return cards.map((card) => ({
    id: card.id, type: 'agent', position: { x: card.position_x, y: card.position_y }, data: { agent: card.agent }, zIndex,
  }));
}

function functionsToNodes(functions: FunctionNodeData[], zIndex: number): Node[] {
  return functions.map((fn) => ({
    id: fn.id, type: 'function', position: { x: fn.position_x, y: fn.position_y }, data: { fn }, zIndex,
  }));
}

function sourcesToNodes(sources: SourceNodeData[], zIndex: number): Node[] {
  return sources.map((source) => ({
    id: source.id, type: 'source', position: { x: source.position_x, y: source.position_y }, data: { source }, zIndex,
  }));
}

function todoListsToNodes(todoLists: TodoListData[], zIndex: number): Node[] {
  return todoLists.map((todoList) => ({
    id: todoList.id, type: 'todoList', position: { x: todoList.position_x, y: todoList.position_y }, data: { todoList }, zIndex,
  }));
}

function triggersToNodes(triggers: Trigger[], zIndex: number): Node[] {
  return triggers.map((trigger) => ({
    id: trigger.id, type: 'trigger', position: { x: trigger.position_x, y: trigger.position_y }, data: { trigger }, zIndex,
  }));
}

const arrowTo = (color: string) => ({ type: MarkerType.ArrowClosed, color, width: 16, height: 16 });

/** Producers point at the queue; the queue points at its workers. Deleting a line unlinks it. */
function queuesToEdges(queues: WorkQueue[], zIndex: number): Edge[] {
  return queues.flatMap((queue) => queue.links.map((link) => ({
    id: `queue:${queue.id}:${link.role}:${link.session_id}`,
    source: link.role === 'producer' ? link.session_id : queue.id,
    target: link.role === 'producer' ? queue.id : link.session_id,
    type: 'default',
    zIndex,
    ariaLabel: link.role === 'producer' ? `${link.session_name} adds work to queue ${queue.name}` : `${link.session_name} works on queue ${queue.name}`,
    markerEnd: arrowTo(QUEUE_COLOR),
    style: { stroke: QUEUE_COLOR, strokeWidth: 1.5, opacity: queue.paused ? 0.35 : 0.8, strokeDasharray: link.role === 'producer' ? '6 4' : undefined },
    data: { queueLink: { queueId: queue.id, sessionId: link.session_id, role: link.role } },
  })));
}

/** Writers point at the database; the database points at its readers. Deleting a line unlinks it. */
function databasesToEdges(databases: DatabaseNodeData[], zIndex: number): Edge[] {
  return databases.flatMap((database) => database.links.map((link) => ({
    id: `database:${database.id}:${link.access}:${link.session_id}`,
    source: link.access === 'write' ? link.session_id : database.id,
    target: link.access === 'write' ? database.id : link.session_id,
    type: 'default',
    zIndex,
    ariaLabel: link.access === 'write' ? `${link.session_name} reads and writes database ${database.name}` : `${link.session_name} reads database ${database.name}`,
    markerEnd: arrowTo(DATABASE_COLOR),
    style: { stroke: DATABASE_COLOR, strokeWidth: 1.5, opacity: 0.8, strokeDasharray: link.access === 'read' ? '6 4' : undefined },
    data: { databaseLink: { databaseId: database.id, sessionId: link.session_id } },
  })));
}

/** Each session that can call the function points at it. Deleting a line unlinks it. */
function functionsToEdges(functions: FunctionNodeData[], zIndex: number): Edge[] {
  return functions.flatMap((fn) => fn.links.map((link) => ({
    id: `function:${fn.id}:${link.session_id}`,
    source: link.session_id,
    target: fn.id,
    type: 'default',
    zIndex,
    ariaLabel: `${link.session_name} can call function ${fn.name}`,
    markerEnd: arrowTo(FUNCTION_COLOR),
    style: { stroke: FUNCTION_COLOR, strokeWidth: 1.5, opacity: 0.8 },
    data: { functionLink: { functionId: fn.id, sessionId: link.session_id } },
  })));
}

/** A source points at each session it informs. Deleting a line disconnects it. */
function sourcesToEdges(sources: SourceNodeData[], zIndex: number): Edge[] {
  return sources.flatMap((source) => source.links.map((link) => ({
    id: `source:${source.id}:${link.session_id}`,
    source: source.id,
    target: link.session_id,
    type: 'default',
    zIndex,
    ariaLabel: `${link.session_name} uses source ${source.name}`,
    markerEnd: arrowTo(SOURCE_COLOR),
    style: { stroke: SOURCE_COLOR, strokeWidth: 1.5, opacity: 0.8, strokeDasharray: '2 4' },
    data: { sourceLink: { sourceId: source.id, sessionId: link.session_id } },
  })));
}

/** A TODO list points at each session that shares it. Deleting a line disconnects it. */
function todoListsToEdges(todoLists: TodoListData[], zIndex: number): Edge[] {
  return todoLists.flatMap((list) => list.links.map((link) => ({
    id: `todoList:${list.id}:${link.session_id}`,
    source: list.id,
    target: link.session_id,
    type: 'default',
    zIndex,
    ariaLabel: `${link.session_name} shares TODO list ${list.name}`,
    markerEnd: arrowTo(TODO_LIST_COLOR),
    style: { stroke: TODO_LIST_COLOR, strokeWidth: 1.5, opacity: 0.8, strokeDasharray: '2 4' },
    data: { todoListLink: { listId: list.id, sessionId: link.session_id } },
  })));
}

/** A line from a trigger to each session or queue it fires into. */
function triggersToEdges(triggers: Trigger[], zIndex: number): Edge[] {
  return triggers.flatMap((trigger) => trigger.targets.map((target) => ({
    id: `trigger:${trigger.id}:${target.target_id}`,
    source: trigger.id,
    target: target.target_id,
    type: 'default',
    zIndex,
    ariaLabel: `Trigger ${trigger.name} fires into ${target.target_name}`,
    markerEnd: arrowTo(TRIGGER_COLOR),
    style: { stroke: TRIGGER_COLOR, strokeWidth: 1.5, opacity: trigger.enabled ? 0.8 : 0.35, strokeDasharray: '2 4' },
    data: { triggerTarget: { triggerId: trigger.id, targetId: target.target_id } },
  })));
}

function containerArea(container: Container): number {
  return container.width * container.height;
}

function containsPoint(container: Container, x: number, y: number): boolean {
  return x >= container.position_x && x <= container.position_x + container.width &&
    y >= container.position_y && y <= container.position_y + container.height;
}

/** Containers render behind sessions; among containers, smaller regions render above larger ones. */
function containersToNodes(containers: Container[]): Node[] {
  return [...containers]
    .sort((a, b) => {
      const areaDelta = containerArea(b) - containerArea(a);
      return areaDelta || a.id.localeCompare(b.id);
    })
    .map((c, index) => ({
      id: c.id,
      type: 'container',
      position: { x: c.position_x, y: c.position_y },
      data: { container: c },
      // NodeResizer drives style.width/height, so size must live here
      style: { width: c.width, height: c.height },
      draggable: true,
      selectable: true,
      connectable: false,
      deletable: true,
      zIndex: index,
    }));
}

/** Which container, if any, geometrically contains a point. */
function containerAt(containers: Container[], x: number, y: number): Container | null {
  let best: Container | null = null;

  for (const c of containers) {
    if (!isSessionContainer(c)) continue;
    if (
      containsPoint(c, x, y) &&
      (!best || containerArea(c) < containerArea(best) ||
        (containerArea(c) === containerArea(best) && c.id.localeCompare(best.id) > 0))
    ) {
      best = c;
    }
  }

  return best;
}

/** Folder cards; each lists the documents filed in it. */
function docFoldersToNodes(folders: DocFolder[], documents: ReadonlyMap<string, Session>, zIndex: number): Node[] {
  return folders.map((folder) => ({
    id: folder.id,
    type: 'docFolder',
    position: { x: folder.position_x, y: folder.position_y },
    data: { folder, documents: folder.document_ids.flatMap((id) => documents.get(id) ?? []) },
    connectable: false,
    deletable: false,
    zIndex,
  }));
}

/** One line from or to a folder for the relationships of the documents inside it. */
function foldedLinksToEdges(folded: FolderEdge[], zIndex: number): Edge[] {
  return folded.map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    type: 'default',
    zIndex,
    ariaLabel: `${edge.count} relationship${edge.count === 1 ? '' : 's'} with documents in a folder`,
    label: edge.count > 1 ? String(edge.count) : undefined,
    labelStyle: { fill: DOC_FOLDER_COLOR, fontSize: 10 },
    labelBgStyle: { fill: '#0f172a' },
    markerEnd: arrowTo(DOC_FOLDER_COLOR),
    style: { stroke: DOC_FOLDER_COLOR, strokeWidth: 1.25, opacity: 0.6, strokeDasharray: '4 4' },
    data: { docFolderLink: true },
    deletable: false,
    selectable: false,
  }));
}

function linksToEdges(
  links: ContextLink[],
  zIndex: number,
  offsets: Map<string, RouteOffset>
): Edge[] {
  const markerColors: Record<ContextLink['link_type'], string | null> = {
    full_history: '#6366f1',
    summary: '#06b6d4',
    boundary: null,
    worktree: null,
    custom: '#ffffff',
  };

  return links.map((l) => {
    return {
      id: l.id,
      source: l.source_session_id,
      target: l.target_session_id,
      type: 'context',
      // Containers, then relationships, then their labels, then sessions. A
      // relationship drawn inside a container has to sit above it to stay
      // clickable, while a session box still takes precedence over both.
      zIndex,
      data: {
        linkType: l.link_type,
        customName: l.custom_name,
        customDefinition: l.custom_definition,
        linkId: l.id,
        labelZIndex: zIndex + 1,
        routeOffset: offsets.get(l.id),
      },
      markerEnd: markerColors[l.link_type]
        ? { type: MarkerType.ArrowClosed, color: markerColors[l.link_type] ?? undefined }
        : undefined,
    };
  });
}

function flowToEdges(
  flow: AgentFlow | null,
  zIndex: number,
  offsets: Map<string, RouteOffset>
): Edge[] {
  if (!flow) return [];
  const nodeById = new Map(flow.nodes.map((node) => [node.id, node]));
  const colors = { success: '#f97316', reject: '#eab308', failure: '#ef4444' };
  return flow.edges.flatMap((edge) => {
    const source = nodeById.get(edge.source_node_id);
    const target = nodeById.get(edge.target_node_id);
    if (!source || !target) return [];
    return [{
      id: `flow:${edge.id}`,
      source: source.session_id,
      target: target.session_id,
      type: 'flow',
      zIndex,
      data: {
        trigger: edge.trigger,
        routeOffset: offsets.get(`flow:${edge.id}`),
        labelZIndex: zIndex + 1,
      },
      markerEnd: { type: MarkerType.ArrowClosed, color: colors[edge.trigger] },
    }];
  });
}

function channelsToEdges(
  channels: MessageChannel[],
  messaging: MessagingState | null,
  zIndex: number,
  offsets: Map<string, RouteOffset>,
  onOpen: (sessionId: string) => void
): Edge[] {
  const arrow = { type: MarkerType.ArrowClosed, color: MESSAGE_EDGE_COLOR, width: 14, height: 14 };
  return channels.map((channel) => ({
    id: `msg:${channel.id}`,
    source: channel.source_session_id,
    target: channel.target_session_id,
    type: 'message',
    zIndex,
    ariaLabel: 'Two-way messaging connection',
    data: {
      messageChannelId: channel.id,
      pending: channelPending(messaging, channel),
      paused: channel.paused === 1 || !!messaging?.paused,
      active: !!messaging?.deliveries.some((d) => d.status === 'running' && d.kind !== 'chat' &&
        (d.session_id === channel.target_session_id || d.session_id === channel.source_session_id)),
      onOpen: () => onOpen(channel.target_session_id),
      routeOffset: offsets.get(`msg:${channel.id}`),
      labelZIndex: zIndex + 1,
    },
    markerEnd: arrow,
    markerStart: arrow,
  }));
}

const NO_MESSAGES: SessionMessage[] = [];
const NOTHING_HIDDEN: ReadonlySet<string> = new Set();

const OVERLAY_ROW = 'pointer-events-auto flex max-w-full overflow-x-auto max-md:no-scrollbar';
const OVERLAY_BUTTON = 'flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-1 text-[10px] font-medium';

export default function Canvas() {
  const {
    sessions: allSessions, contextLinks, containers: allContainers,
    setActiveSession, setDocumentEditor, activeSessionId, focusRequest, activeTabId,
    contextTimelineSessionId, customEditor, setCustomEditor, addContextLink,
    flows, activeFlowId, showFlowPanel, setShowFlowPanel, subagents, messaging, openMessages,
    machines, openMachines, openHub, upsertHub, setTabs, setActiveTab,
    openQueue, upsertQueue, openTrigger, upsertTrigger, openDatabase, upsertDatabase, openFunction, upsertFunction, upsertDocFolder,
    openSource, upsertSource, openTodoList, upsertTodoList, setMapCenterSpot,
    scheduledAgents, setScheduledAgents, upsertScheduledAgent, openScheduledAgentPanel, newScheduledAgentInTab, scheduledVersion,
  } = useStore();
  const [teamDialogOpen, setTeamDialogOpen] = useState(false);
  const { setCenter, getZoom, screenToFlowPosition, fitView, getInternalNode } = useReactFlow();
  const canvasRef = React.useRef<HTMLDivElement>(null);
  const deletedHubs = React.useRef(new Set<string>());
  const deletedQueues = React.useRef(new Set<string>());
  const deletedTriggers = React.useRef(new Set<string>());
  const deletedDatabases = React.useRef(new Set<string>());
  const deletedFunctions = React.useRef(new Set<string>());
  const deletedSources = React.useRef(new Set<string>());
  const deletedTodoLists = React.useRef(new Set<string>());
  const [sourceMenuAt, setSourceMenuAt] = useState<{ left: number; top: number } | null>(null);
  const [sourceDraft, setSourceDraft] = useState<{ kind: SourceKind; url: string } | null>(null);
  const sourceMenuOpen = sourceMenuAt !== null;
  useEffect(() => {
    if (!sourceMenuOpen) { setSourceDraft(null); return; }
    const close = () => setSourceMenuAt(null);
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest('[data-source-menu], [aria-label="New source"]')) close();
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
    };
  }, [sourceMenuOpen]);
  const [triggerMenuAt, setTriggerMenuAt] = useState<{ left: number; top: number } | null>(null);
  const triggerMenuOpen = triggerMenuAt !== null;
  const [databaseMenuAt, setDatabaseMenuAt] = useState<{ left: number; top: number } | null>(null);
  const databaseMenuOpen = databaseMenuAt !== null;
  useEffect(() => {
    if (!databaseMenuOpen) return;
    const close = () => setDatabaseMenuAt(null);
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest('[data-database-menu], [aria-label="New database"]')) close();
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
    };
  }, [databaseMenuOpen]);
  const [agentMenuAt, setAgentMenuAt] = useState<{ left: number; top: number } | null>(null);
  const agentMenuOpen = agentMenuAt !== null;
  useEffect(() => {
    if (!agentMenuOpen) return;
    const close = () => setAgentMenuAt(null);
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest('[data-agent-menu], [aria-label="Scheduled agents in this space"]')) close();
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
    };
  }, [agentMenuOpen]);
  // Keep the scheduled agents fresh; runs send many changes, so wait for a quiet moment.
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetchScheduledAgents(controller.signal)
        .then((overview) => setScheduledAgents(overview.agents))
        .catch(() => {});
    }, scheduledVersion === 0 ? 0 : 400);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [scheduledVersion, setScheduledAgents]);
  useEffect(() => {
    if (!triggerMenuOpen) return;
    const close = () => setTriggerMenuAt(null);
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest('[data-trigger-menu], [aria-label="New trigger"]')) close();
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
    };
  }, [triggerMenuOpen]);

  // Each tab is its own page: only its sessions, containers and the links
  // between them are drawn. The captain sits in the corner, not on the map.
  // Every node on this space, including documents tucked inside a folder (the 3D view shows them all).
  const tabSessions = React.useMemo(
    () => allSessions.filter((s) => s.tab_id === activeTabId && !s.captain),
    [allSessions, activeTabId]
  );
  const docFolders = React.useMemo(
    () => (messaging?.docFolders ?? []).filter((folder) => folder.tab_id === activeTabId),
    [messaging?.docFolders, activeTabId]
  );
  const folderOfDocument = React.useMemo(
    () => documentFolderIndex(docFolders, new Set(tabSessions.filter((s) => s.kind === 'document').map((s) => s.id))),
    [docFolders, tabSessions]
  );
  // The 2D map draws filed documents inside their folder card instead of on their own.
  const sessions = React.useMemo(
    () => folderOfDocument.size ? tabSessions.filter((s) => !folderOfDocument.has(s.id)) : tabSessions,
    [tabSessions, folderOfDocument]
  );
  const documentsById = React.useMemo(
    () => new Map(tabSessions.filter((s) => s.kind === 'document').map((s) => [s.id, s])),
    [tabSessions]
  );
  const captain = React.useMemo(
    () => allSessions.find((s) => s.tab_id === activeTabId && s.captain) ?? null,
    [allSessions, activeTabId]
  );
  const containers = React.useMemo(
    () => allContainers.filter((c) => c.tab_id === activeTabId),
    [allContainers, activeTabId]
  );
  // Agent cards stand for hidden identity sessions that can be linked like any session.
  const agentIdentityIds = React.useMemo(
    () => scheduledAgents.filter((agent) => activeTabId && agent.tabId === activeTabId && agent.identitySessionId)
      .map((agent) => agent.identitySessionId as string),
    [scheduledAgents, activeTabId]
  );
  const tabLinks = React.useMemo(() => {
    const ids = new Set([...tabSessions.map((s) => s.id), ...agentIdentityIds]);
    return contextLinks.filter(
      (l) => ids.has(l.source_session_id) && ids.has(l.target_session_id)
    );
  }, [contextLinks, tabSessions, agentIdentityIds]);
  const { direct: visibleLinks, folded: folderLinks } = React.useMemo(
    () => foldLinks(tabLinks, folderOfDocument),
    [tabLinks, folderOfDocument]
  );
  const hubs = React.useMemo(
    () => (messaging?.hubs ?? []).filter((hub) => hub.tab_id === activeTabId),
    [messaging?.hubs, activeTabId]
  );
  const queues = React.useMemo(
    () => (messaging?.queues ?? []).filter((queue) => queue.tab_id === activeTabId),
    [messaging?.queues, activeTabId]
  );
  const triggers = React.useMemo(
    () => (messaging?.triggers ?? []).filter((trigger) => trigger.tab_id === activeTabId),
    [messaging?.triggers, activeTabId]
  );
  const databases = React.useMemo(
    () => (messaging?.databases ?? []).filter((database) => database.tab_id === activeTabId),
    [messaging?.databases, activeTabId]
  );
  const functions = React.useMemo(
    () => (messaging?.functions ?? []).filter((fn) => fn.tab_id === activeTabId),
    [messaging?.functions, activeTabId]
  );
  const sources = React.useMemo(
    () => (messaging?.sources ?? []).filter((source) => source.tab_id === activeTabId),
    [messaging?.sources, activeTabId]
  );
  const todoLists = React.useMemo(
    () => (messaging?.todoLists ?? []).filter((list) => list.tab_id === activeTabId),
    [messaging?.todoLists, activeTabId]
  );
  const spaceAgents = React.useMemo(
    () => spaceAgentCards(scheduledAgents.filter((agent) => activeTabId && agent.tabId === activeTabId)),
    [scheduledAgents, activeTabId]
  );
  const visibleChannels = React.useMemo(
    () => channelsForTab(messaging, activeTabId, new Set([...sessions.map((s) => s.id), ...agentIdentityIds])),
    [messaging, activeTabId, sessions, agentIdentityIds]
  );
  const activeFlow = React.useMemo(
    () => showFlowPanel
      ? flows.find((flow) => flow.id === activeFlowId && flow.tab_id === activeTabId) ?? null
      : null,
    [flows, activeFlowId, activeTabId, showFlowPanel]
  );
  const relationshipRoutes = React.useMemo(() => {
    const centres = new Map([
      ...sessions.map((session) => [
        session.id,
        { x: session.position_x + 110, y: session.position_y + 60 },
      ] as const),
      ...spaceAgents.map((card) => [card.id, { x: card.position_x + 115, y: card.position_y + 45 }] as const),
    ]);
    const flowNodeById = new Map(
      activeFlow?.nodes.map((node) => [node.id, node]) ?? []
    );
    return routeRelationships([
      ...visibleLinks.map((link) => ({
        id: link.id,
        source: link.source_session_id,
        target: link.target_session_id,
        sortKey: `context:${link.link_type}:${link.custom_name ?? ''}`,
      })),
      ...visibleChannels.map((channel) => ({
        id: `msg:${channel.id}`,
        source: channel.source_session_id,
        target: channel.target_session_id,
        sortKey: 'message',
      })),
      ...(activeFlow?.edges.flatMap((edge) => {
        const source = flowNodeById.get(edge.source_node_id);
        const target = flowNodeById.get(edge.target_node_id);
        if (!source || !target) return [];
        return [{
          id: `flow:${edge.id}`,
          source: source.session_id,
          target: target.session_id,
          sortKey: `flow:${edge.trigger}`,
        }];
      }) ?? []),
    ], centres);
  }, [visibleLinks, visibleChannels, sessions, spaceAgents, activeFlow]);
  const [nodes, setNodes, onNodesChange] = useNodesState([
    ...containersToNodes(containers),
    ...sessionsToNodes(sessions, containers.length + 2),
    ...hubsToNodes(hubs, containers.length + 2),
    ...queuesToNodes(queues, containers.length + 2),
    ...triggersToNodes(triggers, containers.length + 2),
    ...databasesToNodes(databases, containers.length + 2),
    ...functionsToNodes(functions, containers.length + 2),
    ...sourcesToNodes(sources, containers.length + 2),
    ...todoListsToNodes(todoLists, containers.length + 2),
    ...agentsToNodes(spaceAgents, containers.length + 2),
    ...docFoldersToNodes(docFolders, documentsById, containers.length + 2),
  ]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([
    ...linksToEdges(visibleLinks, containers.length, relationshipRoutes),
    ...foldedLinksToEdges(folderLinks, containers.length),
    ...flowToEdges(activeFlow, containers.length + 1, relationshipRoutes),
  ]);
  const [linkType, setLinkType] = useState<ConnectMode>('full_history');
  const [customDefinition, setCustomDefinition] = useState<CustomDefinition | null>(null);
  const [graphError, setGraphError] = useState<string | null>(null);
  // Fingers move the map; on a mouse, dragging empty space selects.
  const [panMode, setPanMode] = useState(() => matchesMedia(TOUCH_QUERY));
  const [mapMode, setMapModeState] = useState<MapMode>(readPersistedMapMode);
  const setMapMode = useCallback((mode: MapMode) => { setMapModeState(mode); persistMapMode(mode); }, []);
  useEffect(() => {
    const onPrefs = (event: Event) => {
      if ((event as CustomEvent<{ key: string }>).detail?.key === PREF_KEYS.mapMode) setMapModeState(readPersistedMapMode());
    };
    window.addEventListener(PREFS_CHANGED_EVENT, onPrefs);
    return () => window.removeEventListener(PREFS_CHANGED_EVENT, onPrefs);
  }, []);
  const is3D = mapMode === '3d';
  const scene = React.useMemo(
    () => buildMapScene({
      sessions: tabSessions, containers, links: tabLinks, channels: visibleChannels, hubs, queues, triggers, databases, functions, sources, todoLists, flow: activeFlow,
      agents: spaceAgents.map((card) => ({
        id: card.id, name: card.agent.name, position_x: card.position_x, position_y: card.position_y,
        enabled: card.agent.enabled, running: card.agent.running, detail: `Scheduled · ${agentNextText(card.agent)}`, created_at: card.agent.createdAt,
      })),
    }),
    [tabSessions, containers, tabLinks, visibleChannels, hubs, queues, triggers, databases, functions, sources, todoLists, spaceAgents, activeFlow]
  );
  // One patrol for both views, so what the ship found stays when you switch 2D/3D.
  const patrol = usePatrol(scene.nodes, activeTabId ?? '');
  const { names: patrolNames, tally: patrolTally } = usePatrolSummary(patrol, scene.nodes);
  const [patrolOpen, setPatrolOpen] = useState(false);
  // The 2D map's own timeline: replaying hides what did not exist yet and
  // pauses editing; Live shows the map as it is now.
  const timeline = useMapTimeline(scene, messaging?.messages ?? NO_MESSAGES, hubs);
  const replaying = !timeline.live;
  const hiddenNow = React.useMemo(
    () => replaying ? hiddenAt(scene, timeline.at) : NOTHING_HIDDEN,
    [replaying, scene, timeline.at]
  );
  // Only re-render the map when something appears, not on every slider tick.
  const hidden = React.useMemo(() => hiddenNow,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [replaying, scene, hiddenNow.size]);
  const { goLive } = timeline;
  React.useEffect(() => { goLive(); }, [activeTabId, mapMode, goLive]);
  const open3DNode = useCallback((node: MapNode3D) => {
    if (node.kind === 'hub') openHub(node.id);
    else if (node.kind === 'queue') openQueue(node.id);
    else if (node.kind === 'trigger') openTrigger(node.id);
    else if (node.kind === 'database') openDatabase(node.id);
    else if (node.kind === 'function') openFunction(node.id);
    else if (node.kind === 'source') openSource(node.id);
    else if (node.kind === 'todoList') openTodoList(node.id);
    else if (node.kind === 'agent') openScheduledAgentPanel(spaceAgents.find((card) => card.id === node.id)?.agent.id ?? node.id);
    else if (node.kind === 'document') setDocumentEditor(node.id);
    else setActiveSession(node.id);
  }, [openHub, openQueue, openTrigger, openDatabase, openFunction, openSource, openTodoList, openScheduledAgentPanel, setDocumentEditor, setActiveSession, spaceAgents]);
  const [showSubagents, setShowSubagents] = useState(false);
  const [selectedSubagentId, setSelectedSubagentId] = useState<string | null>(null);
  const [sessionSizes, setSessionSizes] = useState<ReadonlyMap<string, { width: number; height: number }>>(new Map());
  const [nodeMenu, setNodeMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  // Focus: the chosen node plus everything joined to it by a relationship, connection or membership.
  const focusIds = React.useMemo(
    () => (focusNodeId ? focusNodeIds(focusNodeId, edges) : null),
    [focusNodeId, edges]
  );
  const activityGraph = React.useMemo(
    () => buildCanvasSubagents(sessions, subagents, sessionSizes),
    [sessions, subagents, sessionSizes]
  );
  const selectedSubagent = showSubagents
    ? activityGraph.nodes.find((node) => node.id === selectedSubagentId)
    : undefined;
  const activityFocus = React.useMemo(
    () => traceCanvasSubagentPath(activityGraph.edges, selectedSubagent?.id ?? null),
    [activityGraph, selectedSubagent?.id]
  );
  const [dropFolderId, setDropFolderId] = useState<string | null>(null);
  const baseCanvasNodes = React.useMemo(() => nodes.map((node) => node.type === 'session'
    ? { ...node, data: { ...node.data, subagentsOnGraph: showSubagents } }
    : node.type === 'docFolder' && node.id === dropFolderId ? { ...node, data: { ...node.data, dropActive: true } } : node),
  [nodes, showSubagents, dropFolderId]);
  const canvasNodes: Node[] = React.useMemo(() => {
    const visibleIds = new Set([...sessions, ...containers, ...hubs, ...queues, ...triggers, ...databases, ...functions, ...sources, ...todoLists, ...spaceAgents, ...docFolders].map((node) => node.id));
    const shownNodes = baseCanvasNodes.filter((node) => visibleIds.has(node.id) && !hidden.has(node.id));
    const baseNodes = focusIds
      ? shownNodes.map((node) => focusIds.has(node.id) ? node : { ...node, className: 'map-focus-dim' })
      : shownNodes;
    const parentIds = new Set(baseNodes.map((node) => node.id));
    return [
      ...(replaying ? baseNodes.map((node) => ({ ...node, className: 'map2d-pop', draggable: false, connectable: false, deletable: false })) : baseNodes),
      ...(showSubagents && !replaying ? activityGraph.nodes.filter((activity) => parentIds.has(activity.sessionId)).map((activity) => ({
        id: activity.id, type: 'subagent', parentId: activity.sessionId,
        position: activity.position,
        width: CANVAS_SUBAGENT_LAYOUT.nodeWidth, height: CANVAS_SUBAGENT_LAYOUT.nodeHeight,
        sourcePosition: activity.layout === 'outline' ? Position.Left : Position.Bottom,
        targetPosition: activity.layout === 'outline' ? Position.Left : Position.Top,
        data: { activity, selected: activity.id === selectedSubagentId,
          dimmed: (!!selectedSubagent && !activityFocus.nodes.has(activity.id)) || (!!focusIds && !focusIds.has(activity.sessionId)),
          onInspect: setSelectedSubagentId },
        draggable: false, connectable: false, deletable: false, selectable: false, focusable: false,
        zIndex: containers.length + 3,
      })) : []),
    ];
  }, [baseCanvasNodes, sessions, containers, hubs, queues, triggers, databases, functions, sources, todoLists, spaceAgents, docFolders, showSubagents, activityGraph, selectedSubagentId, selectedSubagent, activityFocus, hidden, replaying, focusIds]);
  const canvasEdges: Edge[] = React.useMemo(() => {
    const nodeIds = new Set(canvasNodes.map((node) => node.id));
    return [
      ...(replaying
        ? edges.filter((edge) => !hidden.has(edge.id)).map((edge) => ({ ...edge, className: 'map2d-fade', deletable: false }))
        : focusNodeId
          ? edges.filter((edge) => edge.source === focusNodeId || edge.target === focusNodeId)
          : edges),
      ...(showSubagents && !replaying ? activityGraph.edges.map((edge) => {
        const focused = activityFocus.edges.has(edge.id);
        const color = edge.kind !== 'spawn' ? '#fbbf24' : focused ? '#93c5fd' : '#64748b';
        return {
          id: edge.id, source: edge.source, target: edge.target, sourceHandle: edge.sourceHandle,
          type: edge.layout === 'outline' ? 'smoothstep' : 'default', zIndex: containers.length + 1,
          ariaLabel: edge.description,
          style: { stroke: color, strokeWidth: focused ? 1.25 : 1,
            opacity: focused ? 0.9 : selectedSubagent ? 0.15 : edge.kind !== 'spawn' ? 0.55 : 0.35,
            ...(edge.kind !== 'spawn' ? { strokeDasharray: '3 5' } : {}) },
          data: { subagent: true }, deletable: false, selectable: false, focusable: false,
        };
      }) : []),
    ].filter((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target));
  }, [edges, showSubagents, activityGraph, containers.length, canvasNodes, activityFocus, selectedSubagent, hidden, replaying, focusNodeId]);
  const handleNodesChange = useCallback<OnNodesChange>((changes) => {
    const baseIds = new Set([...sessions, ...containers, ...hubs, ...queues, ...triggers, ...databases, ...functions, ...sources, ...todoLists, ...spaceAgents, ...docFolders].map((node) => node.id));
    const baseChanges = changes.filter((change) => 'id' in change && baseIds.has(change.id));
    if (baseChanges.length) onNodesChange(baseChanges);
    setSessionSizes((current) => {
      let next: Map<string, { width: number; height: number }> | undefined;
      for (const change of changes) {
        if (change.type !== 'dimensions' || !change.dimensions ||
          !sessions.some((session) => session.id === change.id)) continue;
        const old = (next ?? current).get(change.id);
        if (old?.width === change.dimensions.width && old.height === change.dimensions.height) continue;
        next ??= new Map(current);
        next.set(change.id, change.dimensions);
      }
      return next ?? current;
    });
  }, [sessions, containers, hubs, queues, triggers, databases, functions, sources, todoLists, spaceAgents, docFolders, onNodesChange]);

  // Sync store → nodes/edges. Selection is carried over so that a routine
  // status or sub-agent broadcast does not deselect a container mid-resize.
  React.useEffect(() => {
    setNodes((current) => {
      const previous = new Map(current.map((n) => [n.id, n]));
      return [
        ...containersToNodes(containers),
        ...sessionsToNodes(sessions, containers.length + 2),
        ...hubsToNodes(hubs, containers.length + 2),
        ...queuesToNodes(queues, containers.length + 2),
        ...triggersToNodes(triggers, containers.length + 2),
        ...databasesToNodes(databases, containers.length + 2),
        ...functionsToNodes(functions, containers.length + 2),
        ...sourcesToNodes(sources, containers.length + 2),
        ...todoListsToNodes(todoLists, containers.length + 2),
        ...agentsToNodes(spaceAgents, containers.length + 2),
        ...docFoldersToNodes(docFolders, documentsById, containers.length + 2),
      ].map((node) => {
        const old = previous.get(node.id);
        return old ? { ...node, selected: old.selected } : node;
      });
    });
  }, [sessions, containers, hubs, queues, triggers, databases, functions, sources, todoLists, spaceAgents, docFolders, documentsById, setNodes]);

  React.useEffect(() => {
    setEdges((current) => {
      const previous = new Map(current.map((e) => [e.id, e]));
      return [
        ...linksToEdges(visibleLinks, containers.length, relationshipRoutes),
        ...foldedLinksToEdges(folderLinks, containers.length),
        ...flowToEdges(activeFlow, containers.length + 1, relationshipRoutes),
        ...channelsToEdges(visibleChannels, messaging, containers.length + 1, relationshipRoutes, openMessages),
        ...hubsToEdges(hubs, containers.length + 1),
        ...queuesToEdges(queues, containers.length + 1),
        ...triggersToEdges(triggers, containers.length + 1),
        ...databasesToEdges(databases, containers.length + 1),
        ...functionsToEdges(functions, containers.length + 1),
        ...sourcesToEdges(sources, containers.length + 1),
        ...todoListsToEdges(todoLists, containers.length + 1),
      ].map((edge) => {
        const old = previous.get(edge.id);
        return old ? { ...edge, selected: old.selected } : edge;
      });
    });
  }, [visibleLinks, folderLinks, visibleChannels, hubs, queues, triggers, databases, functions, sources, todoLists, messaging, openMessages, containers, activeFlow, relationshipRoutes, setEdges]);

  // Centre on the session the panel asked for. Keyed on the request counter so
  // that selecting the same session twice still recentres.
  React.useEffect(() => {
    if (focusRequest === 0 || !activeSessionId) return;
    const target = sessions.find((s) => s.id === activeSessionId);
    if (!target) return;
    setCenter(target.position_x + 110, target.position_y + 60, { zoom: 1, duration: 400 });
  }, [focusRequest]);

  // Minimap navigation. The current zoom is passed explicitly because setCenter
  // falls back to maxZoom, which would snap the canvas to full zoom on a click
  // that was only meant to move the viewport.
  const handleMiniMapClick = useCallback(
    (_: React.MouseEvent, position: { x: number; y: number }) => {
      setCenter(position.x, position.y, { zoom: getZoom(), duration: 300 });
    },
    [setCenter, getZoom]
  );

  const handleMiniMapNodeClick = useCallback(
    (_: React.MouseEvent, node: Node) => {
      const width = (node.measured?.width ?? node.width ?? 0) / 2;
      const height = (node.measured?.height ?? node.height ?? 0) / 2;
      const parent = sessions.find((session) => session.id === node.parentId);
      setCenter(node.position.x + (parent?.position_x ?? 0) + width, node.position.y + (parent?.position_y ?? 0) + height, {
        zoom: getZoom(),
        duration: 300,
      });
    },
    [setCenter, getZoom, sessions]
  );

  /** The folder card under the middle of a dragged document, if any. */
  const folderUnder = useCallback((node: Node): string | null => {
    if (node.type !== 'document' || !docFolders.length) return null;
    const width = node.measured?.width ?? 280;
    const height = node.measured?.height ?? 120;
    return folderAt(docFolders.map((folder) => {
      const internal = getInternalNode(folder.id);
      return {
        id: folder.id,
        x: internal?.internals.positionAbsolute.x ?? folder.position_x,
        y: internal?.internals.positionAbsolute.y ?? folder.position_y,
        width: internal?.measured.width ?? 260,
        height: internal?.measured.height ?? 120,
      };
    }), { x: node.position.x + width / 2, y: node.position.y + Math.min(height / 2, 40) });
  }, [docFolders, getInternalNode]);

  const handleNodeDrag = useCallback((_: any, node: Node) => {
    const next = folderUnder(node);
    setDropFolderId((current) => (current === next ? current : next));
  }, [folderUnder]);

  // Save position on drag end; dropping a session inside a container joins it
  const handleNodeDragStop = useCallback(
    (_: any, node: Node, draggedNodes: Node[]) => {
      setDropFolderId(null);
      // React Flow moves the whole selection, but reports the node under the
      // pointer separately. Persist the union so every selected component keeps
      // its new position after the next WebSocket refresh.
      const moved = new Map(
        [...draggedNodes, node].map((item) => [item.id, item])
      );
      // Documents dropped on a folder go into it; they keep their old spot for when they come out.
      const dropFolder = folderUnder(node);
      if (dropFolder) {
        const documentIds = [...moved.values()].filter((item) => item.type === 'document').map((item) => item.id);
        for (const id of documentIds) moved.delete(id);
        fileDocuments(dropFolder, documentIds)
          .then(upsertDocFolder)
          .catch((error) => setGraphError(error instanceof Error ? error.message : 'Could not put the document in the folder.'));
      }
      const effectiveContainers = containers.map((container) => {
        const movedNode = moved.get(container.id);
        return movedNode
          ? {
              ...container,
              position_x: movedNode.position.x,
              position_y: movedNode.position.y,
            }
          : container;
      });

      for (const movedNode of moved.values()) {
        if (movedNode.type === 'subagent') continue;
        if (movedNode.type === 'hub') {
          updateHub(movedNode.id, { posX: movedNode.position.x, posY: movedNode.position.y })
            .then(upsertHub)
            .catch((error) => console.error('[canvas] Could not move group chat:', error));
          continue;
        }
        if (movedNode.type === 'queue') {
          updateQueue(movedNode.id, { posX: movedNode.position.x, posY: movedNode.position.y })
            .then(upsertQueue)
            .catch((error) => console.error('[canvas] Could not move queue:', error));
          continue;
        }
        if (movedNode.type === 'database') {
          updateDatabase(movedNode.id, { posX: movedNode.position.x, posY: movedNode.position.y })
            .then(upsertDatabase)
            .catch((error) => console.error('[canvas] Could not move database:', error));
          continue;
        }
        if (movedNode.type === 'function') {
          updateFunction(movedNode.id, { posX: movedNode.position.x, posY: movedNode.position.y })
            .then(upsertFunction)
            .catch((error) => console.error('[canvas] Could not move function:', error));
          continue;
        }
        if (movedNode.type === 'source') {
          updateSource(movedNode.id, { posX: movedNode.position.x, posY: movedNode.position.y })
            .then(upsertSource)
            .catch((error) => console.error('[canvas] Could not move source:', error));
          continue;
        }
        if (movedNode.type === 'todoList') {
          updateTodoList(movedNode.id, { posX: movedNode.position.x, posY: movedNode.position.y })
            .then(upsertTodoList)
            .catch((error) => console.error('[canvas] Could not move TODO list:', error));
          continue;
        }
        if (movedNode.type === 'agent') {
          moveScheduledAgentNode(cardAgentId(movedNode), movedNode.position.x, movedNode.position.y)
            .then(upsertScheduledAgent)
            .catch((error) => console.error('[canvas] Could not move scheduled agent:', error));
          continue;
        }
        if (movedNode.type === 'trigger') {
          updateTrigger(movedNode.id, { posX: movedNode.position.x, posY: movedNode.position.y })
            .then(upsertTrigger)
            .catch((error) => console.error('[canvas] Could not move trigger:', error));
          continue;
        }
        if (movedNode.type === 'docFolder') {
          updateDocFolder(movedNode.id, { posX: movedNode.position.x, posY: movedNode.position.y })
            .then(upsertDocFolder)
            .catch((error) => console.error('[canvas] Could not move folder:', error));
          continue;
        }
        if (movedNode.type === 'container') {
          updateContainer(movedNode.id, {
            position_x: movedNode.position.x,
            position_y: movedNode.position.y,
          }).catch((error) => console.error('[canvas] Could not move container:', error));
          continue;
        }

        updateSession(movedNode.id, {
          position_x: movedNode.position.x,
          position_y: movedNode.position.y,
        }).catch((error) => console.error('[canvas] Could not move session:', error));

      }

      // Container movement can change membership for sessions that were not
      // selected, too. Reconcile the whole tab against the final geometry so
      // visual containment and context/boundary access cannot disagree.
      for (const session of sessions) {
        const movedNode = moved.get(session.id);
        const position = movedNode?.position ?? {
          x: session.position_x,
          y: session.position_y,
        };
        const target = containerAt(
          effectiveContainers,
          position.x,
          position.y
        );
        const targetId = target?.id ?? null;
        if (targetId !== session.container_id) {
          setSessionContainer(session.id, targetId)
            .catch((error) => console.error('[canvas] Could not update membership:', error));
        }
      }
    },
    [sessions, containers, folderUnder, upsertDocFolder, upsertHub, upsertQueue, upsertTrigger, upsertDatabase, upsertFunction, upsertSource, upsertTodoList, upsertScheduledAgent]
  );

  const createGroupChat = useCallback(async () => {
    setGraphError(null);
    const box = canvasRef.current?.getBoundingClientRect();
    const centre = box
      // Keep it clear of the group chat panel that opens on the right.
      ? screenToFlowPosition({ x: box.left + Math.max(box.width - 390, 240) / 2, y: box.top + box.height / 2 })
      : { x: 0, y: 0 };
    try {
      const hub = await createHub({
        name: `Group chat ${hubs.length + 1}`,
        tabId: activeTabId,
        posX: Math.round((centre.x - 115) / 20) * 20,
        posY: Math.round((centre.y - 40) / 20) * 20,
      });
      upsertHub(hub);
      openHub(hub.id);
    } catch (error) {
      setGraphError(error instanceof Error ? error.message : 'Could not create the group chat.');
    }
  }, [screenToFlowPosition, hubs.length, activeTabId, upsertHub, openHub]);

  /** A free spot in the middle of the map, clear of the panel that opens on the right. */
  const newNodeSpot = useCallback((size: { width: number; height: number } = { width: 230, height: 80 }, avoid = true) => {
    const box = canvasRef.current?.getBoundingClientRect();
    const centre = box
      ? screenToFlowPosition({ x: box.left + Math.max(box.width - 390, 240) / 2, y: box.top + box.height / 2 })
      : { x: 0, y: 0 };
    const posX = Math.round((centre.x - size.width / 2) / 20) * 20;
    let posY = Math.round((centre.y - size.height / 2) / 20) * 20;
    if (!avoid) return { posX, posY };
    // Step down past cards already sitting there, so new ones do not stack.
    const taken = [...sessions, ...hubs, ...queues, ...triggers, ...databases, ...functions, ...sources, ...todoLists, ...spaceAgents, ...docFolders];
    while (taken.some((node) => Math.abs(node.position_x - posX) < 120 && Math.abs(node.position_y - posY) < 80)) posY += 140;
    return { posX, posY };
  }, [screenToFlowPosition, sessions, hubs, queues, triggers, databases, functions, sources, todoLists, spaceAgents, docFolders]);

  // The toolbar's New Session and Container buttons live outside the map, so
  // they ask for the middle of the current view through the store.
  useEffect(() => {
    if (is3D) return;
    setMapCenterSpot(newNodeSpot);
    return () => setMapCenterSpot(null);
  }, [newNodeSpot, setMapCenterSpot, is3D]);

  const createDocFolderNode = useCallback(async (documentIds?: string[]) => {
    setGraphError(null);
    if (!activeTabId) return;
    try {
      upsertDocFolder(await createDocFolder({ name: `Docs ${docFolders.length + 1}`, tabId: activeTabId, ...newNodeSpot(), documentIds }));
    } catch (error) {
      setGraphError(error instanceof Error ? error.message : 'Could not make the folder.');
    }
  }, [activeTabId, docFolders.length, newNodeSpot, upsertDocFolder]);

  const gatherDocuments = useCallback(async (sessionId: string) => {
    setGraphError(null);
    try {
      upsertDocFolder((await gatherSessionDocuments(sessionId)).folder);
    } catch (error) {
      setGraphError(error instanceof Error ? error.message : 'Could not gather the documents.');
    }
  }, [upsertDocFolder]);

  /** Bring a general agent, or one from another space, onto this space's map. */
  const attachAgent = useCallback(async (agent: ScheduledAgent) => {
    setGraphError(null);
    setAgentMenuAt(null);
    if (!activeTabId) return;
    try {
      upsertScheduledAgent(await setScheduledAgentSpace(agent.id, activeTabId, newNodeSpot()));
      openScheduledAgentPanel(agent.id);
    } catch (error) {
      setGraphError(error instanceof Error ? error.message : 'Could not add the agent to this space.');
    }
  }, [activeTabId, newNodeSpot, upsertScheduledAgent, openScheduledAgentPanel]);
  const otherAgents = React.useMemo(
    () => scheduledAgents
      .filter((agent) => agent.tabId !== activeTabId)
      .sort((a, b) => Number(!!a.tabId) - Number(!!b.tabId) || a.name.localeCompare(b.name)),
    [scheduledAgents, activeTabId]
  );

  const createQueueNode = useCallback(async () => {
    setGraphError(null);
    try {
      const queue = await createQueue({ name: `Queue ${queues.length + 1}`, tabId: activeTabId, ...newNodeSpot() });
      upsertQueue(queue);
      openQueue(queue.id);
    } catch (error) {
      setGraphError(error instanceof Error ? error.message : 'Could not create the queue.');
    }
  }, [newNodeSpot, queues.length, activeTabId, upsertQueue, openQueue]);

  const createTodoListNode = useCallback(async () => {
    setGraphError(null);
    try {
      const list = await createTodoList({ name: `TODO ${todoLists.length + 1}`, tabId: activeTabId, ...newNodeSpot() });
      upsertTodoList(list);
      openTodoList(list.id);
    } catch (error) {
      setGraphError(error instanceof Error ? error.message : 'Could not create the TODO list.');
    }
  }, [newNodeSpot, todoLists.length, activeTabId, upsertTodoList, openTodoList]);

  /** A SQLite database, or (with a remote) a node that uses a database server from Machines. */
  const createDatabaseNode = useCallback(async (remote?: { id: string; name: string }) => {
    setGraphError(null);
    setDatabaseMenuAt(null);
    try {
      const database = await createDatabase({
        name: remote?.name ?? `Database ${databases.length + 1}`, tabId: activeTabId, ...newNodeSpot(), ...(remote ? { remoteId: remote.id } : {}),
      });
      upsertDatabase(database);
      openDatabase(database.id);
    } catch (error) {
      setGraphError(error instanceof Error ? error.message : 'Could not create the database.');
    }
  }, [newNodeSpot, databases.length, activeTabId, upsertDatabase, openDatabase]);
  const remoteDatabases = messaging?.remoteDatabases ?? [];
  useEffect(() => {
    const onAdd = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string; name: string }>).detail;
      if (detail?.id) void createDatabaseNode(detail);
    };
    window.addEventListener(ADD_REMOTE_DATABASE_EVENT, onAdd);
    return () => window.removeEventListener(ADD_REMOTE_DATABASE_EVENT, onAdd);
  }, [createDatabaseNode]);

  const createFunctionNode = useCallback(async () => {
    setGraphError(null);
    try {
      const fn = await createFunction({ name: `Function ${functions.length + 1}`, code: DEFAULT_FUNCTION_CODE, tabId: activeTabId, ...newNodeSpot() });
      upsertFunction(fn);
      openFunction(fn.id);
    } catch (error) {
      setGraphError(error instanceof Error ? error.message : 'Could not create the function.');
    }
  }, [newNodeSpot, functions.length, activeTabId, upsertFunction, openFunction]);

  const createSourceNode = useCallback(async (kind: SourceKind, url: string) => {
    setGraphError(null);
    try {
      const source = await createSource({ kind, url: url.trim() || undefined, tabId: activeTabId, ...newNodeSpot() });
      setSourceMenuAt(null);
      upsertSource(source);
      openSource(source.id);
    } catch (error) {
      setGraphError(error instanceof Error ? error.message : 'Could not add the source.');
    }
  }, [newNodeSpot, activeTabId, upsertSource, openSource]);

  const createTriggerNode = useCallback(async (kind: TriggerKind) => {
    setGraphError(null);
    setTriggerMenuAt(null);
    try {
      const trigger = await createTrigger({ name: `${TRIGGER_KIND_LABEL[kind]} trigger`, kind, tabId: activeTabId, ...newNodeSpot() });
      upsertTrigger(trigger);
      openTrigger(trigger.id);
    } catch (error) {
      setGraphError(error instanceof Error ? error.message : 'Could not create the trigger.');
    }
  }, [newNodeSpot, activeTabId, upsertTrigger, openTrigger]);

  // Create context link on edge connect
  const onConnect = useCallback(
    async (connection: Connection) => {
      if (connection.source && connection.target) {
        setGraphError(null);
        const isAgentCard = (id: string) => agentIdentityIds.includes(id);
        const isSession = (id: string) => isAgentCard(id) || sessions.some((session) => session.id === id && session.kind !== 'document');
        const isNode = (id: string) => isAgentCard(id) || sessions.some((session) => session.id === id);
        const triggerEnd = triggers.find((trigger) => trigger.id === connection.source || trigger.id === connection.target);
        if (triggerEnd) {
          const other = triggerEnd.id === connection.source ? connection.target : connection.source;
          const queueTarget = queues.some((queue) => queue.id === other);
          if (!queueTarget && !isSession(other)) {
            setGraphError('Connect a trigger to a session or a queue.');
            return;
          }
          try {
            upsertTrigger(await addTriggerTarget(triggerEnd.id, other, queueTarget ? 'queue' : 'session'));
          } catch (error) {
            setGraphError(error instanceof Error ? error.message : 'Could not connect the trigger.');
          }
          return;
        }
        const queueEnd = queues.find((queue) => queue.id === connection.source || queue.id === connection.target);
        if (queueEnd) {
          const fromQueue = queueEnd.id === connection.source;
          const other = fromQueue ? connection.target : connection.source;
          if (!isSession(other)) {
            setGraphError('Connect a queue to a session: session → queue adds work, queue → session does it.');
            return;
          }
          try {
            upsertQueue(await addQueueLink(queueEnd.id, other, fromQueue ? 'worker' : 'producer'));
          } catch (error) {
            setGraphError(error instanceof Error ? error.message : 'Could not connect the queue.');
          }
          return;
        }
        const databaseEnd = databases.find((database) => database.id === connection.source || database.id === connection.target);
        if (databaseEnd) {
          const fromDatabase = databaseEnd.id === connection.source;
          const other = fromDatabase ? connection.target : connection.source;
          if (!isSession(other)) {
            setGraphError('Connect a database to a session: session → database reads and writes, database → session only reads.');
            return;
          }
          try {
            upsertDatabase(await setDatabaseLink(databaseEnd.id, other, fromDatabase ? 'read' : 'write'));
          } catch (error) {
            setGraphError(error instanceof Error ? error.message : 'Could not connect the database.');
          }
          return;
        }
        const functionEnd = functions.find((fn) => fn.id === connection.source || fn.id === connection.target);
        if (functionEnd) {
          const other = functionEnd.id === connection.source ? connection.target : connection.source;
          if (!isSession(other)) {
            setGraphError('Connect a function to a session: the session can then call it.');
            return;
          }
          try {
            upsertFunction(await setFunctionLink(functionEnd.id, other));
          } catch (error) {
            setGraphError(error instanceof Error ? error.message : 'Could not connect the function.');
          }
          return;
        }
        const sourceEnd = sources.find((source) => source.id === connection.source || source.id === connection.target);
        if (sourceEnd) {
          const other = sourceEnd.id === connection.source ? connection.target : connection.source;
          if (!sessions.some((session) => session.id === other && session.kind !== 'document')) {
            setGraphError('Connect a source to a session: the session can then use it.');
            return;
          }
          try {
            upsertSource(await setSourceLink(sourceEnd.id, other));
          } catch (error) {
            setGraphError(error instanceof Error ? error.message : 'Could not connect the source.');
          }
          return;
        }
        const todoListEnd = todoLists.find((list) => list.id === connection.source || list.id === connection.target);
        if (todoListEnd) {
          const other = todoListEnd.id === connection.source ? connection.target : connection.source;
          if (!sessions.some((session) => session.id === other && session.kind !== 'document')) {
            setGraphError('Connect a TODO list to a session: the session can then work on it.');
            return;
          }
          try {
            upsertTodoList(await setTodoListLink(todoListEnd.id, other));
          } catch (error) {
            setGraphError(error instanceof Error ? error.message : 'Could not connect the TODO list.');
          }
          return;
        }
        const hubEnd = hubs.find((hub) => hub.id === connection.source || hub.id === connection.target);
        if (hubEnd) {
          const other = hubEnd.id === connection.source ? connection.target : connection.source;
          if (!isNode(other)) {
            setGraphError('Connect a group chat to a session to add it as a member.');
            return;
          }
          try {
            upsertHub(await addHubMember(hubEnd.id, other));
          } catch (error) {
            setGraphError(error instanceof Error ? error.message : 'Could not add the session to the group chat.');
          }
          return;
        }
        if ([connection.source, connection.target].some((id) => spaceAgents.some((card) => card.id === id) && !isAgentCard(id))) {
          setGraphError('This agent is still getting ready for connections. Try again in a moment.');
          return;
        }
        if (![connection.source, connection.target].every(isNode)) {
          setGraphError('Sub-agent connections are read-only. Connect session or document nodes instead.');
          return;
        }
        if (linkType === 'messaging') {
          try {
            await createMessageChannel(connection.source, connection.target, 'two_way');
          } catch (error) {
            setGraphError(error instanceof Error ? error.message : 'Could not create the messaging connection.');
          }
          return;
        }
        if (linkType === 'custom' && !customDefinition) {
          setGraphError('Choose a custom relationship definition first.');
          return;
        }
        try {
          const link = await createContextLink(connection.source, connection.target, linkType,
            linkType === 'custom' ? customDefinition ?? undefined : undefined);
          addContextLink(link);
        } catch (error) {
          setGraphError(error instanceof Error ? error.message : 'Could not create the relationship.');
        }
      }
    },
    [linkType, customDefinition, addContextLink, sessions, agentIdentityIds, spaceAgents, hubs, upsertHub, queues, triggers, upsertQueue, upsertTrigger, databases, upsertDatabase, functions, upsertFunction, sources, upsertSource, todoLists, upsertTodoList]
  );

  const onNodeClick = useCallback((_: any, node: Node) => {
    if (node.type === 'subagent') { setSelectedSubagentId(node.id); return; }
    setSelectedSubagentId(null);
    if (node.type === 'container' || node.type === 'docFolder') return;
    if (node.type === 'hub') { openHub(node.id); return; }
    if (node.type === 'queue') { openQueue(node.id); return; }
    if (node.type === 'trigger') { openTrigger(node.id); return; }
    if (node.type === 'database') { openDatabase(node.id); return; }
    if (node.type === 'function') { openFunction(node.id); return; }
    if (node.type === 'source') { openSource(node.id); return; }
    if (node.type === 'todoList') { openTodoList(node.id); return; }
    if (node.type === 'agent') { openScheduledAgentPanel(cardAgentId(node)); return; }
    if (node.type === 'document') { setDocumentEditor(node.id); return; }
    setActiveSession(node.id);
  }, [setActiveSession, setDocumentEditor, openHub, openQueue, openTrigger, openDatabase, openFunction, openSource, openTodoList, openScheduledAgentPanel]);

  const onNodeContextMenu = useCallback((event: React.MouseEvent, node: Node) => {
    event.preventDefault();
    if (replaying || !['session', 'document', 'hub', 'queue', 'trigger', 'database', 'function', 'source', 'todoList'].includes(node.type ?? '')) return;
    const box = canvasRef.current?.getBoundingClientRect();
    setNodeMenu({ id: node.id, x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) });
  }, [replaying]);

  const nodeMenuTarget = React.useMemo<NodeMenuTarget | null>(() => {
    if (!nodeMenu) return null;
    const hub = hubs.find((item) => item.id === nodeMenu.id);
    if (hub) {
      return { ...nodeMenu, kind: 'hub', name: hub.name, cardSize: hub.card_size ?? null, cardColor: hub.card_color ?? null,
        lastActive: latestTime(hub.updated_at, hub.last_post_at) };
    }
    const queue = queues.find((item) => item.id === nodeMenu.id);
    if (queue) {
      const lastItem = queue.items.reduce<string | null>((latest, item) => (!latest || item.updated_at > latest ? item.updated_at : latest), null);
      return { ...nodeMenu, kind: 'queue', name: queue.name, cardSize: queue.card_size ?? null, cardColor: queue.card_color ?? null,
        lastActive: latestTime(queue.updated_at, lastItem) };
    }
    const trigger = triggers.find((item) => item.id === nodeMenu.id);
    if (trigger) {
      return { ...nodeMenu, kind: 'trigger', name: trigger.name, cardSize: trigger.card_size ?? null, cardColor: trigger.card_color ?? null,
        lastActive: latestTime(trigger.updated_at, trigger.last_fired_at) };
    }
    const database = databases.find((item) => item.id === nodeMenu.id);
    if (database) {
      return { ...nodeMenu, kind: 'database', name: database.name, cardSize: database.card_size ?? null, cardColor: database.card_color ?? null,
        lastActive: latestTime(database.updated_at, database.last_query_at) };
    }
    const fn = functions.find((item) => item.id === nodeMenu.id);
    if (fn) {
      return { ...nodeMenu, kind: 'function', name: fn.name, cardSize: fn.card_size ?? null, cardColor: fn.card_color ?? null,
        lastActive: latestTime(fn.updated_at, fn.last_call_at) };
    }
    const source = sources.find((item) => item.id === nodeMenu.id);
    if (source) {
      return { ...nodeMenu, kind: 'source', name: source.name, cardSize: source.card_size ?? null, cardColor: source.card_color ?? null,
        lastActive: latestTime(source.updated_at) };
    }
    const todoList = todoLists.find((item) => item.id === nodeMenu.id);
    if (todoList) {
      return { ...nodeMenu, kind: 'todoList', name: todoList.name, cardSize: todoList.card_size ?? null, cardColor: todoList.card_color ?? null,
        lastActive: latestTime(todoList.updated_at, ...todoList.items.map((item) => item.updated_at)) };
    }
    const session = sessions.find((item) => item.id === nodeMenu.id);
    if (!session) return null;
    return { ...nodeMenu, kind: session.kind === 'document' ? 'document' : 'session', name: session.name,
      cardSize: session.card_size ?? null, cardColor: session.card_color ?? null, lastActive: latestTime(session.updated_at) };
  }, [nodeMenu, hubs, queues, triggers, databases, functions, sources, todoLists, sessions]);

  const closeNodeMenu = useCallback(() => setNodeMenu(null), []);

  // Opening a space shows its nodes, not empty sky. Nodes arrive in a few
  // waves (sessions, then messaging nodes), so the fit repeats briefly until
  // the user moves the map themselves.
  const tabFit = React.useRef<{ tab: string | null; until: number; userMoved: boolean }>({ tab: null, until: 0, userMoved: false });
  const fitNodeKey = React.useMemo(
    () => canvasNodes.filter((node) => node.type !== 'subagent').map((node) => node.id).sort().join(','),
    [canvasNodes]
  );
  useEffect(() => {
    if (tabFit.current.tab !== activeTabId) tabFit.current = { tab: activeTabId, until: Date.now() + 2500, userMoved: false };
  }, [activeTabId]);
  useEffect(() => {
    const fit = tabFit.current;
    if (!fitNodeKey || is3D || replaying || focusNodeId || fit.userMoved || fit.tab !== activeTabId || Date.now() > fit.until) return;
    const timer = window.setTimeout(() => { void fitView({ padding: 0.2, maxZoom: 1, duration: 250 }); }, 120);
    return () => window.clearTimeout(timer);
  }, [fitNodeKey, activeTabId, is3D, replaying, focusNodeId, fitView]);
  const onMoveStart = useCallback((event: MouseEvent | TouchEvent | null) => {
    if (event) tabFit.current.userMoved = true;
    closeNodeMenu();
  }, [closeNodeMenu]);

  const nodeMenuExtra = React.useMemo(() => {
    if (!nodeMenuTarget || replaying) return null;
    const item = 'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-canvas-border focus-visible:bg-canvas-border focus-visible:outline-none';
    const target = nodeMenuTarget.id;
    if (nodeMenuTarget.kind === 'document') {
      return <div role="group" aria-label="Put in a folder" className="mt-1 border-t border-canvas-border pt-1">
        <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-canvas-muted">Put in a folder</div>
        {docFolders.map((folder) => (
          <button key={folder.id} type="button" role="menuitem" data-node-menu-folder={folder.id} className={item}
            onClick={() => {
              setNodeMenu(null);
              fileDocuments(folder.id, [target]).then(upsertDocFolder)
                .catch((error) => setGraphError(error instanceof Error ? error.message : 'Could not put the document in the folder.'));
            }}>
            <FolderInput size={13} className="text-indigo-300" />
            <span className="truncate">{folder.name}</span>
          </button>
        ))}
        <button type="button" role="menuitem" data-node-menu-new-folder="" className={item}
          onClick={() => { setNodeMenu(null); void createDocFolderNode([target]); }}>
          <FolderPlus size={13} className="text-indigo-300" />
          New folder
        </button>
      </div>;
    }
    if (nodeMenuTarget.kind !== 'session') return null;
    const documents = new Set(tabLinks.flatMap((link) => {
      if (link.link_type === 'boundary') return [];
      const other = link.source_session_id === target ? link.target_session_id : link.target_session_id === target ? link.source_session_id : null;
      return other && documentsById.has(other) ? [other] : [];
    }));
    if (!documents.size) return null;
    const loose = [...documents].filter((id) => !folderOfDocument.has(id)).length;
    return <button type="button" role="menuitem" data-node-menu-gather="" className={`${item} mt-1 border-t border-canvas-border`}
      title="Put this session's Markdown documents in one folder beside it. Its new documents will land there too."
      onClick={() => { setNodeMenu(null); void gatherDocuments(target); }}>
      <FolderInput size={13} className="text-indigo-300" />
      Put its documents in a folder
      <span className="ml-auto text-[10px] text-canvas-muted">{loose ? `${loose} on map` : 'all filed'}</span>
    </button>;
  }, [nodeMenuTarget, replaying, docFolders, tabLinks, documentsById, folderOfDocument, upsertDocFolder, createDocFolderNode, gatherDocuments]);

  const changeNodeLook = useCallback(async (patch: { card_size?: CardSize | null; card_color?: CardColor | null }) => {
    if (!nodeMenuTarget) return;
    if (nodeMenuTarget.kind === 'hub') {
      upsertHub(await updateHub(nodeMenuTarget.id, patch));
      return;
    }
    if (nodeMenuTarget.kind === 'queue') {
      upsertQueue(await updateQueue(nodeMenuTarget.id, patch));
      return;
    }
    if (nodeMenuTarget.kind === 'trigger') {
      upsertTrigger(await updateTrigger(nodeMenuTarget.id, patch));
      return;
    }
    if (nodeMenuTarget.kind === 'database') {
      upsertDatabase(await updateDatabase(nodeMenuTarget.id, patch));
      return;
    }
    if (nodeMenuTarget.kind === 'function') {
      upsertFunction(await updateFunction(nodeMenuTarget.id, patch));
      return;
    }
    if (nodeMenuTarget.kind === 'source') {
      upsertSource(await updateSource(nodeMenuTarget.id, patch));
      return;
    }
    if (nodeMenuTarget.kind === 'todoList') {
      upsertTodoList(await updateTodoList(nodeMenuTarget.id, patch));
      return;
    }
    const result = await updateSession(nodeMenuTarget.id, patch);
    if (!result?.id) throw new Error(result?.error ?? 'Could not save the change.');
    useStore.getState().updateSession(result);
  }, [nodeMenuTarget, upsertHub, upsertQueue, upsertTrigger, upsertDatabase, upsertFunction, upsertSource, upsertTodoList]);

  const toggleFocus = useCallback(() => {
    if (!nodeMenu) return;
    setFocusNodeId((current) => (current === nodeMenu.id ? null : nodeMenu.id));
    setNodeMenu(null);
  }, [nodeMenu]);

  // Bring the focused node and its neighbours into view once, when focus starts.
  React.useEffect(() => {
    if (!focusNodeId) return;
    const ids = [...focusNodeIds(focusNodeId, edges)];
    const frame = requestAnimationFrame(() => {
      void fitView({ nodes: ids.map((id) => ({ id })), padding: 0.35, maxZoom: 1.2, duration: 450 });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusNodeId]);

  // Focus ends with Escape, on another project tab, in 3D, or when the node is gone.
  React.useEffect(() => {
    if (!focusNodeId) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setFocusNodeId(null);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [focusNodeId]);
  React.useEffect(() => {
    if (focusNodeId && (is3D || ![...sessions, ...hubs, ...queues, ...triggers, ...databases, ...functions, ...sources, ...todoLists, ...spaceAgents].some((node) => node.id === focusNodeId))) setFocusNodeId(null);
  }, [focusNodeId, is3D, sessions, hubs, queues, triggers, databases, functions, sources, todoLists, spaceAgents]);
  React.useEffect(() => { setNodeMenu(null); setFocusNodeId(null); }, [activeTabId]);
  React.useEffect(() => { if (is3D || replaying) setNodeMenu(null); }, [is3D, replaying]);

  const focusName = focusNodeId
    ? (hubs.find((hub) => hub.id === focusNodeId)?.name ?? queues.find((queue) => queue.id === focusNodeId)?.name
      ?? triggers.find((trigger) => trigger.id === focusNodeId)?.name ?? databases.find((database) => database.id === focusNodeId)?.name
      ?? functions.find((fn) => fn.id === focusNodeId)?.name ?? sources.find((source) => source.id === focusNodeId)?.name ?? todoLists.find((list) => list.id === focusNodeId)?.name ?? sessions.find((session) => session.id === focusNodeId)?.name ?? '')
    : '';

  // Keyboard/programmatic deletion must reach the server, otherwise the next
  // store sync restores what the user just removed
  const onEdgesDelete = useCallback((deleted: Edge[]) => {
    for (const edge of deleted) {
      if (edge.data?.subagent) continue;
      if (edge.data?.hubMember) {
        const { hubId, sessionId } = edge.data.hubMember as { hubId: string; sessionId: string };
        // React Flow reports the edges of a deleted node before the node itself.
        setTimeout(() => {
          if (deletedHubs.current.has(hubId)) return;
          removeHubMember(hubId, sessionId).catch((error) =>
            setGraphError(error instanceof Error ? error.message : 'Could not remove the member.'));
        }, 0);
        continue;
      }
      if (edge.data?.queueLink) {
        const { queueId, sessionId, role } = edge.data.queueLink as { queueId: string; sessionId: string; role: 'producer' | 'worker' };
        setTimeout(() => {
          if (deletedQueues.current.has(queueId)) return;
          removeQueueLink(queueId, sessionId, role).catch((error) =>
            setGraphError(error instanceof Error ? error.message : 'Could not unlink the queue.'));
        }, 0);
        continue;
      }
      if (edge.data?.databaseLink) {
        const { databaseId, sessionId } = edge.data.databaseLink as { databaseId: string; sessionId: string };
        setTimeout(() => {
          if (deletedDatabases.current.has(databaseId)) return;
          removeDatabaseLink(databaseId, sessionId).catch((error) =>
            setGraphError(error instanceof Error ? error.message : 'Could not unlink the database.'));
        }, 0);
        continue;
      }
      if (edge.data?.functionLink) {
        const { functionId, sessionId } = edge.data.functionLink as { functionId: string; sessionId: string };
        setTimeout(() => {
          if (deletedFunctions.current.has(functionId)) return;
          removeFunctionLink(functionId, sessionId).catch((error) =>
            setGraphError(error instanceof Error ? error.message : 'Could not unlink the function.'));
        }, 0);
        continue;
      }
      if (edge.data?.sourceLink) {
        const { sourceId, sessionId } = edge.data.sourceLink as { sourceId: string; sessionId: string };
        setTimeout(() => {
          if (deletedSources.current.has(sourceId)) return;
          removeSourceLink(sourceId, sessionId).catch((error) =>
            setGraphError(error instanceof Error ? error.message : 'Could not disconnect the source.'));
        }, 0);
        continue;
      }
      if (edge.data?.todoListLink) {
        const { listId, sessionId } = edge.data.todoListLink as { listId: string; sessionId: string };
        setTimeout(() => {
          if (deletedTodoLists.current.has(listId)) return;
          removeTodoListLink(listId, sessionId).catch((error) =>
            setGraphError(error instanceof Error ? error.message : 'Could not disconnect the TODO list.'));
        }, 0);
        continue;
      }
      if (edge.data?.triggerTarget) {
        const { triggerId, targetId } = edge.data.triggerTarget as { triggerId: string; targetId: string };
        setTimeout(() => {
          if (deletedTriggers.current.has(triggerId) || deletedQueues.current.has(targetId)) return;
          removeTriggerTarget(triggerId, targetId).catch((error) =>
            setGraphError(error instanceof Error ? error.message : 'Could not remove the trigger target.'));
        }, 0);
        continue;
      }
      if (edge.data?.messageChannelId) {
        deleteMessageChannel(edge.data.messageChannelId as string).catch((error) =>
          setGraphError(error instanceof Error ? error.message : 'Could not delete the messaging connection.'));
        continue;
      }
      const linkId = (edge.data?.linkId as string) ?? edge.id;
      deleteContextLink(linkId).catch((error) =>
        setGraphError(error instanceof Error ? error.message : 'Could not delete the relationship.'));
    }
  }, []);

  const onNodesDelete = useCallback((deleted: Node[]) => {
    for (const node of deleted) {
      if (node.type === 'subagent') continue;
      // Removing a scheduled agent from the map only takes it off this space; it keeps running as a general agent.
      if (node.type === 'agent') {
        setScheduledAgentSpace(cardAgentId(node), null)
          .then(upsertScheduledAgent)
          .catch((error) => setGraphError(error instanceof Error ? error.message : 'Could not take the agent off this space.'));
        continue;
      }
      if (node.type === 'hub') {
        deletedHubs.current.add(node.id);
        deleteHub(node.id).catch((error) =>
          setGraphError(error instanceof Error ? error.message : 'Could not delete the group chat.'));
        continue;
      }
      if (node.type === 'queue') {
        deletedQueues.current.add(node.id);
        deleteQueue(node.id).catch((error) =>
          setGraphError(error instanceof Error ? error.message : 'Could not delete the queue.'));
        continue;
      }
      if (node.type === 'database') {
        deletedDatabases.current.add(node.id);
        deleteDatabase(node.id).catch((error) =>
          setGraphError(error instanceof Error ? error.message : 'Could not delete the database.'));
        continue;
      }
      if (node.type === 'function') {
        deletedFunctions.current.add(node.id);
        deleteFunction(node.id).catch((error) =>
          setGraphError(error instanceof Error ? error.message : 'Could not delete the function.'));
        continue;
      }
      if (node.type === 'source') {
        deletedSources.current.add(node.id);
        deleteSource(node.id).catch((error) =>
          setGraphError(error instanceof Error ? error.message : 'Could not delete the source.'));
        continue;
      }
      if (node.type === 'todoList') {
        deletedTodoLists.current.add(node.id);
        deleteTodoList(node.id).catch((error) =>
          setGraphError(error instanceof Error ? error.message : 'Could not delete the TODO list.'));
        continue;
      }
      if (node.type === 'trigger') {
        deletedTriggers.current.add(node.id);
        deleteTrigger(node.id).catch((error) =>
          setGraphError(error instanceof Error ? error.message : 'Could not delete the trigger.'));
        continue;
      }
      if (node.type === 'container') deleteContainer(node.id).catch(() => {});
      else {
        const session = node.data?.session as Session | undefined;
        if (!session) {
          setGraphError('Could not identify the deleted session. Refresh the page and try again.');
          continue;
        }
        deleteSessionWithRecovery(session).catch((error) =>
          setGraphError(error instanceof Error ? error.message : 'Could not delete the session.'));
      }
    }
  }, [upsertScheduledAgent]);

  const mapViewToggle = (
    <div role="group" aria-label="Map view" className="pointer-events-auto flex shrink-0 flex-col gap-0.5 shadow-lg backdrop-blur-sm rounded-md border border-canvas-border bg-canvas-surface/90 p-0.5">
      {(['2d', '3d'] as const).map((mode) => (
        <button
          key={mode}
          type="button"
          aria-pressed={mapMode === mode}
          data-map-mode={mode}
          aria-label={mode.toUpperCase()}
          onClick={() => setMapMode(mode)}
          title={mode === '3d' ? '3D: see the map in 3D. Drag to turn it.' : '2D: the flat map, where you can move, connect and delete things.'}
          className={`flex items-center justify-center rounded p-1.5 transition-colors ${
            mapMode === mode ? 'bg-canvas-accent/25 text-indigo-200' : 'text-canvas-muted hover:text-canvas-text'
          }`}
        >
          {mode === '3d' ? <Box size={13} /> : <Square size={13} />}
        </button>
      ))}
    </div>
  );

  return (
    <div
      ref={canvasRef}
      data-screenshot-target="canvas"
      className="flex-1 relative min-w-0"
      onContextMenu={(event) => event.preventDefault()}
    >
      {/* Map controls: two rows that scroll sideways when the screen is narrow */}
      <div className="pointer-events-none absolute left-3 right-3 top-3 z-10 flex flex-col items-start gap-2">
      <div className="flex w-full items-start gap-2">
      {/* Link type selector */}
      {!is3D && <div className={`${OVERLAY_ROW} min-w-0 gap-1 p-1 bg-canvas-surface/90 backdrop-blur-sm rounded-lg border border-canvas-border shadow-lg`}>
        <span className="hidden shrink-0 text-[10px] text-canvas-muted self-center px-2 font-medium uppercase tracking-wider sm:inline">
          Connect as:
        </span>
        {(['full_history', 'summary', 'boundary', 'worktree', 'custom'] as const).map((type) => {
          const colors: Record<ContextLink['link_type'], string> = {
            full_history: 'bg-indigo-500/20 text-indigo-400 border-indigo-500/40',
            summary: 'bg-cyan-500/20 text-cyan-400 border-cyan-500/40',
            boundary: 'bg-red-500/20 text-red-400 border-red-500/40',
            worktree: 'bg-emerald-500/20 text-emerald-400 border-emerald-500/40',
            custom: 'bg-white/10 text-white border-white/50',
          };
          const labels: Record<ContextLink['link_type'], string> = {
            full_history: 'History',
            summary: 'Summary',
            boundary: 'Boundary',
            worktree: 'Worktree',
            custom: customDefinition ? `Custom: ${customDefinition.name}` : 'Custom',
          };
          return (
            <button
              key={type}
              onClick={() => {
                if (type !== 'custom') { setLinkType(type); return; }
                setCustomEditor({
                  kind: 'relationship',
                  initial: customDefinition ?? undefined,
                  onApply: (definition) => { setCustomDefinition(definition); setLinkType('custom'); },
                });
              }}
              title={type === 'custom' ? customDefinition?.definition ?? 'Define or reuse a custom relationship' : labels[type]}
              aria-pressed={linkType === type}
              className={`max-w-48 shrink-0 truncate px-2 py-1 text-[10px] rounded-md font-medium border transition-colors
                ${linkType === type ? colors[type] : 'border-transparent text-canvas-muted hover:text-canvas-text'}`}
            >
              {labels[type]}
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setLinkType('messaging')}
          title="Let two sessions send each other messages. Nothing from either conversation is shared; each message wakes the receiver in the background."
          aria-pressed={linkType === 'messaging'}
          className={`flex shrink-0 items-center gap-1 px-2 py-1 text-[10px] rounded-md font-medium border transition-colors
            ${linkType === 'messaging' ? 'bg-violet-500/20 text-violet-300 border-violet-400/40' : 'border-transparent text-canvas-muted hover:text-canvas-text'}`}
        >
          <Mail size={10} />
          Messaging
        </button>
      </div>}
      {/* Containers, machines and Agent Flow: right end of the same line */}
      <div className="pointer-events-auto ml-auto flex shrink-0 items-start gap-2">
        <ContainerMenu buttonClassName={`${OVERLAY_BUTTON} border-canvas-border bg-canvas-surface/90 py-1.5 text-canvas-muted shadow-lg backdrop-blur-sm hover:text-canvas-text`} />
        <button
          type="button"
          aria-label="Machines"
          onClick={openMachines}
          title="Your other computers, and databases sessions can use"
          className={`${OVERLAY_BUTTON} border-canvas-border bg-canvas-surface/90 py-1.5 text-canvas-muted shadow-lg backdrop-blur-sm hover:text-canvas-text`}
        >
          <Server size={12} />
          <span><span className="hidden md:inline">Machines</span>{machines.length ? ` (${machines.filter((machine) => machine.online).length}/${machines.length})` : ''}</span>
        </button>
        <button
          type="button"
          aria-label="Agent Flow"
          aria-pressed={showFlowPanel}
          onClick={() => setShowFlowPanel(!showFlowPanel)}
          title="Build and run an agent workflow"
          className={`${OVERLAY_BUTTON} py-1.5 shadow-lg ${showFlowPanel ? 'border-orange-400 bg-orange-500/15 text-orange-300' : 'border-canvas-border bg-canvas-surface/90 text-canvas-muted backdrop-blur-sm hover:border-orange-400 hover:text-canvas-text'}`}
        >
          <Workflow size={12} />
          <span className="hidden md:inline">Agent Flow</span>
        </button>
      </div>
      </div>
      {graphError && (
        <div role="alert" className="absolute bottom-3 left-16 z-20 max-w-lg rounded-lg max-sm:left-3 max-sm:right-3 border border-red-400/40 bg-canvas-surface px-3 py-2 text-xs text-red-300">
          {graphError}
          <button type="button" onClick={() => setGraphError(null)} className="ml-3 underline">Dismiss</button>
        </div>
      )}
      <div className={`${OVERLAY_ROW} items-center gap-2`}>
        <button
          type="button"
          aria-label="New group chat"
          onClick={() => void createGroupChat()}
          title="Add a group chat. Connect sessions to it so they can talk, split tasks and agree on decisions."
          className={`${OVERLAY_BUTTON} border-canvas-border bg-canvas-surface text-canvas-muted hover:text-purple-300`}
        >
          <MessagesSquare size={12} />
          <span className="hidden md:inline">Group chat</span>
        </button>
        <button
          type="button"
          aria-label="New agent team"
          onClick={() => setTeamDialogOpen(true)}
          title="Make an agent team in a new project: a lead splits the goal into tasks for teammates with roles."
          className={`${OVERLAY_BUTTON} border-canvas-border bg-canvas-surface text-canvas-muted hover:text-purple-300`}
        >
          <Users size={12} />
          <span className="hidden md:inline">Agent team</span>
        </button>
        <button
          type="button"
          aria-label="New Markdown document"
          onClick={() => setDocumentEditor('new', newNodeSpot())}
          title="Write or import a Markdown document. It lands in the middle of the map."
          className={`${OVERLAY_BUTTON} border-canvas-border bg-canvas-surface text-canvas-muted hover:text-indigo-300`}
        >
          <FilePlus2 size={12} />
          <span className="hidden md:inline">MD</span>
        </button>
        <button
          type="button"
          aria-label="New document folder"
          onClick={() => void createDocFolderNode()}
          title="A folder for Markdown documents, to keep the map tidy. Drag documents onto it. Only the map changes: sharing stays the same."
          className={`${OVERLAY_BUTTON} border-canvas-border bg-canvas-surface text-canvas-muted hover:text-indigo-300`}
        >
          <FolderPlus size={12} />
          <span className="hidden md:inline">Folder</span>
        </button>
        <button
          type="button"
          aria-label="New queue"
          onClick={() => void createQueueNode()}
          title="Add a work queue. Sessions pointing at it add work; sessions it points at take items one by one."
          className={`${OVERLAY_BUTTON} border-canvas-border bg-canvas-surface text-canvas-muted hover:text-teal-300`}
        >
          <ListOrdered size={12} />
          <span className="hidden md:inline">Queue</span>
        </button>
        <button
          type="button"
          aria-label="New TODO list"
          onClick={() => void createTodoListNode()}
          title="Add a TODO list that connected sessions share: they add items, take them and mark them done. Your own To-do list stays separate."
          className={`${OVERLAY_BUTTON} border-canvas-border bg-canvas-surface text-canvas-muted hover:text-lime-300`}
        >
          <ListTodo size={12} />
          <span className="hidden md:inline">TODO</span>
        </button>
        <div className="relative shrink-0">
          <button
            type="button"
            aria-label="New database"
            aria-haspopup={remoteDatabases.length > 0 ? 'menu' : undefined}
            aria-expanded={remoteDatabases.length > 0 ? databaseMenuOpen : undefined}
            onClick={(event) => {
              if (remoteDatabases.length === 0) { void createDatabaseNode(); return; }
              const rect = event.currentTarget.getBoundingClientRect();
              setDatabaseMenuAt((open) => (open ? null : { left: rect.left, top: rect.bottom + 4 }));
            }}
            title="Add a database. Sessions pointing at it can read and write; sessions it points at can only read. Remote databases are defined in Machines."
            className={`${OVERLAY_BUTTON} border-canvas-border bg-canvas-surface text-canvas-muted hover:text-pink-300`}
          >
            <DatabaseIcon size={12} />
            <span className="hidden md:inline">Database</span>
          </button>
          {databaseMenuAt && (
            <div role="menu" aria-label="Database kind" data-database-menu
              style={{ left: databaseMenuAt.left, top: databaseMenuAt.top }}
              className="fixed z-50 w-56 rounded-md border border-canvas-border bg-canvas-surface p-1 shadow-xl">
              <button type="button" role="menuitem" onClick={() => void createDatabaseNode()}
                className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[11px] text-canvas-muted hover:bg-canvas-bg hover:text-canvas-text">
                <DatabaseIcon size={12} className="text-pink-300" /> New SQLite database
              </button>
              <p className="px-2 pb-0.5 pt-1.5 text-[9px] font-semibold uppercase tracking-wide text-canvas-muted">Remote</p>
              {remoteDatabases.map((remote) => (
                <button key={remote.id} type="button" role="menuitem" onClick={() => void createDatabaseNode({ id: remote.id, name: remote.name })}
                  className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[11px] text-canvas-muted hover:bg-canvas-bg hover:text-canvas-text">
                  <Cloud size={12} className="shrink-0 text-sky-300" />
                  <span className="min-w-0 flex-1 truncate">{remote.name}</span>
                  <span className="text-[9px] text-canvas-muted">{remote.engine_label}</span>
                </button>
              ))}
              <button type="button" role="menuitem" onClick={() => { setDatabaseMenuAt(null); openMachines(); }}
                className="mt-0.5 w-full rounded px-2 py-1 text-left text-[10px] text-canvas-muted hover:bg-canvas-bg hover:text-canvas-text">
                Manage remote databases…
              </button>
            </div>
          )}
        </div>
        <button
          type="button"
          aria-label="New function"
          onClick={() => void createFunctionNode()}
          title="Add a deterministic JavaScript function. Sessions pointing at it can call it as a tool."
          className={`${OVERLAY_BUTTON} border-canvas-border bg-canvas-surface text-canvas-muted hover:text-lime-300`}
        >
          <SquareFunction size={12} />
          <span className="hidden md:inline">Function</span>
        </button>
        <div className="relative shrink-0">
          <button
            type="button"
            aria-label="New source"
            aria-haspopup="menu"
            aria-expanded={sourceMenuOpen}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setSourceMenuAt((open) => (open ? null : { left: rect.left, top: rect.bottom + 4 }));
            }}
            title="Add an outside source (web page, repository, API or anything else) and connect sessions to it"
            className={`${OVERLAY_BUTTON} border-canvas-border bg-canvas-surface text-canvas-muted hover:text-emerald-300`}
          >
            <Link2 size={12} />
            <span className="hidden md:inline">Source</span>
          </button>
          {sourceMenuAt && (
            <div role="menu" aria-label="Source type" data-source-menu
              style={{ left: sourceMenuAt.left, top: sourceMenuAt.top }}
              className="fixed z-50 w-64 rounded-md border border-canvas-border bg-canvas-surface p-1 shadow-xl">
              {!sourceDraft ? SOURCE_KINDS.map((option) => (
                <button key={option.kind} type="button" role="menuitem" data-source-kind-option={option.kind}
                  onClick={() => setSourceDraft({ kind: option.kind, url: '' })}
                  className="flex w-full items-start gap-2 rounded px-2 py-1.5 text-left text-[11px] text-canvas-muted hover:bg-canvas-bg hover:text-canvas-text">
                  <SourceIcon kind={option.kind} size={12} className="mt-0.5 shrink-0 text-emerald-300" />
                  <span><span className="block text-canvas-text">{option.label}</span><span className="block text-[10px]">{option.hint}</span></span>
                </button>
              )) : (
                <form className="space-y-1.5 p-1" onSubmit={(event) => { event.preventDefault(); void createSourceNode(sourceDraft.kind, sourceDraft.url); }}>
                  <label className="block text-[10px] text-canvas-muted">
                    {SOURCE_KINDS.find((option) => option.kind === sourceDraft.kind)?.label} link
                    <input autoFocus type="text" inputMode="url" value={sourceDraft.url} data-source-url-input
                      onChange={(event) => setSourceDraft({ ...sourceDraft, url: event.target.value })}
                      placeholder={SOURCE_KINDS.find((option) => option.kind === sourceDraft.kind)?.placeholder}
                      className="mt-1 w-full rounded border border-canvas-border bg-canvas-bg px-2 py-1 text-[11px] text-canvas-text outline-none focus:border-emerald-400" />
                  </label>
                  <div className="flex justify-between gap-1">
                    <button type="button" onClick={() => setSourceDraft(null)}
                      className="rounded px-2 py-1 text-[10px] text-canvas-muted hover:text-canvas-text">Back</button>
                    <button type="submit" disabled={sourceDraft.kind !== 'other' && !sourceDraft.url.trim()}
                      className="rounded bg-emerald-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-emerald-500 disabled:opacity-40">Add source</button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
        <div className="relative shrink-0">
          <button
            type="button"
            aria-label="New trigger"
            aria-haspopup="menu"
            aria-expanded={triggerMenuOpen}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setTriggerMenuAt((open) => (open ? null : { left: rect.left, top: rect.bottom + 4 }));
            }}
            title="Add a trigger that wakes sessions or fills a queue when something happens"
            className={`${OVERLAY_BUTTON} border-canvas-border bg-canvas-surface text-canvas-muted hover:text-orange-300`}
          >
            <Zap size={12} />
            <span className="hidden md:inline">Trigger</span>
          </button>
          {/* Fixed, so the scrolling toolbar row does not clip it. */}
          {triggerMenuAt && (
            <div role="menu" aria-label="Trigger kind" data-trigger-menu
              style={{ left: triggerMenuAt.left, top: triggerMenuAt.top }}
              className="fixed z-50 w-44 rounded-md border border-canvas-border bg-canvas-surface p-1 shadow-xl">
              {(['webhook', 'file', 'github_pr', 'command'] as const).map((kind) => (
                <button key={kind} type="button" role="menuitem" onClick={() => void createTriggerNode(kind)}
                  className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[11px] text-canvas-muted hover:bg-canvas-bg hover:text-canvas-text">
                  <TriggerKindIcon kind={kind} size={12} className="text-orange-300" />
                  {TRIGGER_KIND_LABEL[kind]}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="relative shrink-0">
          <button
            type="button"
            aria-label="Scheduled agents in this space"
            aria-haspopup="menu"
            aria-expanded={agentMenuOpen}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setAgentMenuAt((open) => (open ? null : { left: rect.left, top: rect.bottom + 4 }));
            }}
            title="Bring a scheduled agent into this space, or make a new one for it"
            className={`${OVERLAY_BUTTON} border-canvas-border bg-canvas-surface text-canvas-muted hover:text-yellow-300`}
          >
            <AlarmClock size={12} />
            <span className="hidden md:inline">Agent</span>
          </button>
          {agentMenuAt && (
            <div role="menu" aria-label="Scheduled agent" data-agent-menu
              style={{ left: agentMenuAt.left, top: agentMenuAt.top }}
              className="fixed z-50 max-h-80 w-64 overflow-y-auto rounded-md border border-canvas-border bg-canvas-surface p-1 shadow-xl">
              <button type="button" role="menuitem" onClick={() => { setAgentMenuAt(null); if (activeTabId) newScheduledAgentInTab(activeTabId); }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[11px] text-yellow-200 hover:bg-canvas-bg">
                <AlarmClock size={12} /> New scheduled agent for this space…
              </button>
              <div className="mx-2 my-1 border-t border-canvas-border" />
              {otherAgents.length === 0 ? (
                <p className="px-2 py-1.5 text-[11px] text-canvas-muted">No other scheduled agents to bring here.</p>
              ) : (
                <>
                  <p className="px-2 pb-0.5 pt-1 text-[10px] font-semibold uppercase tracking-wide text-canvas-muted">Bring into this space</p>
                  {otherAgents.map((agent) => (
                    <button key={agent.id} type="button" role="menuitem" onClick={() => void attachAgent(agent)}
                      data-attach-agent={agent.id}
                      className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[11px] text-canvas-muted hover:bg-canvas-bg hover:text-canvas-text">
                      <span className="min-w-0 flex-1 truncate">{agent.name}</span>
                      <span className="shrink-0 rounded-full border border-canvas-border px-1.5 text-[9px]">{agent.tabName ? `from ${agent.tabName}` : 'General'}</span>
                    </button>
                  ))}
                </>
              )}
            </div>
          )}
        </div>
      </div>
      </div>
      {selectedSubagent && (
        <section
          aria-label="Sub-agent activity details"
          className="absolute bottom-16 left-3 z-20 max-h-[60vh] w-80 max-w-[calc(100%-24px)] overflow-y-auto rounded-xl border border-canvas-border bg-canvas-surface p-3 shadow-xl"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold">Sub-agent activity</h2>
            <button type="button" aria-label="Close sub-agent details" onClick={() => setSelectedSubagentId(null)} className="rounded p-1 text-canvas-muted hover:text-canvas-text"><X size={14} /></button>
          </div>
          <p className="mb-2 text-[11px] text-canvas-muted">Observed activity for {selectedSubagent.sessionName}, not an editable session or a new context-sharing link.</p>
          <SubagentGraphDetails node={selectedSubagent.item} />
          <button type="button" className="mt-2 text-xs text-canvas-accent hover:underline" onClick={() => setActiveSession(selectedSubagent.sessionId)}>Open parent session context</button>
        </section>
      )}

      {is3D ? (
        <React.Suspense fallback={<div className="flex h-full items-center justify-center text-xs text-canvas-muted">Loading the 3D map…</div>}>
          <Map3D
            scene={scene}
            sessions={sessions}
            hubs={hubs}
            messaging={messaging}
            activeSessionId={activeSessionId}
            focusRequest={focusRequest}
            viewKey={activeTabId ?? ''}
            onOpen={open3DNode}
            onUnavailable={() => setMapMode('2d')}
            corner={mapViewToggle}
            patrol={patrol}
          />
        </React.Suspense>
      ) : <ReactFlow
        nodes={canvasNodes}
        edges={canvasEdges}
        onNodesChange={handleNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        selectionOnDrag={!panMode}
        selectionMode={SelectionMode.Full}
        panOnDrag={panMode ? true : [1, 2]}
        nodesDraggable={!panMode && !replaying}
        nodesConnectable={!replaying}
        multiSelectionKeyCode={['Meta', 'Control']}
        proOptions={{ hideAttribution: true }}
        deleteKeyCode={contextTimelineSessionId || customEditor || selectedSubagent || replaying ? null : ['Backspace', 'Delete']}
        onBeforeDelete={async ({ nodes: deletingNodes, edges: deletingEdges }) => {
          const count = deletingNodes.length + deletingEdges.length;
          return count <= 1 || window.confirm(`Delete ${count} selected components?`);
        }}
        onNodeDrag={handleNodeDrag}
        onNodeDragStop={handleNodeDragStop}
        onNodeClick={onNodeClick}
        onNodeContextMenu={onNodeContextMenu}
        onPaneClick={() => setSelectedSubagentId(null)}
        onMoveStart={onMoveStart}
        onEdgesDelete={onEdgesDelete}
        onNodesDelete={onNodesDelete}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        minZoom={0.04}
        snapToGrid
        snapGrid={[20, 20]}
        defaultEdgeOptions={{ type: 'context' }}
        className={`bg-canvas-bg ${panMode ? 'cursor-grab active:cursor-grabbing' : ''}`}
      >
        <StarSky />
        <MapSparks2D events={timeline.flightEvents} replayEvents={timeline.replayEvents} clock={timeline.clock} />
        {patrol.visible && <Patrol2D patrol={patrol} />}
        <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="rgb(var(--canvas-border) / 0.25)" />
        {/* Left corner: zoom and Pan map, with 2D/3D and sub-agents beside them */}
        <Panel position="bottom-left" className="flex flex-row items-end gap-2">
          <Controls
            className="!static !m-0 !bg-canvas-surface !border-canvas-border !rounded-lg !shadow-lg [&>button]:!bg-canvas-surface [&>button]:!border-canvas-border [&>button]:!text-canvas-muted [&>button:hover]:!bg-canvas-border [&>button[aria-pressed=true]]:!bg-canvas-accent/25 [&>button[aria-pressed=true]]:!text-canvas-accent"
          >
            <ControlButton
              aria-label="Pan map"
              aria-pressed={panMode}
              onClick={() => setPanMode((enabled) => !enabled)}
              title={panMode ? 'Pan map is on: drag the map to move around. Click to select again.' : 'Pan map: drag the map with the left mouse button'}
            >
              <Hand size={12} style={{ fill: 'none' }} />
            </ControlButton>
          </Controls>
          {mapViewToggle}
          <button
            type="button"
            aria-label="Show sub-agents on graph"
            aria-pressed={showSubagents}
            onClick={() => setShowSubagents((shown) => !shown)}
            title="Observed sub-agent activity. Solid connections show recorded spawning; amber dashed connections mean ancestry is unverified. Select a worker to trace its ancestry."
            className={`${OVERLAY_BUTTON} shadow-lg ${showSubagents ? 'border-canvas-accent bg-canvas-surface text-canvas-accent' : 'border-canvas-border bg-canvas-surface text-canvas-muted hover:text-canvas-text'}`}
          >
            <GitBranch size={12} />
            <span><span className="hidden lg:inline">Sub-agents </span>({activityGraph.nodes.filter((node) => node.item.agent).length})</span>
          </button>
        </Panel>
        <MiniMap
          pannable
          zoomable
          onClick={handleMiniMapClick}
          onNodeClick={handleMiniMapNodeClick}
          ariaLabel="Canvas minimap — click or drag to navigate"
          nodeColor={(node) => (node.type === 'container' ? 'transparent' : node.type === 'hub' ? HUB_COLOR : node.type === 'queue' ? QUEUE_COLOR : node.type === 'database' ? ((node.data as { database?: { kind?: string } })?.database?.kind === 'remote' ? REMOTE_DATABASE_COLOR : DATABASE_COLOR) : node.type === 'function' ? FUNCTION_COLOR : node.type === 'source' ? SOURCE_COLOR : node.type === 'todoList' ? TODO_LIST_COLOR : node.type === 'agent' ? SCHEDULED_AGENT_COLOR : node.type === 'trigger' ? TRIGGER_COLOR : node.type === 'docFolder' ? DOC_FOLDER_COLOR : node.type === 'subagent' ? '#94a3b8' : (node.data as { session?: { machine_id?: string | null } })?.session?.machine_id ? '#0ea5e9' : '#6366f1')}
          nodeStrokeColor={(node) =>
            node.type === 'container'
              ? ((node.data?.container as Container | undefined)?.color ?? '#6366f1')
              : 'transparent'
          }
          nodeStrokeWidth={3}
          maskColor="rgba(13, 17, 23, 0.85)"
          className="!bg-canvas-surface !border-canvas-border !rounded-lg cursor-pointer max-md:!hidden"
        />
      </ReactFlow>}
      {nodeMenuTarget && !is3D && (
        <NodeContextMenu
          target={nodeMenuTarget}
          focused={focusNodeId === nodeMenuTarget.id}
          bounds={{ width: canvasRef.current?.clientWidth ?? window.innerWidth, height: canvasRef.current?.clientHeight ?? window.innerHeight }}
          onFocus={toggleFocus}
          onLook={changeNodeLook}
          onClose={closeNodeMenu}
          extra={nodeMenuExtra}
        />
      )}
      {focusNodeId && !is3D && (
        <div
          role="status"
          data-focus-chip=""
          className="absolute bottom-16 left-1/2 z-30 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-2 rounded-full border border-canvas-accent/60 bg-canvas-surface/95 py-1 pl-3 pr-1 text-xs shadow-lg backdrop-blur-sm"
        >
          <Crosshair size={12} className="shrink-0 text-canvas-accent" />
          <span className="truncate">Focus: <span className="font-semibold">{focusName}</span> and its links</span>
          <button
            type="button"
            onClick={() => setFocusNodeId(null)}
            className="shrink-0 rounded-full border border-canvas-border px-2 py-0.5 text-[11px] text-canvas-muted hover:text-canvas-text"
          >
            Exit focus
          </button>
        </div>
      )}
      {!is3D && (
        <div
          className="pointer-events-none absolute bottom-3 left-1/2 z-20 -translate-x-1/2"
        >
          <Timeline timeline={timeline} view="2d" />
        </div>
      )}
      {activeTabId && (
        <div data-captain-corner="" className={`pointer-events-none absolute left-3 z-30 flex flex-col items-start gap-2 ${is3D ? 'bottom-[196px]' : 'bottom-[176px]'}`}>
          <SpaceLogButton />
          <div className="flex items-end gap-2">
            <CaptainCard tabId={activeTabId} captain={captain} />
            <div className="relative">
              <PatrolButton patrol={patrol} tally={patrolTally} open={patrolOpen} onClick={() => setPatrolOpen((on) => !on)} />
              {patrolOpen && (
                <div className="absolute bottom-0 left-full z-40 ml-2 max-sm:fixed max-sm:bottom-20 max-sm:left-3 max-sm:ml-0">
                  <PatrolPanel
                    patrol={patrol}
                    names={patrolNames}
                    onOpen={(id) => {
                      const node = scene.nodes.find((item) => item.id === id);
                      if (node) open3DNode(node);
                      const card = is3D ? undefined : getInternalNode(id);
                      if (card && !card.hidden) {
                        const { x, y } = card.internals.positionAbsolute;
                        setCenter(x + (card.measured.width ?? 0) / 2, y + (card.measured.height ?? 0) / 2, { zoom: Math.max(getZoom(), 0.7), duration: 400 });
                      }
                    }}
                    onClose={() => setPatrolOpen(false)}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {teamDialogOpen && (
        <TeamDialog
          tabId={activeTabId}
          onCancel={() => setTeamDialogOpen(false)}
          onCreated={async ({ tab, hub }) => {
            setTeamDialogOpen(false);
            try { setTabs(await fetchTabs()); } catch { /* the tab list refreshes on its own */ }
            if (tab.id !== activeTabId) setActiveTab(tab.id);
            upsertHub(hub);
            openHub(hub.id);
            // The team is placed beside what is already on the tab; bring it into view.
            setCenter(hub.position_x + 115, hub.position_y + 40, { zoom: 0.6, duration: 400 });
          }}
        />
      )}
    </div>
  );
}
