import React, { useEffect, useMemo, useState } from 'react';
import {
  Bot,
  Boxes,
  FileText,
  FolderOpen,
  FolderGit2,
  GitBranch,
  Link2,
  Loader2,
  Puzzle,
  Syringe,
  ShieldCheck,
  ExternalLink,
  ShieldOff,
  Users,
  Server,
  Sparkles,
  Gauge,
  Terminal,
  MessageSquare,
  LayoutDashboard,
  SlidersHorizontal,
} from 'lucide-react';
import {
  fetchCopilotSessionSummary,
  fetchInstructionSources,
  fetchLinkedContext,
  openInstructionSource,
  updateSessionPermissions,
} from '../../lib/api/api';
import { instructionSourceStatus, linkedContextNotice } from '../../lib/graph/contextPresentation';
import {
  hasManagedTerminalRuntime,
  hasPendingPermissionChanges,
  permissionOption,
  PERMISSION_OPTIONS,
} from '../../lib/sessions/sessionPermissions';
import { sessionCliName } from '../../lib/sessions/sessionCli';
import { useStore } from '../../lib/state/store';
import RightPanelFrame from './RightPanelFrame';
import SubagentGraph from '../graph/SubagentGraph';
import SessionPluginsSection from '../sessions/SessionPluginsSection';
import SessionInjectorsSection from '../sessions/SessionInjectorsSection';
import SessionSkillsSection from '../sessions/SessionSkillsSection';
import SessionUsageSection from '../sessions/SessionUsageSection';
import SessionMachinePicker from '../sessions/SessionMachinePicker';
import SessionCliPicker from '../sessions/SessionCliPicker';
import SessionChat from '../sessions/SessionChat';
import type {
  Container,
  InstructionSource,
  LinkedContextItem,
  PermissionMode,
  Repo,
  Session,
  SubagentSummary,
  Tab,
} from '../../types';

const statusClasses: Record<Session['status'], string> = {
  idle: 'bg-gray-500/20 text-gray-300 border-gray-500/30',
  running: 'bg-green-500/20 text-green-300 border-green-500/30',
  waiting: 'bg-yellow-500/20 text-yellow-200 border-yellow-500/30',
};

const containerKindLabel: Record<Container['kind'], string> = {
  context: 'Context container',
  boundary: 'Boundary container',
  skills: 'Skills container',
  agent_pool: 'Agent pool container',
  history: 'History container',
  custom: 'Custom container',
};

function firstUsefulSentence(text: string): string {
  const trimmed = text.trim().replace(/\s+/g, ' ');
  if (!trimmed) return '';
  const match = trimmed.match(/^(.{1,180}?[.!?])(\s|$)/);
  if (match) return match[1];
  return trimmed.length > 180 ? `${trimmed.slice(0, 177)}…` : trimmed;
}

function repoLocation(repo: Repo): string {
  return repo.remote_url || repo.repo_path || 'No path or remote URL recorded';
}

function projectPhrase(tab: Tab | undefined): string {
  if (!tab) return 'no project tab yet';
  return tab.name === 'General' ? 'the General project tab' : `the ${tab.name} project`;
}

function leadLine(
  session: Session,
  tab: Tab | undefined,
  copilotSummary: string | null,
  summaryLoading: boolean
): string {
  const cliName = sessionCliName(session.cli);
  if (!session.copilot_session_id) {
    return `I’m ${session.name}, ${session.status}, in ${projectPhrase(tab)}. I don’t have a bound ${cliName} conversation yet, so there is no live work summary.`;
  }
  if (summaryLoading) {
    return `I’m ${session.name}, ${session.status}, in ${projectPhrase(tab)}. I’m loading what the linked ${cliName} session has been doing.`;
  }
  const doing = copilotSummary
    ? firstUsefulSentence(copilotSummary)
    : `The linked ${cliName} session has no summary yet.`;
  return `I’m ${session.name}, ${session.status}, in ${projectPhrase(tab)}. ${doing}`;
}

function Section({
  icon,
  title,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="px-4 py-3 border-b border-canvas-border">
      <div className="flex items-center gap-1.5 mb-2">
        {icon}
        <h3 className="text-xs font-semibold text-canvas-muted uppercase tracking-wider">
          {title}
        </h3>
      </div>
      {children}
    </section>
  );
}

function InstructionSourceList({
  sources,
  loading,
  openingSource,
  emptyMessage,
  onOpen,
}: {
  sources: readonly InstructionSource[];
  loading: boolean;
  openingSource: string | null;
  emptyMessage: string;
  onOpen: (source: InstructionSource, action: 'file' | 'folder') => void;
}) {
  if (loading) {
    return (
      <p className="mt-1.5 flex items-center gap-1.5 text-canvas-muted">
        <Loader2 size={11} className="animate-spin" /> Checking source files…
      </p>
    );
  }
  if (sources.length === 0) {
    return <p className="mt-1.5 text-canvas-muted italic">{emptyMessage}</p>;
  }
  return (
    <div className="mt-1.5 space-y-1.5">
      {sources.map((source) => {
        const status = instructionSourceStatus(source);
        const tone = status.tone === 'truncated'
          ? 'text-yellow-200 bg-yellow-500/10'
          : status.tone === 'complete'
            ? 'text-emerald-300 bg-emerald-500/10'
            : 'text-canvas-muted bg-canvas-border/40';
        return (
          <div key={source.id} className="rounded-lg border border-canvas-border bg-canvas-bg px-2.5 py-2">
            <div className="flex items-center gap-1.5">
              <FileText size={11} className="text-canvas-accent shrink-0" />
              <span className="text-canvas-text font-medium truncate">{source.label}</span>
              <span className={`ml-auto shrink-0 rounded px-1 text-[9px] ${tone}`}>
                {status.label}
              </span>
            </div>
            <p className="mt-1 text-[10px] text-canvas-muted">{source.origin}</p>
            <p className="mt-1 text-[10px] text-canvas-muted">{status.detail}</p>
            {source.can_open && (
              <div className="mt-1.5 flex gap-1.5">
                <button
                  type="button"
                  onClick={() => onOpen(source, 'file')}
                  disabled={openingSource !== null}
                  className="inline-flex items-center gap-1 rounded border border-canvas-border px-1.5 py-1 text-[10px] text-canvas-text hover:bg-canvas-border disabled:opacity-40"
                >
                  {openingSource === `${source.id}:file`
                    ? <Loader2 size={10} className="animate-spin" />
                    : <ExternalLink size={10} />}
                  Open file
                </button>
                <button
                  type="button"
                  onClick={() => onOpen(source, 'folder')}
                  disabled={openingSource !== null}
                  className="inline-flex items-center gap-1 rounded border border-canvas-border px-1.5 py-1 text-[10px] text-canvas-text hover:bg-canvas-border disabled:opacity-40"
                >
                  {openingSource === `${source.id}:folder`
                    ? <Loader2 size={10} className="animate-spin" />
                    : <FolderOpen size={10} />}
                  Show folder
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function ProjectInstructionSources({
  repositories,
  sources,
  loading,
  openingSource,
  onOpen,
}: {
  repositories: readonly Repo[];
  sources: readonly InstructionSource[];
  loading: boolean;
  openingSource: string | null;
  onOpen: (source: InstructionSource, action: 'file' | 'folder') => void;
}) {
  const workspaceSources = sources.filter((source) => source.repository_id == null);
  const sourcesByRepository = new Map<string, InstructionSource[]>();
  for (const source of sources) {
    if (!source.repository_id) continue;
    const grouped = sourcesByRepository.get(source.repository_id) ?? [];
    grouped.push(source);
    sourcesByRepository.set(source.repository_id, grouped);
  }

  return (
    <div className="space-y-2">
      <div
        data-instruction-owner="workspace"
        className="rounded-lg border border-canvas-border bg-canvas-bg px-2.5 py-2"
      >
        <p className="text-[10px] uppercase tracking-wider font-semibold text-canvas-muted">
          Generated workspace sources
        </p>
        <InstructionSourceList
          sources={workspaceSources}
          loading={loading}
          openingSource={openingSource}
          emptyMessage="No generated workspace instruction source files were found."
          onOpen={onOpen}
        />
      </div>

      {repositories.length === 0 ? (
        <p className="text-canvas-muted italic">No repositories are attached to this project.</p>
      ) : (
        repositories.map((repo) => (
          <div
            key={repo.id}
            data-instruction-owner={`repository:${repo.id}`}
            className="rounded-lg border border-canvas-border bg-canvas-bg px-2.5 py-2"
          >
            <div className="flex items-center gap-1.5">
              <FolderGit2 size={11} className="text-canvas-accent shrink-0" />
              <span className="text-canvas-text font-medium truncate">{repo.name}</span>
              <span className="ml-auto text-[9px] px-1 rounded bg-canvas-accent/10 text-canvas-accent uppercase">
                {repo.source}
              </span>
            </div>
            <p className="mt-1 text-[10px] text-canvas-muted break-words">
              {repoLocation(repo)}
            </p>
            {repo.base_context?.trim() && (
              <p className="mt-1.5 text-[10px] text-canvas-muted whitespace-pre-wrap">
                {repo.base_context.trim()}
              </p>
            )}
            <div className="pt-1">
              <p className="text-[10px] uppercase tracking-wider font-semibold text-canvas-muted">
                Repository instruction sources
              </p>
              <InstructionSourceList
                sources={sourcesByRepository.get(repo.id) ?? []}
                loading={loading}
                openingSource={openingSource}
                emptyMessage="No instruction source files were found for this repository."
                onOpen={onOpen}
              />
            </div>
          </div>
        ))
      )}
    </div>
  );
}

export type PanelView = 'chat' | 'overview' | 'context' | 'setup';
const PANEL_VIEWS: readonly PanelView[] = ['chat', 'overview', 'context', 'setup'];
const PANEL_VIEW_LABELS: Record<PanelView, string> = {
  chat: 'Chat',
  overview: 'Overview',
  context: 'Context',
  setup: 'Setup',
};
const panelViewHints = (cliName: string): Record<PanelView, string> => ({
  chat: 'Talk to this session',
  overview: `Status, agents, ${cliName} work, usage and sub-agents`,
  context: 'Project brief, instruction files, container and inherited context',
  setup: 'Permissions, CLI, machine, plugins, injectors and skills',
});
const PANEL_VIEW_ICONS: Record<PanelView, React.ReactNode> = {
  chat: <MessageSquare size={12} />,
  overview: <LayoutDashboard size={12} />,
  context: <Link2 size={12} />,
  setup: <SlidersHorizontal size={12} />,
};

// The panel opens on Chat for each session; a picked tab only lasts while that session stays open.
export function panelViewFor(picked: { sessionId: string | null; view: PanelView }, sessionId: string | null): PanelView {
  return picked.sessionId === sessionId ? picked.view : 'chat';
}

export function visiblePanelViews(chatAvailable: boolean): PanelView[] {
  return chatAvailable ? [...PANEL_VIEWS] : PANEL_VIEWS.filter((view) => view !== 'chat');
}

export function shownPanelView(view: PanelView, chatAvailable: boolean): PanelView {
  return !chatAvailable && view === 'chat' ? 'overview' : view;
}

export default function SessionContextPanel() {
  const {
    activeSessionId,
    setActiveSession,
    sessions,
    tabs,
    repos,
    containers,
    contextLinks,
    subagents,
    timelineInvalidations,
    sessionDetailInvalidations,
    realtimeEpoch,
  } = useStore();

  const [pickedView, setPickedView] = useState<{ sessionId: string | null; view: PanelView }>({
    sessionId: null,
    view: 'chat',
  });
  const view = panelViewFor(pickedView, activeSessionId);
  const setView = (next: PanelView) => setPickedView({ sessionId: activeSessionId, view: next });
  useEffect(() => {
    if (!activeSessionId) setPickedView({ sessionId: null, view: 'chat' });
  }, [activeSessionId]);
  const session = sessions.find((item) => item.id === activeSessionId);
  const tab = tabs.find((item) => item.id === session?.tab_id);
  const container = containers.find((item) => item.id === session?.container_id);
  const timelineRevision = activeSessionId
    ? timelineInvalidations[activeSessionId] ?? 0
    : 0;
  const detailRevision = activeSessionId
    ? sessionDetailInvalidations[activeSessionId] ?? 0
    : 0;
  const inheritedLinkKey = useMemo(
    () =>
      contextLinks
        .filter((link) => link.target_session_id === activeSessionId)
        .map((link) => JSON.stringify([link.id, link.link_type, link.custom_name, link.custom_definition]))
        .sort()
        .join('|'),
    [contextLinks, activeSessionId]
  );

  const projectRepos = useMemo(
    () => (tab ? repos.filter((repo) => tab.repo_ids.includes(repo.id)) : []),
    [repos, tab]
  );

  const subagentSummary: SubagentSummary | undefined = session
    ? subagents[session.id]
    : undefined;
  const isBoundary = container?.kind === 'boundary';
  const [copilotSummary, setCopilotSummary] = useState<string | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [linkedContext, setLinkedContext] = useState<LinkedContextItem[]>([]);
  const [linkedLoading, setLinkedLoading] = useState(false);
  const [linkedError, setLinkedError] = useState<string | null>(null);
  const [permissionSaving, setPermissionSaving] = useState(false);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const [instructionSources, setInstructionSources] = useState<InstructionSource[]>([]);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [openingSource, setOpeningSource] = useState<string | null>(null);

  const savePermissions = async (permissionMode: PermissionMode, noAskUser: boolean) => {
    if (!session) return;
    setPermissionSaving(true);
    setPermissionError(null);
    try {
      await updateSessionPermissions(session.id, permissionMode, noAskUser);
    } catch (reason) {
      setPermissionError(
        reason instanceof Error ? reason.message : 'Could not save permission settings'
      );
    } finally {
      setPermissionSaving(false);
    }
  };

  useEffect(() => {
    let ignore = false;
    setCopilotSummary(null);
    setSummaryError(null);

    if (!session?.copilot_session_id) {
      setSummaryLoading(false);
      return () => {
        ignore = true;
      };
    }

    setSummaryLoading(true);
    fetchCopilotSessionSummary(session.copilot_session_id)
      .then((result) => {
        if (!ignore) setCopilotSummary(result.summary?.trim() || null);
      })
      .catch((reason) => {
        if (!ignore) {
          setSummaryError(reason instanceof Error ? reason.message : 'Could not load summary');
        }
      })
      .finally(() => {
        if (!ignore) setSummaryLoading(false);
      });

    return () => {
      ignore = true;
    };
  }, [session?.id, session?.copilot_session_id, timelineRevision, realtimeEpoch]);

  useEffect(() => {
    let ignore = false;
    setLinkedContext([]);
    setLinkedError(null);

    if (!session) {
      setLinkedLoading(false);
      return () => {
        ignore = true;
      };
    }

    setLinkedLoading(true);
    fetchLinkedContext(session.id)
      .then((items) => {
        if (!ignore) setLinkedContext(Array.isArray(items) ? items : []);
      })
      .catch((reason) => {
        if (!ignore) {
          setLinkedError(reason instanceof Error ? reason.message : 'Could not load linked context');
        }
      })
      .finally(() => {
        if (!ignore) setLinkedLoading(false);
      });

    return () => {
      ignore = true;
    };
  }, [
    session?.id,
    session?.container_id,
    inheritedLinkKey,
    container?.custom_definition,
    container?.session_ids.join('|'),
    detailRevision,
    realtimeEpoch,
  ]);

  useEffect(() => {
    let ignore = false;
    setInstructionSources([]);
    setSourceError(null);
    if (!session) {
      setSourcesLoading(false);
      return () => { ignore = true; };
    }

    setSourcesLoading(true);
    fetchInstructionSources(session.id)
      .then((sources) => {
        if (!ignore) setInstructionSources(sources);
      })
      .catch((reason) => {
        if (!ignore) {
          setSourceError(reason instanceof Error ? reason.message : 'Could not load instruction sources');
        }
      })
      .finally(() => {
        if (!ignore) setSourcesLoading(false);
      });
    return () => { ignore = true; };
  }, [
    session?.id,
    session?.updated_at,
    tab?.context,
    projectRepos.map((repo) => repo.id).join('|'),
    detailRevision,
    realtimeEpoch,
  ]);

  const openSource = async (source: InstructionSource, action: 'file' | 'folder') => {
    if (!session) return;
    setOpeningSource(`${source.id}:${action}`);
    setSourceError(null);
    try {
      await openInstructionSource(session.id, source.id, action);
    } catch (reason) {
      setSourceError(reason instanceof Error ? reason.message : 'Could not open instruction source');
    } finally {
      setOpeningSource(null);
    }
  };

  if (!session) return null;
  const cliName = sessionCliName(session.cli);
  const chatAvailable = session.kind !== 'document';
  const shownView = shownPanelView(view, chatAvailable);
  const externallyManaged = session.copilot_app_managed === 1;
  const managedTerminalRuntime = hasManagedTerminalRuntime(session);
  const permissionsPending = hasPendingPermissionChanges(session);
  const activePermission = session.active_permission_mode
    ? permissionOption(session.active_permission_mode)
    : null;

  return (
    <RightPanelFrame
      panel="session-context"
      title="Session context"
      subtitle={session.name}
      icon={<Bot size={15} className="text-canvas-accent" />}
      onClose={() => setActiveSession(null)}
      resizable
    >
      <div role="tablist" aria-label="Session panel view" className="flex shrink-0 gap-1 overflow-x-auto border-b border-canvas-border px-3 pt-2">
        {visiblePanelViews(chatAvailable).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={shownView === id}
            title={panelViewHints(cliName)[id]}
            onClick={() => setView(id)}
            className={`inline-flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 pb-2 text-xs ${
              shownView === id
                ? 'border-canvas-accent text-canvas-text font-medium'
                : 'border-transparent text-canvas-muted hover:text-canvas-text'
            }`}
          >
            {PANEL_VIEW_ICONS[id]}
            {PANEL_VIEW_LABELS[id]}
          </button>
        ))}
      </div>
      {shownView === 'chat' ? <SessionChat session={session} /> : <>
      {shownView === 'overview' && (
      <div className="px-4 py-3 border-b border-canvas-border bg-canvas-bg/40">
        <p className="text-[11px] text-canvas-text leading-relaxed">
          {leadLine(session, tab, copilotSummary, summaryLoading)}
        </p>
      </div>
      )}

      <div role="tabpanel" aria-label={PANEL_VIEW_LABELS[shownView]}>
        {shownView === 'overview' && <>
        <Section icon={<Users size={12} className="text-canvas-accent" />} title="Assignment">
          <div className="space-y-2 text-[11px] leading-snug">
            <div className="flex items-center gap-2">
              <span className={`px-2 py-0.5 rounded-full border capitalize ${statusClasses[session.status]}`}>
                {session.status}
              </span>
              {session.branch && (
                <span className="inline-flex min-w-0 items-center gap-1 text-canvas-muted">
                  <GitBranch size={11} className="shrink-0" />
                  <span className="truncate">{session.branch}</span>
                </span>
              )}
            </div>
            {session.agents.length === 0 ? (
              <p className="text-canvas-muted italic">No agents are assigned to this session.</p>
            ) : (
              <div className="space-y-1.5">
                {session.agents.map((agent) => (
                  <div
                    key={agent.agent_id}
                    className="flex items-center gap-2 rounded-lg border border-canvas-border bg-canvas-bg px-2.5 py-1.5"
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: agent.agent_color }}
                    />
                    <span className="text-canvas-text truncate">{agent.agent_name}</span>
                    <span className="text-[10px] text-canvas-muted capitalize">{agent.role}</span>
                    {agent.agent_is_merged === 1 && (
                      <span className="text-[9px] px-1 rounded bg-canvas-accent/20 text-canvas-accent">
                        merged
                      </span>
                    )}
                    <span className="ml-auto text-[10px] text-canvas-muted capitalize">
                      {agent.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Section>

        <Section icon={<Bot size={12} className="text-canvas-accent" />} title={`${cliName} work`}>
          {!session.copilot_session_id ? (
            <p className="text-[11px] text-canvas-muted leading-snug">
              {session.cli && session.cli !== 'copilot'
                ? `No ${cliName} session is bound yet. What it has been doing shows here once it runs.`
                : 'No Copilot session is bound yet. Link one from the Session Manager to show what this session has actually been doing.'}
            </p>
          ) : summaryLoading ? (
            <p className="flex items-center gap-2 text-[11px] text-canvas-muted">
              <Loader2 size={12} className="animate-spin" /> Loading {cliName} summary…
            </p>
          ) : summaryError ? (
            <p className="text-[11px] text-red-400 leading-snug">{summaryError}</p>
          ) : copilotSummary ? (
            <p className="text-[11px] text-canvas-text leading-relaxed whitespace-pre-wrap">
              {copilotSummary}
            </p>
          ) : (
            <p className="text-[11px] text-canvas-muted italic">
              The linked {cliName} session does not have a summary yet.
            </p>
          )}
        </Section>

        {session.kind !== 'document' && (
          <Section icon={<Gauge size={12} className="text-canvas-accent" />} title="Usage">
            <SessionUsageSection session={session} />
          </Section>
        )}

        <section className="px-4 py-3">
          <div className="flex items-center gap-1.5 mb-2">
            <GitBranch size={12} className="text-canvas-accent" />
            <h3 className="text-xs font-semibold text-canvas-muted uppercase tracking-wider">
              Sub-agent activity
            </h3>
          </div>
          {!subagentSummary || subagentSummary.subagents.length === 0 ? (
            <div className="space-y-1">
              <p className="text-[11px] text-canvas-muted italic">
                No sub-agent activity is recorded for this session.
              </p>
              {subagentSummary?.lineageWarnings?.map((warning) => (
                <p key={warning} className="break-words text-[10px] text-amber-300">{warning}</p>
              ))}
            </div>
          ) : (
            <div className="space-y-2 text-[11px] leading-snug">
              <p className="text-canvas-muted">
                {subagentSummary.running} running · {subagentSummary.completed} completed ·{' '}
                {subagentSummary.failed} failed
              </p>
              <SubagentGraph sessionId={session.id} sessionName={session.name} summary={subagentSummary} />
              {subagentSummary.violations.length > 0 && (
                <p className="text-[10px] text-red-400">
                  Not allowed: {subagentSummary.violations.join(', ')}
                </p>
              )}
            </div>
          )}
        </section>
        </>}

        {shownView === 'context' && <>
        <Section icon={<FileText size={12} className="text-canvas-accent" />} title="Project">
          <div className="space-y-2 text-[11px] leading-snug">
            <div>
              <p className="text-xs font-medium text-canvas-text">{tab?.name ?? 'No project tab'}</p>
              <p className="text-canvas-muted mt-1 whitespace-pre-wrap">
                {tab?.context?.trim() || 'No project brief has been written for this tab yet.'}
              </p>
            </div>
            <ProjectInstructionSources
              repositories={projectRepos}
              sources={instructionSources}
              loading={sourcesLoading}
              openingSource={openingSource}
              onOpen={openSource}
            />
            {sourceError && <p className="text-[10px] text-red-400">{sourceError}</p>}
          </div>
        </Section>

        <Section
          icon={
            isBoundary ? (
              <ShieldOff size={12} className="text-red-300" />
            ) : (
              <Boxes size={12} className={container?.kind === 'custom' ? 'text-white' : 'text-canvas-accent'} />
            )
          }
          title="Container"
        >
          {container ? (
            <div className="text-[11px] leading-snug">
              <p className="text-canvas-text font-medium">{container.name}</p>
              <p className={isBoundary ? 'text-red-300 mt-1' : 'text-canvas-muted mt-1'}>
                {isBoundary
                  ? 'Boundary container: this session inherits no outside history.'
                  : `${containerKindLabel[container.kind]}: grouped with ${container.session_ids.length} session${container.session_ids.length === 1 ? '' : 's'}.`}
              </p>
              {container.kind === 'custom' && (
                <p className="mt-2 text-canvas-text whitespace-pre-wrap">{container.custom_definition}</p>
              )}
            </div>
          ) : (
            <p className="text-[11px] text-canvas-muted italic">
              This session is not inside a container.
            </p>
          )}
        </Section>

        <Section icon={<Link2 size={12} className="text-canvas-accent" />} title="Inherited context">
          {linkedLoading ? (
            <p className="flex items-center gap-2 text-[11px] text-canvas-muted">
              <Loader2 size={12} className="animate-spin" /> Loading inherited context…
            </p>
          ) : linkedError ? (
            <p className="text-[11px] text-red-400 leading-snug">{linkedError}</p>
          ) : linkedContext.length === 0 ? (
            <p className="text-[11px] text-canvas-muted italic">
              {isBoundary
                ? 'No internal relationships. Outside session history is blocked by the boundary.'
                : 'This session inherits no history from other sessions.'}
            </p>
          ) : (
            <div className="space-y-1.5">
              {linkedContext.map((item, index) => (
                <div
                  key={`${item.source_name}-${item.type}-${index}`}
                  className="rounded-lg border border-canvas-border bg-canvas-bg px-2.5 py-2"
                >
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] text-canvas-text font-medium truncate">
                      {item.source_name}
                    </span>
                    <span className={`ml-auto text-[9px] px-1 rounded ${item.type === 'custom' ? 'bg-white/10 text-white' : 'bg-canvas-accent/10 text-canvas-accent'}`}>
                      {item.custom_name || item.type}
                    </span>
                  </div>
                  <p className="mt-1 text-[10px] text-canvas-muted">
                    via {item.via}
                    {typeof item.turn_count === 'number' ? ` · ${item.turn_count} turns` : ''}
                  </p>
                  {item.custom_definition && (
                    <p className="mt-1.5 text-[11px] text-canvas-text whitespace-pre-wrap">{item.custom_definition}</p>
                  )}
                  {item.summary && (
                    <p className="mt-1.5 text-[10px] text-canvas-muted whitespace-pre-wrap">
                      {item.summary}
                    </p>
                  )}
                  {item.document && <details className="mt-1.5 text-[10px] text-canvas-muted">
                    <summary className="cursor-pointer">Markdown document - version {item.document.version}</summary>
                    <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words font-sans">{item.document.content}</pre>
                  </details>}
                  {linkedContextNotice(item) && (
                    <p className="mt-1 text-[10px] text-yellow-200">{linkedContextNotice(item)}</p>
                  )}
                  {item.note && <p className="mt-1 text-[10px] text-yellow-200">{item.note}</p>}
                  {item.error && <p className="mt-1 text-[10px] text-red-400">{item.error}</p>}
                </div>
              ))}
            </div>
          )}
        </Section>

        </>}

        {shownView === 'setup' && <>
        <Section icon={<ShieldCheck size={12} className="text-canvas-accent" />} title="Permissions">
          <div className="space-y-2 text-[11px] leading-snug">
            {externallyManaged && (
              <div className="rounded-md border border-sky-500/30 bg-sky-500/10 px-2.5 py-2 text-[10px] text-sky-100">
                <p><strong>Externally managed by GitHub Copilot</strong></p>
                <p className="mt-0.5 text-sky-200">
                  Change permissions in Copilot. AI Space cannot enforce permission edits for this mirrored session.
                </p>
              </div>
            )}
            <label className="block">
              <span className="text-canvas-muted">
                {externallyManaged ? 'Permission level (not enforced here)' : 'Permission level'}
              </span>
              <select
                value={session.permission_mode}
                disabled={permissionSaving || externallyManaged}
                onChange={(event) => {
                  const nextMode = event.target.value as PermissionMode;
                  if (
                    nextMode === 'full_access' &&
                    !window.confirm(
                      'Full computer access allows commands, websites, and file changes anywhere without approval. Continue?'
                    )
                  ) {
                    return;
                  }
                  savePermissions(nextMode, session.no_ask_user === 1);
                }}
                className="mt-1 w-full rounded-md border border-canvas-border bg-canvas-bg px-2 py-1.5 text-canvas-text focus:border-canvas-accent focus:outline-none disabled:opacity-50"
              >
                {PERMISSION_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <p className={session.permission_mode === 'full_access' ? 'text-red-300' : 'text-canvas-muted'}>
              {permissionOption(session.permission_mode).description(session.cli ?? 'copilot')}
            </p>
            <label className={`flex items-start gap-2 rounded-md border border-canvas-border bg-canvas-bg px-2.5 py-2 ${
              externallyManaged ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'
            }`}>
              <input
                type="checkbox"
                checked={session.no_ask_user === 1}
                disabled={permissionSaving || externallyManaged}
                onChange={(event) =>
                  savePermissions(session.permission_mode, event.target.checked)
                }
                className="mt-0.5 accent-indigo-500"
              />
              <span>
                <span className="block text-canvas-text">Work without clarification questions</span>
                <span className="mt-0.5 block text-[10px] text-canvas-muted">
                  {cliName} makes reasonable decisions instead of pausing to ask. Permission rules still apply.
                </span>
              </span>
            </label>
            {permissionsPending && activePermission && (
              <div className="rounded-md border border-yellow-500/30 bg-yellow-500/10 px-2.5 py-2 text-[10px] text-yellow-100">
                <p><strong>Currently active:</strong> {activePermission.shortLabel}{session.active_no_ask_user === 1 ? ' · Independent' : ' · Interactive'}</p>
                <p className="mt-0.5"><strong>After restart:</strong> {permissionOption(session.permission_mode).shortLabel}{session.no_ask_user === 1 ? ' · Independent' : ' · Interactive'}</p>
                <p className="mt-1 text-yellow-200">Close this terminal and open it again to apply the change.</p>
              </div>
            )}
            {managedTerminalRuntime && !permissionsPending && activePermission && (
              <p className="text-[10px] text-canvas-muted">
                Currently active: {activePermission.shortLabel}{session.active_no_ask_user === 1 ? ' · Independent' : ' · Interactive'}
              </p>
            )}
            {managedTerminalRuntime && !activePermission && (
              <p className="text-[10px] text-yellow-200">
                Active launch settings are unavailable. Saved changes apply after you close and reopen the terminal.
              </p>
            )}
            {permissionSaving && (
              <p className="flex items-center gap-1.5 text-[10px] text-canvas-muted">
                <Loader2 size={10} className="animate-spin" /> Saving…
              </p>
            )}
            {permissionError && (
              <p className="text-[10px] text-red-400" role="alert">{permissionError}</p>
            )}
          </div>
        </Section>

        {session.kind !== 'document' && (
          <Section icon={<Terminal size={12} className="text-canvas-accent" />} title="CLI">
            <SessionCliPicker session={session} />
          </Section>
        )}

        {session.kind !== 'document' && (
          <Section icon={<Server size={12} className="text-canvas-accent" />} title="Machine">
            <SessionMachinePicker session={session} />
          </Section>
        )}

        <Section icon={<Puzzle size={12} className="text-canvas-accent" />} title="Plugins">
          <SessionPluginsSection session={session} />
        </Section>

        {session.kind !== 'document' && (
          <Section icon={<Syringe size={12} className="text-canvas-accent" />} title="Injectors">
            <SessionInjectorsSection session={session} />
          </Section>
        )}

        {session.kind !== 'document' && (
          <Section icon={<Sparkles size={12} className="text-canvas-accent" />} title="Skills">
            <SessionSkillsSection session={session} />
          </Section>
        )}

        </>}
      </div>
      </>}
    </RightPanelFrame>
  );
}
