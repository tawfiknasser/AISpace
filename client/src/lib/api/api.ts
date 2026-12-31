import type {
  AgentFlow, SessionCli, AgentFlowRunDetail, AgentFlowRunSummary, AnswerReview, ReviewRound, ReviewRun, ReviewSummary, Container, ContextLink,
  CustomDefinition, CustomDefinitionKind, ContextBlocksResponse,
  CustomDefinitionTemplate, MarkdownDocument, FlowNodeRole, FlowTrigger, InstructionSource,
  LinkedContextItem, MemoryEntry, PermissionMode, PluginSource, Injector, Session, Skill, Tab,
  ProjectTemplate, RealtimeState, TabCloseAction, TabCloseResult, TabFolder,
  MessageChannel, MessageChannelDirection, MessageDelivery, SessionMessage, MessageHub, HubPost, SessionChat,
  WorkQueue, Trigger, TriggerKind, TriggerConfig, CardSize, CardColor,
  DatabaseNode, DatabaseSchema, DatabaseQueryResult, FunctionNode, FunctionRunResult, DocFolder, SourceNode, SourceKind, TodoListNode, TodoListItemStatus,
  RemoteDatabase, RemoteEngine, RemoteAuth, RemoteTls,
  CodespaceSummary, Machine, MachinePairing, RemoteAccessStatus, GraphEvent, SessionSkill, SessionUsage,
} from '../../types';
import type {
  DeliveryChannel, DeliverySettingsView, ScheduledAgent, ScheduledAgentDetail, ScheduledAgentDraft,
  ScheduledAgentsOverview, ScheduledRunDetail, ScheduledRunSummary,
} from '../projects/scheduledAgents';
import type { Todo } from '../projects/todos';
import type { PatrolReport, PatrolSettings } from '../graph/patrol';
import type { PromptTemplate } from '../projects/promptTemplates';
import type { Release, ReleasesOverview } from '../projects/releases';
import type { CleanupCandidates, FolderDetails } from '../state/cleanup';
import { controlPlaneFetch as fetch } from './localSecurity';
import { filenameFromDisposition, type ExportChoices, type SpaceFileSummary } from '../projects/spaceTransfer';

const API = '';

async function checkedJson<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

const reviewUrl = (sessionId: string, reviewId = '') =>
  `/api/sessions/${encodeURIComponent(sessionId)}/reviews${reviewId ? `/${encodeURIComponent(reviewId)}` : ''}`;

export async function fetchReviews(sessionId: string, signal?: AbortSignal): Promise<ReviewSummary[]> {
  return checkedJson(await fetch(reviewUrl(sessionId), { cache: 'no-store', signal }));
}

export async function fetchReview(sessionId: string, id: string, signal?: AbortSignal): Promise<AnswerReview> {
  return checkedJson(await fetch(reviewUrl(sessionId, id), { cache: 'no-store', signal }));
}

export async function createReview(sessionId: string): Promise<AnswerReview> {
  return checkedJson(await fetch(reviewUrl(sessionId), { method: 'POST' }));
}

export async function fetchReviewRuns(sessionId: string, reviewId: string, signal?: AbortSignal): Promise<ReviewRun[]> {
  return checkedJson(await fetch(`${reviewUrl(sessionId, reviewId)}/runs`, { cache: 'no-store', signal }));
}

export async function fetchReviewModels(): Promise<string[]> {
  return (await checkedJson<{ models: string[] }>(await fetch('/api/review-models', { cache: 'no-store' }))).models;
}

export interface NewNodeResult { session: Session; link: ContextLink | null }

/** Copy a session's latest answer (or a review revision) into a new connected document node. */
export async function exportToDocument(
  sessionId: string, value: { reviewId?: string; roundId?: string; name?: string } = {}
): Promise<NewNodeResult> {
  return checkedJson(await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/export-document`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  }));
}

/** Start a new session node that receives the full document through a History relationship. */
export async function documentToSession(documentId: string, name?: string): Promise<NewNodeResult> {
  return checkedJson(await fetch(`/api/documents/${encodeURIComponent(documentId)}/new-session`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(name ? { name } : {}),
  }));
}

export interface DocumentResult { document: MarkdownDocument; session: Session }

export async function followDocumentSource(
  id: string, value: { path: string; mode: 'working' | 'remote'; branch?: string }
): Promise<DocumentResult> {
  return checkedJson(await fetch(`/api/documents/${encodeURIComponent(id)}/source`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  }));
}

export async function syncDocumentSource(id: string): Promise<DocumentResult> {
  return checkedJson(await fetch(`/api/documents/${encodeURIComponent(id)}/source/sync`, { method: 'POST' }));
}

export async function unfollowDocumentSource(id: string): Promise<DocumentResult> {
  return checkedJson(await fetch(`/api/documents/${encodeURIComponent(id)}/source`, { method: 'DELETE' }));
}

export async function pickDocumentSourceFile(): Promise<string | null> {
  return (await checkedJson<{ path: string | null }>(await fetch('/api/documents/pick-source', { method: 'POST' }))).path;
}

export async function fetchMarkdownDocument(id: string): Promise<DocumentResult> {
  return checkedJson(await fetch(`/api/documents/${encodeURIComponent(id)}`, { cache: 'no-store' }));
}

export async function createMarkdownDocument(value: { name: string; content: string; tabId?: string; posX?: number; posY?: number }): Promise<DocumentResult> {
  return checkedJson(await fetch('/api/documents', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  }));
}

export async function saveMarkdownDocument(id: string, value: { name: string; content: string; version: number }): Promise<DocumentResult> {
  return checkedJson(await fetch(`/api/documents/${encodeURIComponent(id)}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  }));
}

export async function markdownDocumentFile(id: string, options: { open?: boolean; replace?: boolean }, reload = false): Promise<DocumentResult> {
  return checkedJson(await fetch(`/api/documents/${encodeURIComponent(id)}/file${reload ? '/reload' : ''}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options),
  }));
}

export async function reviewLocalFile(
  sessionId: string, reviewId: string, round: Pick<ReviewRound, 'id' | 'version'>,
  options: { open?: boolean; replace?: boolean } = {}, reload = false
): Promise<AnswerReview> {
  return checkedJson(await fetch(`${reviewUrl(sessionId, reviewId)}/rounds/${encodeURIComponent(round.id)}/file${reload ? '/reload' : ''}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...options, version: round.version }),
  }));
}

export async function applyReviewDocument(
  sessionId: string, reviewId: string, round: Pick<ReviewRound, 'id' | 'version'>, documentVersion: number | null | undefined
): Promise<AnswerReview> {
  return checkedJson(await fetch(`${reviewUrl(sessionId, reviewId)}/rounds/${encodeURIComponent(round.id)}/apply-document`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: round.version, documentVersion }),
  }));
}

type ReviewDraft = Pick<ReviewRound, 'id' | 'version' | 'comments' | 'note'>;

function reviewDraftBody(round: ReviewDraft) {
  return { version: round.version, comments: round.comments.map(({ id, line, text }) => ({ id, line, text })), note: round.note };
}

export async function saveReviewRound(
  sessionId: string, reviewId: string, round: ReviewDraft,
  iterate = false, model?: string
): Promise<AnswerReview> {
  return checkedJson(await fetch(`${reviewUrl(sessionId, reviewId)}/rounds/${encodeURIComponent(round.id)}${iterate ? '/iterate' : ''}`, {
    method: iterate ? 'POST' : 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...reviewDraftBody(round), ...(iterate && model ? { model } : {}) }),
  }));
}

export async function discussReviewComments(sessionId: string, reviewId: string, round: ReviewDraft, model?: string): Promise<AnswerReview> {
  return checkedJson(await fetch(`${reviewUrl(sessionId, reviewId)}/rounds/${encodeURIComponent(round.id)}/discuss`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...reviewDraftBody(round), ...(model ? { model } : {}) }),
  }));
}

export async function updateReviewComment(
  sessionId: string, reviewId: string, round: ReviewDraft, commentId: string,
  change: { text: string } | { resolved: boolean }
): Promise<AnswerReview> {
  return checkedJson(await fetch(`${reviewUrl(sessionId, reviewId)}/rounds/${encodeURIComponent(round.id)}/comments/${encodeURIComponent(commentId)}/${'text' in change ? 'reply' : 'resolve'}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...reviewDraftBody(round), ...change }),
  }));
}

export async function cancelReview(sessionId: string, id: string): Promise<void> {
  await checkedJson(await fetch(`${reviewUrl(sessionId, id)}/cancel`, { method: 'POST' }));
}

export async function downloadReview(sessionId: string, id: string): Promise<void> {
  const res = await fetch(`${reviewUrl(sessionId, id)}/markdown`);
  if (!res.ok) {
    await checkedJson(res);
    return;
  }
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = `answer-review-${id}.md`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function fetchRealtimeSnapshot(signal?: AbortSignal): Promise<{
  type: 'state:snapshot';
  streamId: string;
  revision: number;
  state: RealtimeState;
}> {
  return checkedJson(await fetch(`${API}/api/realtime-snapshot`, {
    cache: 'no-store',
    signal,
  }));
}

export async function fetchCustomDefinitions(signal?: AbortSignal): Promise<CustomDefinitionTemplate[]> {
  return checkedJson(await fetch(`${API}/api/custom-definitions`, { cache: 'no-store', signal }));
}

export async function saveCustomDefinition(kind: CustomDefinitionKind, definition: CustomDefinition): Promise<CustomDefinitionTemplate> {
  return checkedJson(await fetch(`${API}/api/custom-definitions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, ...definition }),
  }));
}

export async function deleteCustomDefinition(id: string): Promise<void> {
  await checkedJson(await fetch(`${API}/api/custom-definitions/${id}`, { method: 'DELETE' }));
}

export async function updateCustomContextLink(id: string, definition: CustomDefinition): Promise<ContextLink> {
  return checkedJson(await fetch(`${API}/api/context-links/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(definition),
  }));
}

export async function fetchTabs(signal?: AbortSignal): Promise<Tab[]> {
  const res = await fetch(`${API}/api/tabs`, { cache: 'no-store', signal });
  return res.json();
}

export async function createTab(name: string, templateId?: string, folderId?: string | null): Promise<Tab> {
  const res = await fetch(`${API}/api/tabs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, ...(templateId ? { templateId } : {}), ...(folderId ? { folderId } : {}) }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

export async function fetchProjectTemplates(signal?: AbortSignal): Promise<ProjectTemplate[]> {
  return checkedJson(await fetch(`${API}/api/project-templates`, { cache: 'no-store', signal }));
}

export async function saveProjectTemplate(tabId: string, name: string): Promise<ProjectTemplate> {
  return checkedJson(await fetch(`${API}/api/project-templates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tabId, name }),
  }));
}

export async function deleteProjectTemplate(id: string): Promise<void> {
  await checkedJson(await fetch(`${API}/api/project-templates/${id}`, { method: 'DELETE' }));
}

export async function copyProject(tabId: string, name: string): Promise<Tab> {
  return checkedJson(await fetch(`${API}/api/tabs/${tabId}/copy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  }));
}

export async function fetchExportChoices(tabId: string, signal?: AbortSignal): Promise<ExportChoices> {
  return checkedJson(await fetch(`${API}/api/tabs/${tabId}/export`, { cache: 'no-store', signal }));
}

/** Build the space file on the server and return it with its file name. */
export async function exportSpaceFile(
  tabId: string,
  request: { exclude: string[]; withData: string[]; brief: boolean }
): Promise<{ blob: Blob; filename: string }> {
  const res = await fetch(`${API}/api/tabs/${tabId}/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!res.ok) await checkedJson(res);
  const text = await res.text();
  return {
    blob: new Blob([text], { type: 'application/json' }),
    filename: filenameFromDisposition(res.headers.get('Content-Disposition'), 'space.aispace.json'),
  };
}

export async function previewSpaceImport(file: unknown): Promise<SpaceFileSummary> {
  return checkedJson(await fetch(`${API}/api/tabs/import/preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(file),
  }));
}

export async function importSpaceFile(file: unknown, options: { name?: string; folderId?: string | null }): Promise<{ id: string; tab: Tab; notes: string[] }> {
  const query = new URLSearchParams();
  if (options.name?.trim()) query.set('name', options.name.trim());
  if (options.folderId) query.set('folderId', options.folderId);
  return checkedJson(await fetch(`${API}/api/tabs/import?${query}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(file),
  }));
}

export type PatternGroup = 'simple' | 'workflow' | 'team';
export type PatternLevel = 'Low' | 'Medium' | 'High';

export interface AgenticPattern {
  id: string;
  name: string;
  group: PatternGroup;
  usesAgentFlow: boolean;
  aka: string[];
  tagline: string;
  how: string;
  whenToUse: string[];
  avoidWhen: string[];
  cost: PatternLevel;
  speed: PatternLevel;
  control: PatternLevel;
  sources: { title: string; url: string }[];
  roles: { name: string; role: string; job: string }[];
  startsWith: string;
  preview: {
    nodes: { id: string; label: string; kind: 'session' | 'hub' | 'team' | 'queue'; x: number; y: number }[];
    edges: { source: string; target: string; kind: 'success' | 'reject' | 'member' | 'lead' | 'producer' | 'worker'; approval?: boolean }[];
  };
}

export async function fetchPatterns(signal?: AbortSignal): Promise<AgenticPattern[]> {
  return checkedJson(await fetch(`${API}/api/patterns`, { signal }));
}

export async function applyPattern(id: string, input: {
  target: 'new' | 'tab'; tabId?: string; name?: string; folderId?: string | null; goal?: string; start?: boolean;
}): Promise<{ id: string; tab: Tab; pattern: string; started: boolean; notes: string[] }> {
  return checkedJson(await fetch(`${API}/api/patterns/${encodeURIComponent(id)}/apply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  }));
}

export async function renameTab(id: string, name: string) {
  const res = await fetch(`${API}/api/tabs/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

export async function updateTabNote(id: string, note: string | null): Promise<Tab> {
  return checkedJson(await fetch(`${API}/api/tabs/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ note }),
  }));
}

export async function fetchTabFolders(signal?: AbortSignal): Promise<TabFolder[]> {
  return checkedJson(await fetch(`${API}/api/tab-folders`, { cache: 'no-store', signal }));
}

export async function createTabFolder(name: string, parentId: string | null = null): Promise<TabFolder> {
  return checkedJson(await fetch(`${API}/api/tab-folders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, parentId }),
  }));
}

export async function updateTabFolder(
  id: string,
  fields: Partial<Pick<TabFolder, 'name' | 'is_collapsed' | 'parent_id'>>
): Promise<TabFolder> {
  return checkedJson(await fetch(`${API}/api/tab-folders/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  }));
}

export async function deleteTabFolder(id: string): Promise<TabFolder[]> {
  return checkedJson(await fetch(`${API}/api/tab-folders/${id}`, { method: 'DELETE' }));
}

export async function reorderTabFolders(folderIds: string[]): Promise<TabFolder[]> {
  return checkedJson(await fetch(`${API}/api/tab-folders/order`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderIds }),
  }));
}

export async function setTabFolder(id: string, folderId: string | null): Promise<Tab> {
  return checkedJson(await fetch(`${API}/api/tabs/${id}/folder`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderId }),
  }));
}

/** Pin a space to the tab bar, or unpin it (it stays in the explorer). */
export async function setTabOpen(id: string, open: boolean): Promise<Tab> {
  return checkedJson(await fetch(`${API}/api/tabs/${id}/open`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ open }),
  }));
}

/** Pin or unpin every space inside a galaxy. Returns the spaces that changed. */
export async function setTabFolderPinned(id: string, pinned: boolean): Promise<Tab[]> {
  const result = await checkedJson<{ tabs: Tab[] }>(await fetch(`${API}/api/tab-folders/${id}/pinned`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pinned }),
  }));
  return result.tabs;
}

export class CloseTabRequestError extends Error {
  code: string | null;
  sessionCount?: number;
  flowCount?: number;
  activeFlowIds?: string[];
  failedSessionIds?: string[];
  stoppedSessionIds?: string[];

  constructor(body: Record<string, unknown>, status: number) {
    super(
      typeof body.detail === 'string'
        ? body.detail
        : typeof body.error === 'string'
          ? body.error
          : `Request failed (${status})`
    );
    this.name = 'CloseTabRequestError';
    this.code = typeof body.code === 'string' ? body.code : null;
    if (typeof body.sessionCount === 'number') this.sessionCount = body.sessionCount;
    if (typeof body.flowCount === 'number') this.flowCount = body.flowCount;
    if (Array.isArray(body.activeFlowIds)) {
      this.activeFlowIds = body.activeFlowIds.filter(
        (id): id is string => typeof id === 'string'
      );
    }
    if (Array.isArray(body.failedSessionIds)) {
      this.failedSessionIds = body.failedSessionIds.filter(
        (id): id is string => typeof id === 'string'
      );
    }
    if (Array.isArray(body.stoppedSessionIds)) {
      this.stoppedSessionIds = body.stoppedSessionIds.filter(
        (id): id is string => typeof id === 'string'
      );
    }
  }
}

export async function closeTab(
  id: string,
  sessionAction?: TabCloseAction
): Promise<TabCloseResult> {
  const res = await fetch(`${API}/api/tabs/${id}`, {
    method: 'DELETE',
    ...(sessionAction
      ? {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionAction }),
        }
      : {}),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new CloseTabRequestError(body, res.status);
  return body;
}

export async function reorderTabs(tabIds: string[]) {
  const res = await fetch(`${API}/api/tabs/order`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tabIds }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

export async function setTabContext(id: string, context: string) {
  const res = await fetch(`${API}/api/tabs/${id}/context`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ context }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

export async function fetchSkills(signal?: AbortSignal) {
  const res = await fetch(`${API}/api/skills`, { cache: 'no-store', signal });
  return res.json();
}

export async function createSkill(fields: { name: string; description?: string; content?: string }) {
  const res = await fetch(`${API}/api/skills`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

export async function updateSkill(id: string, fields: Record<string, any>) {
  const res = await fetch(`${API}/api/skills/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

export async function deleteSkill(id: string) {
  const res = await fetch(`${API}/api/skills/${id}`, { method: 'DELETE' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

export async function fetchRepos(signal?: AbortSignal) {
  const res = await fetch(`${API}/api/repos`, { cache: 'no-store', signal });
  return res.json();
}

export async function addRepo(repoPath: string) {
  const res = await fetch(`${API}/api/repos`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: repoPath }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

export async function deleteRepo(id: string) {
  const res = await fetch(`${API}/api/repos/${id}`, { method: 'DELETE' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

export async function setTabRepos(id: string, repoIds: string[]) {
  const res = await fetch(`${API}/api/tabs/${id}/repos`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repoIds }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

export async function setTabSkills(id: string, skillIds: string[]) {
  const res = await fetch(`${API}/api/tabs/${id}/skills`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ skillIds }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}


export async function fetchContainerSkills(id: string, signal?: AbortSignal): Promise<Skill[]> {
  return checkedJson(await fetch(`${API}/api/containers/${id}/skills`, {
    cache: 'no-store',
    signal,
  }));
}

export async function setContainerSkills(id: string, skillIds: string[]): Promise<Container> {
  return checkedJson(await fetch(`${API}/api/containers/${id}/skills`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ skillIds }),
  }));
}

export async function attachContainerSkill(id: string, skillId: string): Promise<Container> {
  return checkedJson(await fetch(`${API}/api/containers/${id}/skills/${skillId}`, {
    method: 'POST',
  }));
}

export async function detachContainerSkill(id: string, skillId: string): Promise<Container> {
  return checkedJson(await fetch(`${API}/api/containers/${id}/skills/${skillId}`, {
    method: 'DELETE',
  }));
}

export async function setTabAgents(id: string, agentIds: string[]) {
  const res = await fetch(`${API}/api/tabs/${id}/agents`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agentIds }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

export async function moveSessionToTab(sessionId: string, tabId: string) {
  const res = await fetch(`${API}/api/sessions/${sessionId}/tab`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tabId }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

export async function fetchSessions(signal?: AbortSignal): Promise<Session[]> {
  return checkedJson(await fetch(`${API}/api/sessions`, { cache: 'no-store', signal }));
}

export interface CreateSessionRequest {
  name: string;
  posX?: number;
  posY?: number;
  tabId?: string;
  permissionMode: PermissionMode;
  noAskUser: boolean;
  /** Machine the session runs on; omitted or null for this computer. */
  machineId?: string | null;
  /** The coding CLI; omitted means GitHub Copilot CLI. */
  cli?: SessionCli;
}

export async function createSession(request: CreateSessionRequest): Promise<Session> {
  const res = await fetch(`${API}/api/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: request.name,
      posX: request.posX,
      posY: request.posY,
      tabId: request.tabId,
      permission_mode: request.permissionMode,
      no_ask_user: request.noAskUser ? 1 : 0,
      ...(request.machineId ? { machine_id: request.machineId } : {}),
      ...(request.cli ? { cli: request.cli } : {}),
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body as Session;
}

export async function fetchContextBlocks(id: string, signal?: AbortSignal): Promise<ContextBlocksResponse> {
  const res = await fetch(`${API}/api/sessions/${encodeURIComponent(id)}/context-blocks`, { cache: 'no-store', signal });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.detail || body?.error || `Request failed (${res.status})`);
  if (!body || typeof body.linked !== 'boolean' || !Array.isArray(body.blocks)) {
    throw new Error('The server did not return a supported conversation snapshot.');
  }
  return body;
}

export async function fetchInstructionSources(sessionId: string): Promise<InstructionSource[]> {
  return checkedJson(await fetch(`${API}/api/sessions/${sessionId}/instruction-sources`, {
    cache: 'no-store',
  }));
}

export async function openInstructionSource(
  sessionId: string,
  sourceId: string,
  action: 'file' | 'folder'
): Promise<{ ok: true; action: 'file' | 'folder' }> {
  return checkedJson(await fetch(`${API}/api/sessions/${sessionId}/instruction-sources/open`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceId, action }),
  }));
}

export async function forkSession(id: string, maxTurnIndex?: number) {
  const res = await fetch(`${API}/api/sessions/${id}/fork`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(maxTurnIndex === undefined ? {} : { maxTurnIndex }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

/** For a remote session, `prompt` is the first thing Copilot does in the new window. */
export async function openTerminal(id: string, prompt?: string) {
  const res = await fetch(`${API}/api/sessions/${id}/open-terminal`, {
    method: 'POST',
    ...(prompt ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt }) } : {}),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.detail || body.error || `Request failed (${res.status})`), { code: body.code as string | undefined });
  return body;
}

export async function closeRemoteTerminal(id: string) {
  return checkedJson(await fetch(`${API}/api/sessions/${id}/close-remote-terminal`, { method: 'POST' }));
}

export async function openInCopilot(id: string) {
  return checkedJson(await fetch(`${API}/api/sessions/${id}/open-copilot`, {
    method: 'POST',
  }));
}

export async function syncCopilotApp(activeSessionId?: string | null) {
  return checkedJson<{
    available: boolean;
    projects: number;
    chats: number;
    changed: boolean;
    activeManagerSessionId: string | null;
  }>(await fetch(`${API}/api/copilot-app/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(activeSessionId ? { activeSessionId } : {}),
  }));
}

export async function updateSession(id: string, data: Record<string, any>) {
  const res = await fetch(`${API}/api/sessions/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  return res.json();
}

/** Mute or unmute status-change notifications for one session. */
export async function setSessionNotificationsMuted(id: string, muted: boolean): Promise<Session> {
  const res = await fetch(`${API}/api/sessions/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ notifications_muted: muted }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || 'Could not change notifications');
  return body as Session;
}

/** Set the Copilot model (and optionally reasoning effort) a session uses; '' goes back to Copilot's default. */
export async function setSessionModel(id: string, settings: { model?: string; reasoning_effort?: string }): Promise<Session> {
  const res = await fetch(`${API}/api/sessions/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body as Session;
}

export async function updateSessionPermissions(
  id: string,
  permissionMode: string,
  noAskUser: boolean
) {
  const res = await fetch(`${API}/api/sessions/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      permission_mode: permissionMode,
      no_ask_user: noAskUser ? 1 : 0,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

export async function fetchPluginLibrary(signal?: AbortSignal): Promise<PluginSource[]> {
  return checkedJson(await fetch(`${API}/api/plugins`, { cache: 'no-store', signal }));
}

export async function addPluginSource(location: string, ref?: string): Promise<PluginSource> {
  return checkedJson(await fetch(`${API}/api/plugins/sources`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ location, ref: ref || undefined }),
  }));
}

export async function refreshPluginSource(id: string): Promise<PluginSource> {
  return checkedJson(await fetch(`${API}/api/plugins/sources/${encodeURIComponent(id)}/refresh`, {
    method: 'POST',
  }));
}

export async function deletePluginSource(id: string): Promise<void> {
  await checkedJson(await fetch(`${API}/api/plugins/sources/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  }));
}

export async function setSessionPluginAttached(
  sessionId: string,
  sourceId: string,
  name: string,
  attached: boolean
): Promise<Session> {
  return checkedJson(await fetch(`${API}/api/sessions/${sessionId}/plugins`, {
    method: attached ? 'POST' : 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceId, name }),
  }));
}

export async function fetchInjectors(signal?: AbortSignal): Promise<Injector[]> {
  const body = await checkedJson<{ injectors: Injector[] }>(await fetch(`${API}/api/injectors`, { cache: 'no-store', signal }));
  return body.injectors;
}

export async function createInjector(input: { name: string; body: string }): Promise<Injector> {
  return checkedJson(await fetch(`${API}/api/injectors`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  }));
}

export async function updateInjector(id: string, input: { name?: string; body?: string }): Promise<Injector> {
  return checkedJson(await fetch(`${API}/api/injectors/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  }));
}

export async function deleteInjector(id: string): Promise<void> {
  await checkedJson(await fetch(`${API}/api/injectors/${encodeURIComponent(id)}`, { method: 'DELETE' }));
}

type InjectorChoice = { id: string; enabled: boolean };

export async function setSessionInjectors(sessionId: string, injectors: InjectorChoice[]): Promise<Session> {
  return checkedJson(await fetch(`${API}/api/sessions/${encodeURIComponent(sessionId)}/injectors`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ injectors }),
  }));
}

export async function setTabInjectors(tabId: string, injectors: InjectorChoice[]): Promise<Tab> {
  return checkedJson(await fetch(`${API}/api/tabs/${encodeURIComponent(tabId)}/injectors`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ injectors }),
  }));
}

export async function sendSessionInjectors(sessionId: string): Promise<{ messageId: string; detail: string }> {
  return checkedJson(await fetch(`${API}/api/sessions/${encodeURIComponent(sessionId)}/injectors/send`, { method: 'POST' }));
}

export async function fetchSessionSkills(sessionId: string): Promise<SessionSkill[]> {
  return checkedJson(await fetch(`${API}/api/sessions/${sessionId}/skills`));
}

export async function setSessionSkillEnabled(sessionId: string, name: string, enabled: boolean): Promise<SessionSkill[]> {
  return checkedJson(await fetch(`${API}/api/sessions/${sessionId}/skills/${encodeURIComponent(name)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  }));
}

export async function fetchSessionUsage(sessionId: string): Promise<SessionUsage> {
  return checkedJson(await fetch(`${API}/api/sessions/${sessionId}/usage`));
}

export async function fetchPatrolReport(sessionId: string, signal?: AbortSignal): Promise<PatrolReport> {
  return checkedJson(await fetch(`${API}/api/sessions/${encodeURIComponent(sessionId)}/patrol`, { cache: 'no-store', signal }));
}

export async function fetchPatrolSettings(tabId: string, signal?: AbortSignal): Promise<PatrolSettings> {
  return checkedJson(await fetch(`${API}/api/tabs/${encodeURIComponent(tabId)}/patrol-settings`, { cache: 'no-store', signal }));
}

export async function savePatrolSettings(tabId: string, settings: PatrolSettings): Promise<PatrolSettings> {
  return checkedJson(await fetch(`${API}/api/tabs/${encodeURIComponent(tabId)}/patrol-settings`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings),
  }));
}

export async function fetchGraphEvents(): Promise<GraphEvent[]> {
  return checkedJson(await fetch(`${API}/api/graph-events`));
}

export async function deleteSession(id: string) {
  await checkedJson(await fetch(`${API}/api/sessions/${id}`, { method: 'DELETE' }));
}

export async function fetchCleanupCandidates(days: number, signal?: AbortSignal): Promise<CleanupCandidates> {
  return checkedJson(await fetch(`${API}/api/maintenance/cleanup?days=${encodeURIComponent(days)}`, { cache: 'no-store', signal }));
}

export async function fetchCleanupDetails(folders: string[], signal?: AbortSignal): Promise<FolderDetails[]> {
  const body = await checkedJson<{ folders: FolderDetails[] }>(await fetch(`${API}/api/maintenance/cleanup/details`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folders }),
    signal,
  }));
  return body.folders;
}

export interface CleanupPrepared {
  backupPath: string | null;
  tabIds: string[];
  sessionIds: string[];
  folders: string[];
  skipped: { kind: 'session' | 'tab' | 'folder'; id: string; reason: string }[];
}

/** Re-checks the picked items on the server and backs up the database. */
export async function prepareCleanup(selection: {
  days: number; tabIds: string[]; sessionIds: string[]; folders: string[];
}): Promise<CleanupPrepared> {
  return checkedJson(await fetch(`${API}/api/maintenance/cleanup/prepare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(selection),
  }));
}

export async function deleteLeftoverFolders(folders: string[]): Promise<{ deleted: string[]; skipped: CleanupPrepared['skipped'] }> {
  return checkedJson(await fetch(`${API}/api/maintenance/cleanup/folders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folders }),
  }));
}

export async function fetchAgents(signal?: AbortSignal) {
  const res = await fetch(`${API}/api/agents`, { cache: 'no-store', signal });
  return res.json();
}

export async function createAgent(fields: {
  name: string;
  description?: string;
  color?: string;
  persona?: string;
  focus?: string;
  style?: string;
}) {
  const res = await fetch(`${API}/api/agents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

export async function updateAgent(id: string, fields: Record<string, any>) {
  const res = await fetch(`${API}/api/agents/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

export async function mergeAgents(agentIds: string[], name?: string) {
  const res = await fetch(`${API}/api/agents/merge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agentIds, name }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

export async function deleteAgent(id: string) {
  const res = await fetch(`${API}/api/agents/${id}`, { method: 'DELETE' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

export async function assignAgent(sessionId: string, agentId: string, role = 'primary') {
  const res = await fetch(`${API}/api/sessions/${sessionId}/agents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agentId, role }),
  });
  return res.json();
}

export async function unassignAgent(sessionId: string, agentId: string) {
  await fetch(`${API}/api/sessions/${sessionId}/agents/${agentId}`, { method: 'DELETE' });
}

export async function fetchContextLinks(signal?: AbortSignal) {
  const res = await fetch(`${API}/api/context-links`, { cache: 'no-store', signal });
  return res.json();
}

export async function createContextLink(
  sourceSessionId: string,
  targetSessionId: string,
  linkType: ContextLink['link_type'] = 'full_history',
  customDefinition?: CustomDefinition
): Promise<ContextLink> {
  const res = await fetch(`${API}/api/context-links`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceSessionId, targetSessionId, linkType, customDefinition }),
  });
  return checkedJson(res);
}

export async function deleteContextLink(id: string) {
  await checkedJson(await fetch(`${API}/api/context-links/${id}`, { method: 'DELETE' }));
}

export async function fetchCopilotSessions(signal?: AbortSignal): Promise<Array<{
  id: string;
  summary: string | null;
  created_at: string;
}>> {
  const res = await fetch(`${API}/api/copilot-sessions`, {
    cache: 'no-store',
    signal,
  });
  return checkedJson(res);
}

export async function fetchCopilotSessionSummary(id: string) {
  const res = await fetch(`${API}/api/copilot-sessions/${id}/summary`, { cache: 'no-store' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body as { summary: string };
}

export async function linkCopilotSession(sessionId: string, copilotSessionId: string | null) {
  const res = await fetch(`${API}/api/sessions/${sessionId}/copilot-link`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ copilotSessionId }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  }
  return body;
}

export async function fetchLinkedContext(sessionId: string): Promise<LinkedContextItem[]> {
  const res = await fetch(`${API}/api/sessions/${sessionId}/linked-context`, {
    cache: 'no-store',
  });
  return checkedJson(res);
}

export async function fetchSubagents(sessionId: string) {
  const res = await fetch(`${API}/api/sessions/${sessionId}/subagents`, { cache: 'no-store' });
  return res.json();
}

export async function setAllowedSubagents(sessionId: string, agentTypes: string[]) {
  const res = await fetch(`${API}/api/sessions/${sessionId}/allowed-subagents`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agentTypes }),
  });
  return res.json();
}

export async function fetchAgentFlows(tabId?: string, signal?: AbortSignal): Promise<AgentFlow[]> {
  const query = tabId ? `?tabId=${encodeURIComponent(tabId)}` : '';
  return checkedJson(await fetch(`${API}/api/agent-flows${query}`, {
    cache: 'no-store',
    signal,
  }));
}

export async function fetchAgentFlowRuns(
  flowId: string,
  limit = 25,
  signal?: AbortSignal
): Promise<AgentFlowRunSummary[]> {
  return checkedJson(await fetch(
    `${API}/api/agent-flows/${encodeURIComponent(flowId)}/runs?limit=${limit}`,
    { cache: 'no-store', headers: { Accept: 'application/json' }, signal }
  ));
}

export async function fetchAgentFlowRun(
  flowId: string,
  runId: string,
  signal?: AbortSignal
): Promise<AgentFlowRunDetail> {
  return checkedJson(await fetch(
    `${API}/api/agent-flows/${encodeURIComponent(flowId)}/runs/${encodeURIComponent(runId)}`,
    { cache: 'no-store', headers: { Accept: 'application/json' }, signal }
  ));
}

export async function createAgentFlow(tabId: string, name: string, goal: string): Promise<AgentFlow> {
  return checkedJson(await fetch(`${API}/api/agent-flows`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tabId, name, goal }),
  }));
}

export async function deleteAgentFlow(id: string): Promise<void> {
  await checkedJson(await fetch(`${API}/api/agent-flows/${id}`, { method: 'DELETE' }));
}

export async function addAgentFlowNode(
  flowId: string,
  input: {
    sessionId: string;
    name: string;
    role: FlowNodeRole;
    instructions: string;
    approvalRequired: boolean;
    maxRetries: number;
  }
) {
  return checkedJson(await fetch(`${API}/api/agent-flows/${flowId}/nodes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  }));
}

export async function deleteAgentFlowNode(flowId: string, nodeId: string): Promise<void> {
  await checkedJson(await fetch(`${API}/api/agent-flows/${flowId}/nodes/${nodeId}`, {
    method: 'DELETE',
  }));
}

export async function addAgentFlowEdge(
  flowId: string,
  sourceNodeId: string,
  targetNodeId: string,
  trigger: FlowTrigger
) {
  return checkedJson(await fetch(`${API}/api/agent-flows/${flowId}/edges`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceNodeId, targetNodeId, trigger }),
  }));
}

export async function deleteAgentFlowEdge(flowId: string, edgeId: string): Promise<void> {
  await checkedJson(await fetch(`${API}/api/agent-flows/${flowId}/edges/${edgeId}`, {
    method: 'DELETE',
  }));
}

export async function startAgentFlow(flowId: string, goal?: string): Promise<AgentFlow> {
  return checkedJson(await fetch(`${API}/api/agent-flows/${flowId}/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ goal }),
  }));
}

export async function pauseAgentFlow(flowId: string, paused: boolean): Promise<AgentFlow> {
  return checkedJson(await fetch(`${API}/api/agent-flows/${flowId}/${paused ? 'pause' : 'resume'}`, {
    method: 'POST',
  }));
}

export async function decideAgentFlowNode(
  flowId: string,
  nodeId: string,
  approved: boolean
): Promise<AgentFlow> {
  return checkedJson(await fetch(`${API}/api/agent-flows/${flowId}/nodes/${nodeId}/approval`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ approved }),
  }));
}

export async function retryAgentFlowNode(flowId: string, nodeId: string): Promise<AgentFlow> {
  return checkedJson(await fetch(`${API}/api/agent-flows/${flowId}/nodes/${nodeId}/retry`, {
    method: 'POST',
  }));
}

export async function fetchContainers(signal?: AbortSignal) {
  const res = await fetch(`${API}/api/containers`, { cache: 'no-store', signal });
  return res.json();
}

export async function createContainer(
  name: string,
  kind: Container['kind'] = 'context',
  tabId?: string,
  customDefinition?: string,
  spot?: { posX: number; posY: number }
): Promise<Container> {
  const res = await fetch(`${API}/api/containers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, kind, tabId, customDefinition, ...(spot ?? {}) }),
  });
  return checkedJson(res);
}

export async function updateContainer(id: string, data: Record<string, any>) {
  const res = await fetch(`${API}/api/containers/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  return checkedJson<Container>(res);
}

export async function deleteContainer(id: string) {
  await fetch(`${API}/api/containers/${id}`, { method: 'DELETE' });
}

export async function setSessionContainer(sessionId: string, containerId: string | null) {
  const res = await fetch(`${API}/api/sessions/${sessionId}/container`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ containerId }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

export async function fetchMemory(containerId: string, signal?: AbortSignal): Promise<MemoryEntry[]> {
  return checkedJson(await fetch(`${API}/api/containers/${containerId}/memory`, {
    cache: 'no-store',
    signal,
  }));
}

export async function setMemoryEntry(containerId: string, key: string, value: string) {
  return checkedJson(await fetch(`${API}/api/containers/${containerId}/memory/${encodeURIComponent(key)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ value }),
  }));
}

export async function deleteMemoryEntry(containerId: string, key: string) {
  await checkedJson(await fetch(`${API}/api/containers/${containerId}/memory/${encodeURIComponent(key)}`, {
    method: 'DELETE',
  }));
}

// Scheduled agents
const scheduledUrl = (suffix = '') => `${API}/api/scheduled-agents${suffix}`;
const jsonBody = (method: string, value: unknown): RequestInit => ({
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
});

export async function fetchScheduledAgents(signal?: AbortSignal): Promise<ScheduledAgentsOverview> {
  return checkedJson(await fetch(scheduledUrl(), { cache: 'no-store', signal }));
}

export async function fetchScheduledUnread(signal?: AbortSignal): Promise<number> {
  return (await checkedJson<{ unread: number }>(await fetch(scheduledUrl('/unread'), { cache: 'no-store', signal }))).unread;
}

export async function fetchScheduledAgent(id: string, signal?: AbortSignal): Promise<ScheduledAgentDetail> {
  return checkedJson(await fetch(scheduledUrl(`/${encodeURIComponent(id)}`), { cache: 'no-store', signal }));
}

export async function createScheduledAgent(draft: ScheduledAgentDraft): Promise<ScheduledAgent> {
  return checkedJson(await fetch(scheduledUrl(), jsonBody('POST', draft)));
}

export async function updateScheduledAgent(id: string, draft: ScheduledAgentDraft): Promise<ScheduledAgent> {
  return checkedJson(await fetch(scheduledUrl(`/${encodeURIComponent(id)}`), jsonBody('PUT', draft)));
}

export async function setScheduledAgentEnabled(id: string, enabled: boolean): Promise<ScheduledAgent> {
  return checkedJson(await fetch(scheduledUrl(`/${encodeURIComponent(id)}/enabled`), jsonBody('POST', { enabled })));
}

export async function deleteScheduledAgent(id: string): Promise<void> {
  const res = await fetch(scheduledUrl(`/${encodeURIComponent(id)}`), { method: 'DELETE' });
  if (!res.ok) await checkedJson(res);
}

/** Put an agent in a space (it shows on that map) or make it general again with tabId null. */
export async function setScheduledAgentSpace(id: string, tabId: string | null, position?: { posX: number; posY: number }): Promise<ScheduledAgent> {
  return checkedJson(await fetch(scheduledUrl(`/${encodeURIComponent(id)}/space`), jsonBody('PUT', { tabId, ...position })));
}

export async function moveScheduledAgentNode(id: string, posX: number, posY: number): Promise<ScheduledAgent> {
  return checkedJson(await fetch(scheduledUrl(`/${encodeURIComponent(id)}/position`), jsonBody('PUT', { posX, posY })));
}

export async function runScheduledAgent(id: string): Promise<ScheduledRunSummary> {
  return checkedJson(await fetch(scheduledUrl(`/${encodeURIComponent(id)}/run`), { method: 'POST' }));
}

export async function stopScheduledAgent(id: string): Promise<void> {
  await checkedJson(await fetch(scheduledUrl(`/${encodeURIComponent(id)}/stop`), { method: 'POST' }));
}

export async function fetchScheduledRun(runId: string, signal?: AbortSignal): Promise<ScheduledRunDetail> {
  return checkedJson(await fetch(scheduledUrl(`/runs/${encodeURIComponent(runId)}`), { cache: 'no-store', signal }));
}

/** Ask the agent to continue a run in the same conversation; starts a new run. */
export async function continueScheduledRun(runId: string, prompt: string): Promise<ScheduledRunSummary> {
  return checkedJson(await fetch(scheduledUrl(`/runs/${encodeURIComponent(runId)}/continue`), jsonBody('POST', { prompt })));
}

/** Create (or find) the canvas session that continues this run's conversation. */
export async function openScheduledRunAsSession(runId: string, tabId: string | null): Promise<{ session: Session; created: boolean }> {
  return checkedJson(await fetch(scheduledUrl(`/runs/${encodeURIComponent(runId)}/open-session`), jsonBody('POST', { tabId })));
}

export async function deleteScheduledRun(runId: string): Promise<void> {
  const res = await fetch(scheduledUrl(`/runs/${encodeURIComponent(runId)}`), { method: 'DELETE' });
  if (!res.ok) await checkedJson(res);
}

export async function fetchScheduledInbox(signal?: AbortSignal): Promise<{ items: ScheduledRunSummary[]; unread: number }> {
  return checkedJson(await fetch(scheduledUrl('/inbox?limit=100'), { cache: 'no-store', signal }));
}

export async function markScheduledRead(value: { runIds?: string[]; all?: boolean }): Promise<number> {
  return (await checkedJson<{ unread: number }>(await fetch(scheduledUrl('/inbox/read'), jsonBody('POST', value)))).unread;
}

export async function saveScheduledSettings(value: { teamsWebhookUrl?: string; emailWebhookUrl?: string }): Promise<DeliverySettingsView> {
  return checkedJson(await fetch(scheduledUrl('/settings'), jsonBody('PUT', value)));
}

export async function testScheduledChannel(channel: DeliveryChannel): Promise<void> {
  await checkedJson(await fetch(scheduledUrl('/settings/test'), jsonBody('POST', { channel })));
}

// --- Captain ---
const captainUrl = (tabId: string, suffix = '') => `${API}/api/tabs/${encodeURIComponent(tabId)}/captain${suffix}`;

export async function ensureCaptain(tabId: string): Promise<Session> {
  return (await checkedJson<{ session: Session }>(await fetch(captainUrl(tabId), jsonBody('POST', {})))).session;
}

export interface CaptainTurn {
  id: string;
  question: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  answer: string | null;
  error: string | null;
  /** What the captain did while answering, e.g. "find_sessions: release". */
  steps: string[];
  created_at: string;
  completed_at: string | null;
}

export async function fetchCaptain(tabId: string, signal?: AbortSignal): Promise<{ session: Session | null; turns: CaptainTurn[] }> {
  return checkedJson(await fetch(captainUrl(tabId), { cache: 'no-store', signal }));
}

/** The captain answers in its panel; poll fetchCaptain until the turn is done. */
export async function askCaptain(tabId: string, question: string): Promise<{ session: Session; turn: CaptainTurn }> {
  return checkedJson(await fetch(captainUrl(tabId, '/ask'), jsonBody('POST', { question })));
}

export async function stopCaptain(tabId: string): Promise<void> {
  await checkedJson(await fetch(captainUrl(tabId, '/stop'), jsonBody('POST', {})));
}

export async function clearCaptain(tabId: string): Promise<void> {
  await checkedJson(await fetch(captainUrl(tabId, '/turns'), jsonBody('DELETE', {})));
}

// --- To-do list ---
const todoUrl = (suffix = '') => `${API}/api/todos${suffix}`;

export async function fetchTodos(signal?: AbortSignal): Promise<Todo[]> {
  return (await checkedJson<{ todos: Todo[] }>(await fetch(todoUrl(), { cache: 'no-store', signal }))).todos;
}

export async function createTodo(value: Record<string, unknown>): Promise<Todo> {
  return checkedJson(await fetch(todoUrl(), jsonBody('POST', value)));
}

export async function updateTodo(id: string, value: Record<string, unknown>): Promise<Todo> {
  return checkedJson(await fetch(todoUrl(`/${encodeURIComponent(id)}`), jsonBody('PATCH', value)));
}

export async function deleteTodo(id: string): Promise<void> {
  const res = await fetch(todoUrl(`/${encodeURIComponent(id)}`), { method: 'DELETE' });
  if (!res.ok) await checkedJson(res);
}

/** Remove every done to-do. */
export async function clearDoneTodos(): Promise<number> {
  return (await checkedJson<{ removed: number }>(await fetch(todoUrl('/clear-done'), { method: 'POST' }))).removed;
}

/** Do the to-do's work now (start or follow up its session, or remind). */
export async function runTodo(id: string): Promise<Todo> {
  return checkedJson(await fetch(todoUrl(`/${encodeURIComponent(id)}/run`), { method: 'POST' }));
}

// --- Prompt templates ---
const promptTemplateUrl = (suffix = '') => `${API}/api/prompt-templates${suffix}`;

export async function fetchPromptTemplates(): Promise<PromptTemplate[]> {
  return (await checkedJson<{ templates: PromptTemplate[] }>(await fetch(promptTemplateUrl(), { cache: 'no-store' }))).templates;
}

export async function createPromptTemplate(value: { name: string; body: string }): Promise<PromptTemplate> {
  return checkedJson(await fetch(promptTemplateUrl(), jsonBody('POST', value)));
}

export async function updatePromptTemplate(id: string, value: { name?: string; body?: string }): Promise<PromptTemplate> {
  return checkedJson(await fetch(promptTemplateUrl(`/${encodeURIComponent(id)}`), jsonBody('PATCH', value)));
}

export async function deletePromptTemplate(id: string): Promise<void> {
  const res = await fetch(promptTemplateUrl(`/${encodeURIComponent(id)}`), { method: 'DELETE' });
  if (!res.ok) await checkedJson(res);
}

export async function markPromptTemplateUsed(id: string): Promise<void> {
  await fetch(promptTemplateUrl(`/${encodeURIComponent(id)}/use`), { method: 'POST' }).catch(() => undefined);
}

// --- Session messaging ---

const messagingJson = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
});

export async function createMessageChannel(
  sourceSessionId: string,
  targetSessionId: string,
  direction: MessageChannelDirection = 'two_way'
): Promise<MessageChannel> {
  return checkedJson(await fetch(`${API}/api/messaging/channels`,
    messagingJson('POST', { sourceSessionId, targetSessionId, direction })));
}

export async function updateMessageChannel(
  id: string,
  patch: { paused?: boolean; direction?: MessageChannelDirection }
): Promise<MessageChannel> {
  return checkedJson(await fetch(`${API}/api/messaging/channels/${encodeURIComponent(id)}`, messagingJson('PATCH', patch)));
}

export async function deleteMessageChannel(id: string): Promise<void> {
  await checkedJson(await fetch(`${API}/api/messaging/channels/${encodeURIComponent(id)}`, messagingJson('DELETE')));
}

const chatUrl = (sessionId: string, action = '') =>
  `${API}/api/sessions/${encodeURIComponent(sessionId)}/chat${action}`;

export async function fetchSessionChat(sessionId: string, signal?: AbortSignal): Promise<SessionChat> {
  return checkedJson(await fetch(chatUrl(sessionId), { cache: 'no-store', signal }));
}

export async function sendSessionChat(sessionId: string, prompt: string): Promise<{ route: 'background' | 'terminal'; turn?: { id: string } }> {
  return checkedJson(await fetch(chatUrl(sessionId), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt }),
  }));
}

export async function stopSessionChat(sessionId: string): Promise<{ stopped: boolean }> {
  return checkedJson(await fetch(chatUrl(sessionId, '/stop'), { method: 'POST' }));
}

export async function sendUserMessage(to: string, body: string): Promise<SessionMessage> {
  return checkedJson(await fetch(`${API}/api/messaging/messages`, messagingJson('POST', { to, body })));
}

export async function fetchSessionMessage(id: string): Promise<SessionMessage> {
  return checkedJson(await fetch(`${API}/api/messaging/messages/${encodeURIComponent(id)}`));
}

export async function editSessionMessage(id: string, body: string): Promise<SessionMessage> {
  return checkedJson(await fetch(`${API}/api/messaging/messages/${encodeURIComponent(id)}`, messagingJson('PATCH', { body })));
}

export async function deleteSessionMessage(id: string): Promise<void> {
  await checkedJson(await fetch(`${API}/api/messaging/messages/${encodeURIComponent(id)}`, messagingJson('DELETE')));
}

export async function retrySessionMessage(id: string): Promise<SessionMessage> {
  return checkedJson(await fetch(`${API}/api/messaging/messages/${encodeURIComponent(id)}/retry`, messagingJson('POST')));
}

export async function markUserInboxRead(ids: string[]): Promise<void> {
  await checkedJson(await fetch(`${API}/api/messaging/inbox/read`, messagingJson('POST', { ids })));
}

export async function fetchMessageDelivery(id: string): Promise<MessageDelivery> {
  return checkedJson(await fetch(`${API}/api/messaging/deliveries/${encodeURIComponent(id)}`));
}

export async function cancelMessageDelivery(id: string): Promise<void> {
  await checkedJson(await fetch(`${API}/api/messaging/deliveries/${encodeURIComponent(id)}/cancel`, messagingJson('POST')));
}

// --- Queue nodes ---

const queueUrl = (id: string, rest = '') => `${API}/api/queues/${encodeURIComponent(id)}${rest}`;

export async function createQueue(input: { name: string; description?: string; tabId: string | null; posX: number; posY: number }): Promise<WorkQueue> {
  return checkedJson(await fetch(`${API}/api/queues`, messagingJson('POST', { ...input, tabId: input.tabId ?? undefined })));
}

export type QueuePatch = {
  name?: string; description?: string; posX?: number; posY?: number; paused?: boolean; autoWake?: boolean;
  leaseMinutes?: number; maxAttempts?: number; card_size?: CardSize | null; card_color?: CardColor | null;
};

export async function updateQueue(id: string, patch: QueuePatch): Promise<WorkQueue> {
  return checkedJson(await fetch(queueUrl(id), messagingJson('PATCH', patch)));
}

export async function deleteQueue(id: string): Promise<void> {
  await checkedJson(await fetch(queueUrl(id), messagingJson('DELETE')));
}

export async function addQueueLink(id: string, sessionId: string, role: 'producer' | 'worker'): Promise<WorkQueue> {
  return checkedJson(await fetch(queueUrl(id, '/links'), messagingJson('POST', { sessionId, role })));
}

export async function removeQueueLink(id: string, sessionId: string, role: 'producer' | 'worker'): Promise<WorkQueue> {
  return checkedJson(await fetch(queueUrl(id, `/links/${encodeURIComponent(sessionId)}/${role}`), messagingJson('DELETE')));
}

/** Adds one item per non-empty line. */
export async function addQueueItems(id: string, lines: string): Promise<WorkQueue> {
  return checkedJson(await fetch(queueUrl(id, '/items'), messagingJson('POST', { lines })));
}

export async function addQueueItem(id: string, title: string, body: string): Promise<WorkQueue> {
  return checkedJson(await fetch(queueUrl(id, '/items'), messagingJson('POST', { title, body })));
}

export async function retryQueueItem(id: string, itemId: string): Promise<WorkQueue> {
  return checkedJson(await fetch(queueUrl(id, `/items/${encodeURIComponent(itemId)}/retry`), messagingJson('POST')));
}

export async function deleteQueueItem(id: string, itemId: string): Promise<WorkQueue> {
  return checkedJson(await fetch(queueUrl(id, `/items/${encodeURIComponent(itemId)}`), messagingJson('DELETE')));
}

export async function clearQueueItems(id: string, status: 'finished' | 'waiting'): Promise<{ removed: number; queue: WorkQueue }> {
  return checkedJson(await fetch(queueUrl(id, '/clear'), messagingJson('POST', { status })));
}

// --- Database nodes ---

const databaseUrl = (id: string, rest = '') => `${API}/api/databases/${encodeURIComponent(id)}${rest}`;

export async function createDatabase(input: { name: string; description?: string; tabId: string | null; posX: number; posY: number; remoteId?: string }): Promise<DatabaseNode> {
  return checkedJson(await fetch(`${API}/api/databases`, messagingJson('POST', { ...input, tabId: input.tabId ?? undefined })));
}

export type DatabasePatch = {
  name?: string; description?: string; posX?: number; posY?: number; card_size?: CardSize | null; card_color?: CardColor | null;
  /** Remote nodes only: which connection from Machines to use. */
  remoteId?: string | null;
};

export async function updateDatabase(id: string, patch: DatabasePatch): Promise<DatabaseNode> {
  return checkedJson(await fetch(databaseUrl(id), messagingJson('PATCH', patch)));
}

export async function deleteDatabase(id: string): Promise<void> {
  await checkedJson(await fetch(databaseUrl(id), messagingJson('DELETE')));
}

export async function setDatabaseLink(id: string, sessionId: string, access: 'read' | 'write'): Promise<DatabaseNode> {
  return checkedJson(await fetch(databaseUrl(id, '/links'), messagingJson('POST', { sessionId, access })));
}

export async function removeDatabaseLink(id: string, sessionId: string): Promise<DatabaseNode> {
  return checkedJson(await fetch(databaseUrl(id, `/links/${encodeURIComponent(sessionId)}`), messagingJson('DELETE')));
}

export async function fetchDatabaseSchema(id: string): Promise<DatabaseSchema> {
  return checkedJson(await fetch(databaseUrl(id, '/schema')));
}

export async function runDatabaseQuery(id: string, sql: string, maxRows?: number): Promise<DatabaseQueryResult> {
  return checkedJson(await fetch(databaseUrl(id, '/query'), messagingJson('POST', { sql, ...(maxRows ? { maxRows } : {}) })));
}

// --- Remote database connections (Machines) ---

export type RemoteDatabaseInput = {
  name?: string; engine?: RemoteEngine; host?: string; port?: number | null; database?: string; username?: string;
  auth?: RemoteAuth; password?: string; envVar?: string; tls?: RemoteTls; readOnly?: boolean;
};

const remoteDatabaseUrl = (id: string, rest = '') => `${API}/api/remote-databases/${encodeURIComponent(id)}${rest}`;

export async function createRemoteDatabase(input: RemoteDatabaseInput): Promise<RemoteDatabase> {
  return checkedJson(await fetch(`${API}/api/remote-databases`, messagingJson('POST', input)));
}

export async function updateRemoteDatabase(id: string, patch: RemoteDatabaseInput): Promise<RemoteDatabase> {
  return checkedJson(await fetch(remoteDatabaseUrl(id), messagingJson('PATCH', patch)));
}

export async function deleteRemoteDatabase(id: string): Promise<void> {
  await checkedJson(await fetch(remoteDatabaseUrl(id), messagingJson('DELETE')));
}

export async function checkRemoteDatabase(id: string): Promise<RemoteDatabase & { check: { ok: boolean; message: string; ms: number | null } }> {
  return checkedJson(await fetch(remoteDatabaseUrl(id, '/check'), messagingJson('POST')));
}

export function databaseDownloadUrl(id: string): string {
  return databaseUrl(id, '/download');
}

// --- Function nodes ---

const functionUrl = (id: string, rest = '') => `${API}/api/functions/${encodeURIComponent(id)}${rest}`;

export async function createFunction(input: {
  name: string; description?: string; code?: string; input_schema?: string; tabId: string | null; posX: number; posY: number;
}): Promise<FunctionNode> {
  return checkedJson(await fetch(`${API}/api/functions`, messagingJson('POST', { ...input, tabId: input.tabId ?? undefined })));
}

export type FunctionPatch = {
  name?: string; description?: string; code?: string; input_schema?: string;
  posX?: number; posY?: number; card_size?: CardSize | null; card_color?: CardColor | null;
};

export async function updateFunction(id: string, patch: FunctionPatch): Promise<FunctionNode> {
  return checkedJson(await fetch(functionUrl(id), messagingJson('PATCH', patch)));
}

export async function deleteFunction(id: string): Promise<void> {
  await checkedJson(await fetch(functionUrl(id), messagingJson('DELETE')));
}

export async function setFunctionLink(id: string, sessionId: string): Promise<FunctionNode> {
  return checkedJson(await fetch(functionUrl(id, '/links'), messagingJson('POST', { sessionId })));
}

export async function removeFunctionLink(id: string, sessionId: string): Promise<FunctionNode> {
  return checkedJson(await fetch(functionUrl(id, `/links/${encodeURIComponent(sessionId)}`), messagingJson('DELETE')));
}

/** Test-run the saved code with an input; the call is logged as "You". */
export async function runFunction(id: string, input: unknown): Promise<FunctionRunResult> {
  return checkedJson(await fetch(functionUrl(id, '/run'), messagingJson('POST', { input })));
}

// --- Source nodes ---

const sourceUrl = (id: string, rest = '') => `${API}/api/sources/${encodeURIComponent(id)}${rest}`;

export async function createSource(input: {
  kind: SourceKind; name?: string; url?: string; notes?: string; tabId: string | null; posX: number; posY: number;
}): Promise<SourceNode> {
  return checkedJson(await fetch(`${API}/api/sources`, messagingJson('POST', { ...input, tabId: input.tabId ?? undefined })));
}

export type SourcePatch = {
  name?: string; kind?: SourceKind; url?: string; notes?: string;
  posX?: number; posY?: number; card_size?: CardSize | null; card_color?: CardColor | null;
};

export async function updateSource(id: string, patch: SourcePatch): Promise<SourceNode> {
  return checkedJson(await fetch(sourceUrl(id), messagingJson('PATCH', patch)));
}

export async function deleteSource(id: string): Promise<void> {
  await checkedJson(await fetch(sourceUrl(id), messagingJson('DELETE')));
}

export async function setSourceLink(id: string, sessionId: string): Promise<SourceNode> {
  return checkedJson(await fetch(sourceUrl(id, '/links'), messagingJson('POST', { sessionId })));
}

export async function removeSourceLink(id: string, sessionId: string): Promise<SourceNode> {
  return checkedJson(await fetch(sourceUrl(id, `/links/${encodeURIComponent(sessionId)}`), messagingJson('DELETE')));
}

// --- TODO nodes (shared by sessions; the user's own to-do list is separate) ---

const todoListUrl = (id: string, rest = '') => `${API}/api/todo-lists/${encodeURIComponent(id)}${rest}`;
const todoListItemUrl = (id: string, itemId: string) => todoListUrl(id, `/items/${encodeURIComponent(itemId)}`);

export async function createTodoList(input: { name: string; tabId: string | null; posX: number; posY: number }): Promise<TodoListNode> {
  return checkedJson(await fetch(`${API}/api/todo-lists`, messagingJson('POST', { ...input, tabId: input.tabId ?? undefined })));
}

export type TodoListPatch = {
  name?: string; description?: string;
  posX?: number; posY?: number; card_size?: CardSize | null; card_color?: CardColor | null;
};

export async function updateTodoList(id: string, patch: TodoListPatch): Promise<TodoListNode> {
  return checkedJson(await fetch(todoListUrl(id), messagingJson('PATCH', patch)));
}

export async function deleteTodoList(id: string): Promise<void> {
  await checkedJson(await fetch(todoListUrl(id), messagingJson('DELETE')));
}

export async function setTodoListLink(id: string, sessionId: string): Promise<TodoListNode> {
  return checkedJson(await fetch(todoListUrl(id, '/links'), messagingJson('POST', { sessionId })));
}

export async function removeTodoListLink(id: string, sessionId: string): Promise<TodoListNode> {
  return checkedJson(await fetch(todoListUrl(id, `/links/${encodeURIComponent(sessionId)}`), messagingJson('DELETE')));
}

export async function addTodoListItem(id: string, title: string): Promise<TodoListNode> {
  return checkedJson(await fetch(todoListUrl(id, '/items'), messagingJson('POST', { title })));
}

export async function updateTodoListItem(
  id: string, itemId: string, patch: { title?: string; notes?: string; status?: TodoListItemStatus },
): Promise<TodoListNode> {
  return checkedJson(await fetch(todoListItemUrl(id, itemId), messagingJson('PATCH', patch)));
}

export async function deleteTodoListItem(id: string, itemId: string): Promise<TodoListNode> {
  return checkedJson(await fetch(todoListItemUrl(id, itemId), messagingJson('DELETE')));
}

// --- Trigger nodes ---

const triggerUrl = (id: string, rest = '') => `${API}/api/triggers/${encodeURIComponent(id)}${rest}`;

export async function createTrigger(input: { name: string; kind: TriggerKind; tabId: string | null; posX: number; posY: number }): Promise<Trigger> {
  return checkedJson(await fetch(`${API}/api/triggers`, messagingJson('POST', { ...input, tabId: input.tabId ?? undefined })));
}

export type TriggerPatch = {
  name?: string; instructions?: string; enabled?: boolean; maxPerHour?: number; config?: TriggerConfig;
  posX?: number; posY?: number; card_size?: CardSize | null; card_color?: CardColor | null;
};

export async function updateTrigger(id: string, patch: TriggerPatch): Promise<Trigger> {
  return checkedJson(await fetch(triggerUrl(id), messagingJson('PATCH', patch)));
}

export async function deleteTrigger(id: string): Promise<void> {
  await checkedJson(await fetch(triggerUrl(id), messagingJson('DELETE')));
}

export async function addTriggerTarget(id: string, targetId: string, targetKind: 'session' | 'queue'): Promise<Trigger> {
  return checkedJson(await fetch(triggerUrl(id, '/targets'), messagingJson('POST', { targetId, targetKind })));
}

export async function removeTriggerTarget(id: string, targetId: string): Promise<Trigger> {
  return checkedJson(await fetch(triggerUrl(id, `/targets/${encodeURIComponent(targetId)}`), messagingJson('DELETE')));
}

export async function fireTrigger(id: string, note?: string): Promise<{ sent: number; skipped: number; trigger: Trigger }> {
  return checkedJson(await fetch(triggerUrl(id, '/fire'), messagingJson('POST', { note })));
}

export async function checkTrigger(id: string): Promise<{ sent: number; skipped: number; error?: string; trigger: Trigger }> {
  return checkedJson(await fetch(triggerUrl(id, '/check'), messagingJson('POST')));
}

export async function rotateTriggerSecret(id: string): Promise<Trigger> {
  return checkedJson(await fetch(triggerUrl(id, '/secret'), messagingJson('POST')));
}

// --- Message hubs (group chats) ---

const hubUrl = (id: string, rest = '') => `${API}/api/hubs/${encodeURIComponent(id)}${rest}`;

/** One page of a group chat, oldest first: the posts just before `before` (a post id). */
export async function fetchHubPosts(id: string, before?: string, limit?: number): Promise<{ posts: HubPost[]; has_more: boolean }> {
  const query = new URLSearchParams();
  if (before) query.set('before', before);
  if (limit) query.set('limit', String(limit));
  const search = query.toString();
  return checkedJson(await fetch(hubUrl(id, `/posts${search ? `?${search}` : ''}`)));
}

export async function createHub(input: { name: string; goal?: string; tabId: string | null; posX: number; posY: number; members?: string[] }): Promise<MessageHub> {
  return checkedJson(await fetch(`${API}/api/hubs`, messagingJson('POST', { ...input, tabId: input.tabId ?? undefined })));
}

export type HubPatch = {
  name?: string; goal?: string; posX?: number; posY?: number; leadSessionId?: string | null;
  maxRounds?: number; maxMessages?: number; maxMinutes?: number; status?: 'open' | 'paused' | 'closed'; summary?: string;
  checkCommand?: string | null; requirePlan?: boolean;
  card_size?: 'small' | 'medium' | 'large' | null; card_color?: 'blue' | 'green' | 'amber' | 'rose' | null;
};

export async function updateHub(id: string, patch: HubPatch): Promise<MessageHub> {
  return checkedJson(await fetch(hubUrl(id), messagingJson('PATCH', patch)));
}

export async function deleteHub(id: string): Promise<void> {
  await checkedJson(await fetch(hubUrl(id), messagingJson('DELETE')));
}

export async function addHubMember(id: string, sessionId: string): Promise<MessageHub> {
  return checkedJson(await fetch(hubUrl(id, '/members'), messagingJson('POST', { sessionId })));
}

export async function removeHubMember(id: string, sessionId: string): Promise<MessageHub> {
  return checkedJson(await fetch(hubUrl(id, `/members/${encodeURIComponent(sessionId)}`), messagingJson('DELETE')));
}

export async function setHubMemberMuted(id: string, sessionId: string, muted: boolean): Promise<MessageHub> {
  return checkedJson(await fetch(hubUrl(id, `/members/${encodeURIComponent(sessionId)}`), messagingJson('PATCH', { muted })));
}

export async function setHubMemberProfile(id: string, sessionId: string, profile: { role?: string; instructions?: string }): Promise<MessageHub> {
  return checkedJson(await fetch(hubUrl(id, `/members/${encodeURIComponent(sessionId)}`), messagingJson('PATCH', profile)));
}

/** Start a new teammate session in a team, with its own role, private instructions and optional model. */
export async function addTeamMember(id: string, member: { name: string; role: string; instructions?: string; model?: string }): Promise<{ session_id: string; hub: MessageHub }> {
  return checkedJson(await fetch(hubUrl(id, '/teammates'), messagingJson('POST', member)));
}

export async function postToHub(id: string, body: string, to?: string[]): Promise<MessageHub> {
  return checkedJson(await fetch(hubUrl(id, '/posts'), messagingJson('POST', { body, ...(to?.length ? { to } : {}) })));
}

export async function createHubTask(id: string, task: { title: string; detail?: string; areas?: string[]; assignee?: string | null }): Promise<MessageHub> {
  return checkedJson(await fetch(hubUrl(id, '/tasks'), messagingJson('POST', task)));
}

export async function hubTaskAction(id: string, taskId: string, action: 'release' | 'done' | 'delete', result?: string): Promise<MessageHub> {
  const path = hubUrl(id, `/tasks/${encodeURIComponent(taskId)}${action === 'delete' ? '' : `/${action}`}`);
  return checkedJson(await fetch(path, messagingJson(action === 'delete' ? 'DELETE' : 'POST', action === 'done' ? { result } : undefined)));
}

export async function pinHubDecision(id: string, text: string): Promise<MessageHub> {
  return checkedJson(await fetch(hubUrl(id, '/decisions'), messagingJson('POST', { text })));
}

export async function reviewHubPlan(id: string, taskId: string, approve: boolean, feedback?: string): Promise<MessageHub> {
  return checkedJson(await fetch(hubUrl(id, `/tasks/${encodeURIComponent(taskId)}/plan/review`), messagingJson('POST', { approve, feedback })));
}

export async function shutdownHubMember(id: string, sessionId: string, force = false): Promise<MessageHub> {
  return checkedJson(await fetch(hubUrl(id, `/members/${encodeURIComponent(sessionId)}/shutdown`), messagingJson('POST', { force })));
}

// --- Agent teams ---

export interface TeamInput {
  name: string;
  goal: string;
  projectDir?: string;
  lead: { name: string; role: string; instructions?: string; model?: string };
  teammates: { name: string; role: string; instructions?: string; model?: string }[];
  /** Model and reasoning effort for every member; leave out for Copilot's default. */
  model?: string;
  reasoningEffort?: string;
  requirePlanApproval: boolean;
  checkCommand?: string;
  permissionMode: string;
  start: boolean;
  /** Put the team on this tab; leave out for a new tab. */
  tabId?: string;
  /** Run every member on this machine, e.g. a GitHub codespace; leave out for this computer. */
  machineId?: string;
}

export async function createTeam(input: TeamInput): Promise<{ tab: { id: string; name: string }; hub: MessageHub; lead: string; teammates: string[] }> {
  return checkedJson(await fetch(`${API}/api/teams`, messagingJson('POST', input)));
}

export async function deleteHubDecision(id: string, decisionId: string): Promise<MessageHub> {
  return checkedJson(await fetch(hubUrl(id, `/decisions/${encodeURIComponent(decisionId)}`), messagingJson('DELETE')));
}

export async function setMessagingPaused(paused: boolean): Promise<void> {
  await checkedJson(await fetch(`${API}/api/messaging/pause`, messagingJson('POST', { paused })));
}

// --- Remote machines ---

export async function fetchMachines(refresh = false): Promise<{ machines: Machine[]; remoteAccess: RemoteAccessStatus }> {
  return checkedJson(await fetch(`${API}/api/machines${refresh ? '?refresh=1' : ''}`, { cache: 'no-store' }));
}

export async function addMachine(name: string): Promise<{ machine: Machine; pairing: MachinePairing }> {
  return checkedJson(await fetch(`${API}/api/machines`, messagingJson('POST', { name })));
}

export async function repairMachine(id: string): Promise<{ machine: Machine; pairing: MachinePairing }> {
  return checkedJson(await fetch(`${API}/api/machines/${encodeURIComponent(id)}/pair`, messagingJson('POST', {})));
}

export async function renameMachine(id: string, name: string): Promise<Machine> {
  return checkedJson(await fetch(`${API}/api/machines/${encodeURIComponent(id)}`, messagingJson('PATCH', { name })));
}

export async function removeMachine(id: string): Promise<{ moved: string[] }> {
  return checkedJson(await fetch(`${API}/api/machines/${encodeURIComponent(id)}`, { method: 'DELETE' }));
}

export async function setRemoteAccessEnabled(enabled: boolean): Promise<RemoteAccessStatus> {
  return checkedJson(await fetch(`${API}/api/remote-access`, messagingJson('PUT', { enabled })));
}

export async function startRemoteAccessSignIn(provider: 'microsoft' | 'github' = 'microsoft'): Promise<RemoteAccessStatus> {
  return checkedJson(await fetch(`${API}/api/remote-access/sign-in`, messagingJson('POST', { provider })));
}

export async function cancelRemoteAccessSignIn(): Promise<RemoteAccessStatus> {
  await checkedJson(await fetch(`${API}/api/remote-access/sign-in`, { method: 'DELETE' }));
  return (await fetchMachines(true)).remoteAccess;
}

// --- GitHub Codespaces (machines AI Space connects itself) ---

export async function fetchCodespaces(): Promise<{ available: boolean; error?: string; codespaces: CodespaceSummary[] }> {
  return checkedJson(await fetch(`${API}/api/codespaces`, { cache: 'no-store' }));
}

export async function addCodespace(name: string): Promise<{ machine: Machine }> {
  return checkedJson(await fetch(`${API}/api/codespaces`, messagingJson('POST', { name })));
}

export async function codespaceAction(machineId: string, action: 'connect' | 'disconnect' | 'stop'): Promise<{ machine: Machine }> {
  return checkedJson(await fetch(`${API}/api/codespaces/${encodeURIComponent(machineId)}/${action}`, messagingJson('POST', {})));
}

export async function setSessionMachine(sessionId: string, machineId: string | null): Promise<Session> {
  return checkedJson(await fetch(`${API}/api/sessions/${encodeURIComponent(sessionId)}`, messagingJson('PATCH', { machine_id: machineId })));
}

export async function setSessionCli(sessionId: string, cli: SessionCli): Promise<Session> {
  return checkedJson(await fetch(`${API}/api/sessions/${encodeURIComponent(sessionId)}`, messagingJson('PATCH', { cli })));
}

// Feature switch releases
const releaseUrl = (suffix = '') => `${API}/api/releases${suffix}`;

export async function fetchReleases(signal?: AbortSignal): Promise<ReleasesOverview> {
  return checkedJson(await fetch(releaseUrl(), { cache: 'no-store', signal }));
}

export async function createRelease(value: Record<string, unknown>): Promise<Release> {
  return checkedJson(await fetch(releaseUrl(), jsonBody('POST', value)));
}

export async function updateRelease(id: string, value: Record<string, unknown>): Promise<Release> {
  return checkedJson(await fetch(releaseUrl(`/${encodeURIComponent(id)}`), jsonBody('PATCH', value)));
}

export async function deleteRelease(id: string, alsoDeleteAgent: boolean): Promise<void> {
  const res = await fetch(releaseUrl(`/${encodeURIComponent(id)}${alsoDeleteAgent ? '?deleteAgent=1' : ''}`), { method: 'DELETE' });
  if (!res.ok) await checkedJson(res);
}

export async function checkRelease(id: string): Promise<{ runId: string; release: Release }> {
  return checkedJson(await fetch(releaseUrl(`/${encodeURIComponent(id)}/check`), { method: 'POST' }));
}

// --- Settings: system actions ---

export interface SystemInfo {
  version: string | null;
  commit: string | null;
  node: string;
  platform: string;
  pid: number;
  port: number;
  startedAt: string;
  uptimeSeconds: number;
  launch: 'watch' | 'direct' | 'unsupported';
  canRestart: boolean;
  canOpenFolders: boolean;
  restarting: boolean;
  paths: { database: string; backups: string; data: string; workspaces: string };
}

export interface BusyWork {
  busy: { key: string; label: string; count: number }[];
  dueSoon: { name: string; at: string }[];
}

export interface BackupFile { name: string; bytes: number; createdAt: string }

export async function fetchSystemInfo(signal?: AbortSignal): Promise<SystemInfo> {
  return checkedJson(await fetch(`${API}/api/system/info`, { cache: 'no-store', signal }));
}

export async function fetchBusyWork(): Promise<BusyWork> {
  return checkedJson(await fetch(`${API}/api/system/busy`, { cache: 'no-store' }));
}

/** Ask the backend to restart. Without force it answers busy work instead of restarting. */
export async function restartBackend(force = false): Promise<{ restarted: true; pid: number } | ({ restarted: false } & BusyWork)> {
  const res = await fetch(`${API}/api/system/restart`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force }),
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 409 && Array.isArray(body.busy)) return { restarted: false, busy: body.busy, dueSoon: body.dueSoon ?? [] };
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return { restarted: true, pid: body.pid };
}

export async function backupDatabase(): Promise<BackupFile & { path: string }> {
  return checkedJson(await fetch(`${API}/api/system/backup`, { method: 'POST' }));
}

export async function fetchBackups(): Promise<{ dir: string; backups: BackupFile[] }> {
  return checkedJson(await fetch(`${API}/api/system/backups`, { cache: 'no-store' }));
}

export async function openSystemFolder(folder: 'backups' | 'data' | 'workspaces'): Promise<void> {
  await checkedJson(await fetch(`${API}/api/system/open-folder`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder }),
  }));
}

export async function fetchMessagingPaused(): Promise<boolean> {
  const body = await checkedJson<{ paused: boolean }>(await fetch(`${API}/api/messaging/pause`, { cache: 'no-store' }));
  return body.paused;
}

// --- Space log ---

export type SpaceLogLevel = 'info' | 'important' | 'error';
export type SpaceLogCategory = 'changes' | 'sessions' | 'runs' | 'messages' | 'nodes';

export interface SpaceLogEntry {
  id: string;
  at: string;
  level: SpaceLogLevel;
  category: SpaceLogCategory;
  source: string;
  actor: { type: 'user' | 'agent' | 'system'; name: string; id: string | null };
  summary: string;
  detail: string | null;
  node_id: string | null;
  node_name: string | null;
}

export interface SpaceLogPage { entries: SpaceLogEntry[]; next: string | null }

export async function fetchSpaceLog(tabId: string, query: string, signal?: AbortSignal): Promise<SpaceLogPage> {
  return checkedJson(await fetch(`/api/tabs/${encodeURIComponent(tabId)}/log?${query}`, { cache: 'no-store', signal }));
}

/** The log as a Markdown or JSON Lines file, with the same filters. */
export async function exportSpaceLog(tabId: string, format: 'md' | 'jsonl', query: string): Promise<{ text: string; filename: string }> {
  const res = await fetch(`/api/tabs/${encodeURIComponent(tabId)}/log/export?${query}${query ? '&' : ''}format=${format}`, { cache: 'no-store' });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Export failed (${res.status})`);
  }
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `space-log.${format}`;
  return { text: await res.text(), filename };
}

// --- Document folders (map only) ---

const docFolderUrl = (id: string, rest = '') => `${API}/api/doc-folders/${encodeURIComponent(id)}${rest}`;

export async function createDocFolder(input: {
  name?: string; tabId: string | null; posX: number; posY: number; documentIds?: string[];
}): Promise<DocFolder> {
  return checkedJson(await fetch(`${API}/api/doc-folders`, messagingJson('POST', { ...input, tabId: input.tabId ?? undefined })));
}

export async function updateDocFolder(id: string, patch: { name?: string; posX?: number; posY?: number; autoFile?: boolean }): Promise<DocFolder> {
  return checkedJson(await fetch(docFolderUrl(id), messagingJson('PATCH', patch)));
}

/** Removes the folder only; its documents go back on the map. */
export async function deleteDocFolder(id: string): Promise<void> {
  await checkedJson(await fetch(docFolderUrl(id), messagingJson('DELETE')));
}

export async function fileDocuments(id: string, documentIds: string[]): Promise<DocFolder> {
  return checkedJson(await fetch(docFolderUrl(id, '/documents'), messagingJson('POST', { documentIds })));
}

export async function takeDocumentOutOfFolder(documentId: string): Promise<{ folderId: string; position: { x: number; y: number } }> {
  return checkedJson(await fetch(`${API}/api/doc-folders/documents/${encodeURIComponent(documentId)}`, messagingJson('DELETE')));
}

/** Put a session's documents in its folder (made beside it if needed); its new documents land there too. */
export async function gatherSessionDocuments(sessionId: string): Promise<{ folder: DocFolder; created: boolean; filed: number }> {
  return checkedJson(await fetch(`${API}/api/sessions/${encodeURIComponent(sessionId)}/doc-folder`, messagingJson('POST')));
}
