import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlarmClock, ArrowLeft, Bell, CheckCheck, CircleAlert, CircleCheck, CircleSlash, Clock, Copy, CornerDownRight, Inbox, LayoutGrid, List,
  Loader2, Orbit, Pause, Pencil, Play, Plus, Send, Settings, Sparkles, Square, SquareTerminal, Tag, Tags, Trash2, X,
} from 'lucide-react';
import {
  continueScheduledRun, createScheduledAgent, deleteScheduledAgent, deleteScheduledRun, fetchScheduledAgent, fetchScheduledAgents,
  fetchScheduledInbox, fetchScheduledRun, markScheduledRead, openScheduledRunAsSession, openTerminal, runScheduledAgent,
  saveScheduledSettings, setScheduledAgentEnabled, stopScheduledAgent, testScheduledChannel, updateScheduledAgent,
} from '../../lib/api/api';
import { useStore } from '../../lib/state/store';
import {
  NO_TAG, dateTimeLabel, draftFromAgent, durationLabel, emptyDraft, filterByTags, groupByTag, relativeTime, resumeCommand, scheduleLabel, tagCounts,
  type DeliveryChannel, type DeliverySettingsView, type ScheduledAgent, type ScheduledAgentDetail,
  type ScheduledAgentDraft, type ScheduledRunDetail, type ScheduledRunStatus, type ScheduledRunSummary,
} from '../../lib/projects/scheduledAgents';
import { sessionCliName } from '../../lib/sessions/sessionCli';
import { MarkdownContent } from '../documents/MarkdownView';
import ScheduledAgentEditor from '../dialogs/ScheduledAgentEditor';
import AgentAvatar, { AVATAR_COLORS, AVATAR_ICONS, iconAvatar } from '../common/AgentAvatar';

type View =
  | { kind: 'inbox' }
  | { kind: 'agents' }
  | { kind: 'settings' }
  | { kind: 'agent'; agentId: string }
  | { kind: 'edit'; agentId: string | null };

const buttonClass =
  'flex items-center gap-1.5 rounded-lg border border-canvas-border px-2.5 py-1.5 text-xs text-canvas-text hover:border-canvas-accent disabled:opacity-50';

function StatusIcon({ status, size = 13 }: { status: ScheduledRunStatus | null | undefined; size?: number }) {
  if (status === 'running') return <Loader2 size={size} className="animate-spin text-sky-300" aria-label="Running" />;
  if (status === 'succeeded') return <CircleCheck size={size} className="text-emerald-400" aria-label="Succeeded" />;
  if (status === 'failed') return <CircleAlert size={size} className="text-red-400" aria-label="Failed" />;
  if (status === 'cancelled') return <CircleSlash size={size} className="text-canvas-muted" aria-label="Stopped" />;
  return <Clock size={size} className="text-canvas-muted" aria-label="Not run yet" />;
}

type Layout = 'grid' | 'list';
interface ViewPrefs { layout: Layout; groupByTag: boolean; tagFilter: string[] }
const PREFS_KEY = 'aiSpace.scheduledAgents.view';
const DEFAULT_PREFS: ViewPrefs = { layout: 'grid', groupByTag: false, tagFilter: [] };

export function loadViewPrefs(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): ViewPrefs {
  try {
    const raw = JSON.parse(storage?.getItem(PREFS_KEY) ?? 'null');
    if (!raw || typeof raw !== 'object') return DEFAULT_PREFS;
    return {
      layout: raw.layout === 'list' ? 'list' : 'grid',
      groupByTag: raw.groupByTag === true,
      tagFilter: Array.isArray(raw.tagFilter) ? raw.tagFilter.filter((t: unknown) => typeof t === 'string') : [],
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function useViewPrefs(): [ViewPrefs, (patch: Partial<ViewPrefs>) => void] {
  const [prefs, setPrefs] = useState<ViewPrefs>(() => loadViewPrefs());
  const update = useCallback((patch: Partial<ViewPrefs>) => {
    setPrefs((current) => {
      const next = { ...current, ...patch };
      try { globalThis.localStorage?.setItem(PREFS_KEY, JSON.stringify(next)); } catch { /* private mode */ }
      return next;
    });
  }, []);
  return [prefs, update];
}

function TagChip({ tag, small = false }: { tag: string; small?: boolean }) {
  return (
    <span className={`inline-flex max-w-full items-center gap-1 truncate rounded-full border border-canvas-border bg-canvas-bg/70 text-canvas-muted ${small ? 'px-1.5 text-[10px]' : 'px-2 py-0.5 text-[11px]'}`}>
      <Tag size={small ? 8 : 10} className="shrink-0" />{tag}
    </span>
  );
}

/** Which space an agent belongs to; general agents get no badge. */
function SpaceBadge({ agent, small = false }: { agent: ScheduledAgent; small?: boolean }) {
  if (!agent.tabId) return null;
  return (
    <span data-space-badge={agent.tabId} title={`Belongs to the space ${agent.tabName ?? ''}`}
      className={`inline-flex max-w-full shrink-0 items-center gap-1 truncate rounded-full border border-yellow-400/40 bg-yellow-400/10 text-yellow-200 ${small ? 'px-1.5 text-[10px]' : 'px-2 py-0.5 text-[11px]'}`}>
      <Orbit size={small ? 9 : 10} className="shrink-0" />{agent.tabName ?? 'Space'}
    </span>
  );
}

/** 'all', 'general' (no space) or a tab id. */
type SpaceFilter = string;

const STATUS_WORD: Record<ScheduledRunStatus, string> = {
  running: 'Running', succeeded: 'Done', failed: 'Failed', cancelled: 'Stopped',
};

export default function ScheduledAgentsSpace() {
  const close = useStore((s) => s.closeScheduledSpace);
  const focusRunId = useStore((s) => s.scheduledFocusRunId);
  const version = useStore((s) => s.scheduledVersion);
  const setUnread = useStore((s) => s.setScheduledUnread);
  const focusAgentId = useStore((s) => s.scheduledFocusAgentId);
  const newInTab = useStore((s) => s.scheduledNewInTab);
  const tabs = useStore((s) => s.tabs);

  const [allAgents, setAgents] = useState<ScheduledAgent[]>([]);
  const [spaceFilter, setSpaceFilter] = useState<SpaceFilter>('all');
  const agents = useMemo(
    () => spaceFilter === 'all' ? allAgents
      : spaceFilter === 'general' ? allAgents.filter((agent) => !agent.tabId)
        : allAgents.filter((agent) => agent.tabId === spaceFilter),
    [allAgents, spaceFilter]
  );
  const spaceOptions = useMemo(
    () => tabs.filter((tab) => allAgents.some((agent) => agent.tabId === tab.id) || tab.id === spaceFilter),
    [tabs, allAgents, spaceFilter]
  );
  const [settings, setSettings] = useState<DeliverySettingsView | null>(null);
  const [unread, setLocalUnread] = useState(0);
  const [view, setView] = useState<View>({ kind: 'inbox' });
  const [selectedRunId, setSelectedRunId] = useState<string | null>(focusRunId);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const [prefs, setPrefs] = useViewPrefs();
  const knownTags = useMemo(() => tagCounts(agents).map((entry) => entry.tag), [agents]);
  // Drop filters for tags nobody uses any more.
  const activeFilter = useMemo(
    () => prefs.tagFilter.filter((tag) => knownTags.some((known) => known.toLowerCase() === tag.toLowerCase())),
    [prefs.tagFilter, knownTags],
  );
  const toggleAgent = async (agent: ScheduledAgent) => { await setScheduledAgentEnabled(agent.id, !agent.enabled); void loadOverview(); };

  const loadOverview = useCallback(async (signal?: AbortSignal) => {
    try {
      const overview = await fetchScheduledAgents(signal);
      if (signal?.aborted) return;
      setAgents(overview.agents);
      setSettings(overview.settings);
      setLocalUnread(overview.unread);
      setUnread(overview.unread);
      setLoadError(null);
    } catch (error) {
      if (!signal?.aborted) setLoadError((error as Error).message);
    }
  }, [setUnread]);

  useEffect(() => {
    const controller = new AbortController();
    void loadOverview(controller.signal);
    return () => controller.abort();
  }, [loadOverview, version]);

  // Keep "in 3 h" labels fresh.
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!focusRunId) return;
    setSelectedRunId(focusRunId);
    void fetchScheduledRun(focusRunId)
      .then((run) => setView({ kind: 'agent', agentId: run.agentId }))
      .catch(() => setView({ kind: 'inbox' }));
  }, [focusRunId]);

  useEffect(() => {
    if (!focusAgentId) return;
    setSelectedRunId(null);
    setView({ kind: 'agent', agentId: focusAgentId });
  }, [focusAgentId]);

  useEffect(() => {
    if (newInTab) setView({ kind: 'edit', agentId: null });
  }, [newInTab]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && view.kind !== 'edit') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close, view.kind]);

  const openAgent = (agentId: string, runId: string | null = null) => {
    setSelectedRunId(runId);
    setView({ kind: 'agent', agentId });
  };

  const editingAgent = view.kind === 'edit' && view.agentId ? allAgents.find((a) => a.id === view.agentId) ?? null : null;

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-canvas-bg text-canvas-text" role="dialog" aria-label="Scheduled agents">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-canvas-border bg-canvas-surface px-4">
        <AlarmClock size={17} className="text-canvas-accent" />
        <h1 className="text-sm font-semibold">Scheduled agents</h1>
        <span className="hidden truncate text-xs text-canvas-muted md:inline">Agents that run on their own and tell you when something needs you.</span>
        <button onClick={close} className="ml-auto rounded p-1.5 text-canvas-muted hover:bg-canvas-bg hover:text-canvas-text" aria-label="Close scheduled agents">
          <X size={16} />
        </button>
      </header>

      <div className="flex min-h-0 flex-1 max-md:flex-col">
        <aside className="flex w-72 shrink-0 flex-col border-r border-canvas-border bg-canvas-surface/60 max-md:max-h-[40dvh] max-md:w-full max-md:overflow-y-auto max-md:border-b max-md:border-r-0" aria-label="Agents">
          <nav className="space-y-0.5 p-2">
            <SideButton active={view.kind === 'inbox'} onClick={() => setView({ kind: 'inbox' })} icon={<Inbox size={14} />} label="Inbox"
              badge={unread > 0 ? unread : undefined} />
            <SideButton active={view.kind === 'agents'} onClick={() => setView({ kind: 'agents' })} icon={<LayoutGrid size={14} />} label="All agents"
              badge={allAgents.length || undefined} muted />
            <SideButton active={view.kind === 'settings'} onClick={() => setView({ kind: 'settings' })} icon={<Settings size={14} />} label="Delivery settings" />
          </nav>
          <div className="flex items-center justify-between border-t border-canvas-border px-3 pb-1 pt-3">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-canvas-muted">Agents ({agents.length})</span>
            <select aria-label="Filter by space" value={spaceFilter} onChange={(e) => setSpaceFilter(e.target.value)}
              className="ml-auto mr-1 max-w-[7.5rem] truncate rounded border border-canvas-border bg-canvas-bg px-1 py-0.5 text-[11px] text-canvas-muted">
              <option value="all">All spaces</option>
              <option value="general">General (no space)</option>
              {spaceOptions.map((tab) => <option key={tab.id} value={tab.id}>Space: {tab.name}</option>)}
            </select>
            <button onClick={() => setView({ kind: 'edit', agentId: null })} className="flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-canvas-accent hover:bg-canvas-accent/10">
              <Plus size={13} /> New
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {agents.length === 0 && allAgents.length > 0 && (
              <p className="px-2 py-4 text-xs leading-5 text-canvas-muted">No agents here. Pick another space above.</p>
            )}
            {allAgents.length === 0 && (
              <p className="px-2 py-4 text-xs leading-5 text-canvas-muted">
                No agents yet. Press <b>New</b> and start from a template, like the stale PR reminder.
              </p>
            )}
            {(prefs.groupByTag ? groupByTag(filterByTags(agents, activeFilter)) : [{ tag: '', agents: filterByTags(agents, activeFilter) }]).map((group) => (
              <div key={group.tag || 'all'} className="mb-2">
                {group.tag && (
                  <div className="flex items-center gap-1 px-2 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wide text-canvas-muted">
                    <Tag size={9} /> {group.tag} <span className="font-normal">({group.agents.length})</span>
                  </div>
                )}
                <ul className="space-y-1">
                  {group.agents.map((agent) => (
                    <li key={agent.id}>
                      <AgentRow agent={agent} active={(view.kind === 'agent' || view.kind === 'edit') && view.agentId === agent.id}
                        onOpen={() => openAgent(agent.id)} onToggle={() => void toggleAgent(agent)} />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            {agents.length > 0 && activeFilter.length > 0 && (
              <button onClick={() => setPrefs({ tagFilter: [] })} className="mx-2 mt-1 text-[11px] text-canvas-accent hover:underline">
                Showing {activeFilter.join(', ')} only · show all
              </button>
            )}
          </div>
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto">
          {loadError && <div role="alert" className="m-4 rounded-md border border-red-500/40 bg-red-500/10 p-2 text-xs text-red-200">{loadError}</div>}
          {view.kind === 'inbox' && (
            <InboxView version={version} onOpen={(run) => openAgent(run.agentId, run.id)} onUnread={(n) => { setLocalUnread(n); setUnread(n); }} />
          )}
          {view.kind === 'agents' && (
            <AgentsOverview
              agents={agents}
              prefs={prefs}
              tagFilter={activeFilter}
              knownTags={knownTags}
              onPrefs={setPrefs}
              onOpen={(agent) => openAgent(agent.id)}
              onToggle={(agent) => void toggleAgent(agent)}
              onRun={async (agent) => { const run = await runScheduledAgent(agent.id); void loadOverview(); openAgent(agent.id, run.id); }}
              onNew={() => setView({ kind: 'edit', agentId: null })}
            />
          )}
          {view.kind === 'settings' && settings && (
            <DeliverySettingsPanel settings={settings} onSaved={(next) => setSettings(next)} />
          )}
          {view.kind === 'agent' && (
            <AgentView
              key={view.agentId}
              agentId={view.agentId}
              version={version}
              selectedRunId={selectedRunId}
              onSelectRun={setSelectedRunId}
              onEdit={() => setView({ kind: 'edit', agentId: view.agentId })}
              onDeleted={() => { setView({ kind: 'inbox' }); void loadOverview(); }}
              onChanged={() => void loadOverview()}
            />
          )}
          {view.kind === 'edit' && (
            <EditView
              key={view.agentId ?? 'new'}
              agent={editingAgent}
              settings={settings}
              knownTags={knownTags}
              defaultTabId={newInTab}
              onCancel={() => setView(view.agentId ? { kind: 'agent', agentId: view.agentId } : { kind: 'inbox' })}
              onSaved={(agent) => { void loadOverview(); openAgent(agent.id); }}
              onOpenSettings={() => setView({ kind: 'settings' })}
            />
          )}
        </main>
      </div>
    </div>
  );
}

function SideButton({ active, onClick, icon, label, badge, muted = false }: {
  active: boolean; onClick: () => void; icon: React.ReactNode; label: string; badge?: number; muted?: boolean;
}) {
  return (
    <button onClick={onClick} aria-current={active ? 'page' : undefined}
      className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-sm ${active ? 'bg-canvas-accent/20 text-canvas-text' : 'text-canvas-muted hover:bg-canvas-bg hover:text-canvas-text'}`}>
      {icon}<span className="flex-1 text-left">{label}</span>
      {badge !== undefined && <span className={`rounded-full px-1.5 text-[10px] font-semibold ${muted ? 'bg-canvas-border text-canvas-muted' : 'bg-canvas-accent text-white'}`}>{badge}</span>}
    </button>
  );
}

function AgentRow({ agent, active, onOpen, onToggle }: {
  agent: ScheduledAgent; active: boolean; onOpen: () => void; onToggle: () => void;
}) {
  const status = agent.running ? 'running' : agent.lastRun?.status;
  const next = agent.running ? 'Running now'
    : !agent.enabled ? 'Paused'
      : agent.nextRunAt ? `Next ${relativeTime(agent.nextRunAt)}${agent.nextRunPick ? ' (agent picked)' : ''}` : 'Manual';
  return (
    <div className={`group flex items-start gap-2 rounded-lg border px-2.5 py-2 ${active ? 'border-canvas-accent bg-canvas-accent/10' : 'border-transparent hover:border-canvas-border hover:bg-canvas-bg/60'}`}>
      <AgentAvatar avatar={agent.avatar} seed={agent.id} name={agent.name} size={30} className={`mt-0.5 ${agent.enabled ? '' : 'opacity-60'}`} />
      <button onClick={onOpen} className="min-w-0 flex-1 text-left" aria-label={`Open agent ${agent.name}`}>
        <div className="flex items-center gap-1.5">
          <StatusIcon status={status} />
          <span className={`truncate text-sm font-medium ${agent.enabled ? '' : 'text-canvas-muted'}`}>{agent.name}</span>
        </div>
        <div className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-canvas-muted"><span className="truncate">{scheduleLabel(agent.schedule)}</span><SpaceBadge agent={agent} small /></div>
        <div className={`text-[11px] ${agent.enabled ? 'text-canvas-accent' : 'text-amber-300/80'}`}>{next}</div>
      </button>
      {agent.schedule.kind !== 'manual' && (
        <button
          role="switch" aria-checked={agent.enabled} aria-label={`${agent.enabled ? 'Pause' : 'Resume'} ${agent.name}`}
          title={agent.enabled ? 'Pause schedule' : 'Resume schedule'}
          onClick={onToggle}
          className={`mt-1 h-4 w-7 shrink-0 rounded-full p-0.5 transition ${agent.enabled ? 'bg-canvas-accent' : 'bg-canvas-border'}`}
        >
          <span className={`block h-3 w-3 rounded-full bg-white transition ${agent.enabled ? 'translate-x-3' : ''}`} />
        </button>
      )}
    </div>
  );
}

function InboxView({ version, onOpen, onUnread }: {
  version: number; onOpen: (run: ScheduledRunSummary) => void; onUnread: (count: number) => void;
}) {
  const [items, setItems] = useState<ScheduledRunSummary[] | null>(null);
  const onUnreadRef = useRef(onUnread);
  onUnreadRef.current = onUnread;
  useEffect(() => {
    const controller = new AbortController();
    void fetchScheduledInbox(controller.signal).then((inbox) => {
      if (controller.signal.aborted) return;
      setItems(inbox.items);
      onUnreadRef.current(inbox.unread);
    }).catch(() => {});
    return () => controller.abort();
  }, [version]);

  const open = async (run: ScheduledRunSummary) => {
    if (!run.read) {
      setItems((list) => list?.map((item) => item.id === run.id ? { ...item, read: true } : item) ?? null);
      onUnread(await markScheduledRead({ runIds: [run.id] }));
    }
    onOpen(run);
  };
  const markAll = async () => {
    setItems((list) => list?.map((item) => ({ ...item, read: true })) ?? null);
    onUnread(await markScheduledRead({ all: true }));
  };

  return (
    <section className="mx-auto max-w-3xl p-6" aria-label="Inbox">
      <div className="mb-4 flex items-center gap-2">
        <Bell size={16} className="text-canvas-accent" />
        <h2 className="text-lg font-semibold">Inbox</h2>
        <button onClick={markAll} className={`${buttonClass} ml-auto`} disabled={!items?.some((item) => !item.read)}>
          <CheckCheck size={13} /> Mark all read
        </button>
      </div>
      {items === null ? <Loader2 className="animate-spin text-canvas-muted" size={16} /> : items.length === 0 ? (
        <p className="text-sm text-canvas-muted">Nothing yet. When an agent finds something for you, it shows up here.</p>
      ) : (
        <ul className="space-y-2">
          {items.map((run) => (
            <li key={run.id}>
              <button onClick={() => void open(run)} aria-label={`Open message from ${run.agentName}`}
                className={`flex w-full items-start gap-3 rounded-lg border p-3 text-left hover:border-canvas-accent ${run.read ? 'border-canvas-border bg-canvas-surface/40' : 'border-canvas-accent/60 bg-canvas-accent/10'}`}>
                <span className="relative mt-0.5">
                  <AgentAvatar avatar={run.agentAvatar} seed={run.agentId} name={run.agentName ?? 'Agent'} size={30} />
                  <span className="absolute -bottom-1 -right-1 rounded-full bg-canvas-bg p-px"><StatusIcon status={run.status} size={12} /></span>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className={`text-sm ${run.read ? '' : 'font-semibold'}`}>{run.agentName}</span>
                    {!run.read && <span className="h-1.5 w-1.5 rounded-full bg-canvas-accent" aria-label="Unread" />}
                    <span className="ml-auto text-[11px] text-canvas-muted" title={dateTimeLabel(run.finishedAt ?? run.startedAt)}>
                      {relativeTime(run.finishedAt ?? run.startedAt)}
                    </span>
                  </span>
                  <span className="mt-1 block whitespace-pre-wrap text-xs leading-5 text-canvas-muted">
                    {run.message || run.error || 'Finished.'}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function AgentView({ agentId, version, selectedRunId, onSelectRun, onEdit, onDeleted, onChanged }: {
  agentId: string; version: number; selectedRunId: string | null;
  onSelectRun: (runId: string | null) => void; onEdit: () => void; onDeleted: () => void; onChanged: () => void;
}) {
  const [agent, setAgent] = useState<ScheduledAgentDetail | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchScheduledAgent(agentId, controller.signal)
      .then((detail) => { if (!controller.signal.aborted) { setAgent(detail); setError(null); } })
      .catch((err) => { if (!controller.signal.aborted) setError((err as Error).message); });
    return () => controller.abort();
  }, [agentId, version]);

  const runId = selectedRunId ?? agent?.runs[0]?.id ?? null;

  const act = async (label: string, action: () => Promise<unknown>) => {
    setBusy(label);
    setError(null);
    try {
      await action();
      onChanged();
      setAgent(await fetchScheduledAgent(agentId));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (!agent) {
    return <div className="p-6">{error ? <p role="alert" className="text-sm text-red-300">{error}</p> : <Loader2 className="animate-spin text-canvas-muted" size={16} />}</div>;
  }

  return (
    <section className="flex min-h-full flex-col" aria-label={`Agent ${agent.name}`}>
      <div className="border-b border-canvas-border p-5 max-sm:p-3">
        <div className="flex flex-wrap items-start gap-3">
          <AgentAvatar avatar={agent.avatar} seed={agent.id} name={agent.name} size={44} />
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold">{agent.name}</h2>
            {(agent.tags.length > 0 || agent.tabId) && (
              <div className="mb-1 mt-0.5 flex flex-wrap gap-1" aria-label="Tags"><SpaceBadge agent={agent} />{agent.tags.map((tag) => <TagChip key={tag} tag={tag} />)}</div>
            )}
            {agent.description && <p className="text-sm text-canvas-muted">{agent.description}</p>}
            <p className="mt-1 text-xs text-canvas-muted">
              <Clock size={11} className="mr-1 inline" />
              {scheduleLabel(agent.schedule)}
              {!agent.enabled && agent.schedule.kind !== 'manual' && <span className="ml-2 text-amber-300">Paused</span>}
            </p>
            {agent.tabId && (
              <p data-agent-links-hint className="mt-1 text-[11px] text-canvas-muted">
                On the map, draw a line from this agent's card to a database, document, function, queue, group chat or session to give its runs access. Messages and triggers sent to the card wake it.
              </p>
            )}
          </div>
          <div className="flex flex-wrap justify-end gap-1.5">
            {agent.running ? (
              <button className={buttonClass} disabled={!!busy} onClick={() => void act('stop', () => stopScheduledAgent(agent.id))}>
                <Square size={13} /> Stop
              </button>
            ) : (
              <button className={`${buttonClass} border-canvas-accent bg-canvas-accent/20`} disabled={!!busy}
                onClick={() => void act('run', async () => { const run = await runScheduledAgent(agent.id); onSelectRun(run.id); })}>
                {busy === 'run' ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />} Run now
              </button>
            )}
            {agent.schedule.kind !== 'manual' && (
              <button className={buttonClass} disabled={!!busy} onClick={() => void act('toggle', () => setScheduledAgentEnabled(agent.id, !agent.enabled))}>
                {agent.enabled ? <><Pause size={13} /> Pause</> : <><Play size={13} /> Resume</>}
              </button>
            )}
            <button className={buttonClass} disabled={!!busy} onClick={onEdit}><Pencil size={13} /> Edit</button>
            <button className={`${buttonClass} hover:border-red-400 hover:text-red-300`} disabled={!!busy}
              onClick={() => {
                if (!window.confirm(`Delete "${agent.name}" and all its run history?`)) return;
                setBusy('delete');
                void deleteScheduledAgent(agent.id)
                  .then(onDeleted)
                  .catch((err) => { setError((err as Error).message); setBusy(null); });
              }}>
              <Trash2 size={13} /> Delete
            </button>
          </div>
        </div>
        {error && <p role="alert" className="mt-2 text-xs text-red-300">{error}</p>}
      </div>

      <div className="flex min-h-0 flex-1 max-md:flex-col max-md:overflow-y-auto">
        <div className="w-72 shrink-0 space-y-5 overflow-y-auto border-r border-canvas-border p-4 max-md:w-full max-md:overflow-visible max-md:border-b max-md:border-r-0">
          <div>
            <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-canvas-muted">Upcoming</h3>
            {!agent.enabled || agent.upcoming.length === 0 ? (
              <p className="text-xs text-canvas-muted">{agent.schedule.kind === 'manual' ? 'Manual only. Press Run now.' : 'Paused. Nothing planned.'}</p>
            ) : (
              <ul className="space-y-1">
                {agent.upcoming.map((when, index) => (
                  <li key={when} className="flex justify-between text-xs">
                    <span className="flex items-center gap-1">
                      {dateTimeLabel(when)}
                      {index === 0 && agent.nextRunPick && <Sparkles size={11} className="text-canvas-accent" aria-label="Picked by the agent" />}
                    </span>
                    <span className="text-canvas-muted">{relativeTime(when)}</span>
                  </li>
                ))}
              </ul>
            )}
            {agent.enabled && agent.nextRunPick && (
              <p className="mt-1.5 text-[11px] text-canvas-muted" aria-label="Agent picked the next run">
                <Sparkles size={10} className="mr-1 inline text-canvas-accent" />
                The agent picked the next run{agent.nextRunPick.reason ? `: ${agent.nextRunPick.reason}` : '.'}
              </p>
            )}
            {agent.enabled && agent.dynamicSchedule && !agent.nextRunPick && agent.schedule.kind !== 'manual' && (
              <p className="mt-1.5 text-[11px] text-canvas-muted">The agent can move its next run after each run.</p>
            )}
          </div>
          <div>
            <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-canvas-muted">History</h3>
            {agent.runs.length === 0 ? <p className="text-xs text-canvas-muted">No runs yet.</p> : (
              <ul className="space-y-1" aria-label="Run history">
                {agent.runs.map((run) => (
                  <li key={run.id}>
                    <button onClick={() => onSelectRun(run.id)} aria-current={run.id === runId ? 'true' : undefined}
                      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs ${run.id === runId ? 'bg-canvas-accent/20' : 'hover:bg-canvas-surface'}`}>
                      {run.followUp && <CornerDownRight size={11} className="shrink-0 text-canvas-muted" aria-label="Follow-up" />}
                      <StatusIcon status={run.status} />
                      <span className="min-w-0 flex-1">
                        <span className="block">{dateTimeLabel(run.startedAt)}</span>
                        <span className="block truncate text-[10px] text-canvas-muted" title={run.followUp ?? undefined}>
                          {STATUS_WORD[run.status]} · {runOrigin(run)} · {durationLabel(run.startedAt, run.finishedAt)}
                        </span>
                      </span>
                      {run.notify && <Bell size={11} className="text-canvas-accent" aria-label="Notified you" />}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <details>
            <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wide text-canvas-muted">Instructions</summary>
            <div className="mt-2 rounded-md border border-canvas-border bg-canvas-surface/40 p-2 text-xs">
              <MarkdownContent content={agent.instructions} compact />
            </div>
          </details>
        </div>
        <div className="min-w-0 flex-1 overflow-y-auto">
          {runId ? <RunView runId={runId} version={version} onDeleted={() => { onSelectRun(null); void act('refresh', async () => {}); }}
            onContinued={(next) => { onSelectRun(next); void act('refresh', async () => {}); }} />
            : <p className="p-6 text-sm text-canvas-muted">Press <b>Run now</b> to try the agent.</p>}
        </div>
      </div>
    </section>
  );
}

function runOrigin(run: ScheduledRunSummary): string {
  if (run.followUp) return 'follow-up';
  if (run.wokenBy) return `woken by ${run.wokenBy}`;
  return run.trigger === 'manual' ? 'by you' : 'scheduled';
}

function RunView({ runId, version, onDeleted, onContinued }: {
  runId: string; version: number; onDeleted: () => void; onContinued: (runId: string) => void;
}) {
  const [run, setRun] = useState<ScheduledRunDetail | null>(null);
  const [copied, setCopied] = useState(false);
  const [request, setRequest] = useState('');
  const [pending, setPending] = useState<'continue' | 'open' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const activeTabId = useStore((s) => s.activeTabId);

  useEffect(() => { setRequest(''); setActionError(null); }, [runId]);

  const sendFollowUp = async () => {
    if (!request.trim() || pending) return;
    setPending('continue');
    setActionError(null);
    try {
      const next = await continueScheduledRun(runId, request.trim());
      setRequest('');
      onContinued(next.id);
    } catch (error) {
      setActionError((error as Error).message);
    } finally {
      setPending(null);
    }
  };

  const openAsSession = async () => {
    if (pending) return;
    setPending('open');
    setActionError(null);
    try {
      const { session } = await openScheduledRunAsSession(runId, activeTabId);
      const store = useStore.getState();
      store.addSession(session);
      try {
        await openTerminal(session.id);
      } catch (error) {
        setActionError(`"${session.name}" is on the canvas, but its terminal did not open: ${(error as Error).message}`);
        return;
      }
      if (session.tab_id) store.setActiveTab(session.tab_id);
      store.closeScheduledSpace();
      store.focusSession(session.id);
    } catch (error) {
      setActionError((error as Error).message);
    } finally {
      setPending(null);
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    const load = () => fetchScheduledRun(runId, controller.signal)
      .then((next) => { if (!controller.signal.aborted) setRun(next); })
      .catch(() => {});
    void load();
    // Activity is saved every few seconds while running; events only fire on start and finish.
    const timer = setInterval(() => { if (run?.status === 'running' || !run) void load(); }, 3000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [runId, version, run?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!run || run.id !== runId) return <div className="p-6"><Loader2 className="animate-spin text-canvas-muted" size={16} /></div>;
  const resume = resumeCommand(run);
  const deliveries = Object.entries(run.delivery ?? {});

  return (
    <article className="space-y-4 p-6" aria-label="Run output">
      <div className="flex items-center gap-2 text-sm">
        <StatusIcon status={run.status} size={15} />
        <span className="font-medium">{STATUS_WORD[run.status]}</span>
        <span className="text-xs text-canvas-muted">
          {dateTimeLabel(run.startedAt)} · {durationLabel(run.startedAt, run.finishedAt)} · {run.followUp ? 'follow-up' : run.wokenBy ? `woken by ${run.wokenBy}` : run.trigger === 'manual' ? 'started by you' : 'scheduled'}
        </span>
        {run.status !== 'running' && (
          <button className="ml-auto rounded p-1 text-canvas-muted hover:text-red-300" title="Delete this run" aria-label="Delete this run"
            onClick={() => { if (window.confirm('Delete this run?')) void deleteScheduledRun(run.id).then(onDeleted); }}>
            <Trash2 size={13} />
          </button>
        )}
      </div>

      {run.followUp && (
        <div className="rounded-lg border border-canvas-border bg-canvas-surface/40 p-3 text-sm" aria-label="Your request">
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-canvas-muted">You asked</div>
          <div className="whitespace-pre-wrap">{run.followUp}</div>
        </div>
      )}

      {run.message && (
        <div className="rounded-lg border border-canvas-accent/50 bg-canvas-accent/10 p-3 text-sm">
          <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-canvas-accent"><Bell size={11} /> Message to you</div>
          <div className="whitespace-pre-wrap">{run.message}</div>
        </div>
      )}
      {run.error && <div role="alert" className="whitespace-pre-wrap rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-200">{run.error}</div>}

      {run.status === 'running' && (
        <div className="rounded-lg border border-canvas-border p-3">
          <div className="mb-2 flex items-center gap-2 text-xs text-sky-300"><Loader2 size={12} className="animate-spin" /> Working…</div>
          <ActivityList activity={run.activity} />
        </div>
      )}

      {run.output && (
        <div className="rounded-lg border border-canvas-border bg-canvas-surface/40 p-4">
          <MarkdownContent content={run.output} />
        </div>
      )}

      {run.nextRunNote && (
        <div className="flex items-start gap-1.5 text-xs text-canvas-muted" aria-label="Next run choice">
          <Sparkles size={12} className="mt-0.5 shrink-0 text-canvas-accent" />
          <span>
            {run.nextRunPick
              ? <>Next run picked by the agent: <span className="text-canvas-text">{dateTimeLabel(run.nextRunPick)}</span> — {run.nextRunNote}</>
              : <>Next run: {run.nextRunNote}</>}
          </span>
        </div>
      )}

      {run.status !== 'running' && run.activity.length > 0 && (
        <details className="rounded-lg border border-canvas-border p-3">
          <summary className="cursor-pointer text-xs text-canvas-muted">What it did ({run.activity.length} steps)</summary>
          <div className="mt-2"><ActivityList activity={run.activity} /></div>
        </details>
      )}

      {deliveries.length > 0 && (
        <div className="text-xs text-canvas-muted">
          <span className="font-semibold">Sent to: </span>
          {deliveries.map(([channel, result]) => (
            <span key={channel} className="mr-3"><span className="text-canvas-text">{channel}</span> — {result}</span>
          ))}
        </div>
      )}

      {run.copilotSessionId && run.status !== 'running' && (
        <section className="space-y-2 rounded-lg border border-canvas-border p-3" aria-label="Keep going">
          <div className="flex items-center gap-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-canvas-muted">Keep going</h3>
            <button className={`${buttonClass} ml-auto`} disabled={!!pending} onClick={() => void openAsSession()}
              title={`Add this run to the canvas as a session and open its ${sessionCliName(run.cli)} chat in a terminal`}>
              {pending === 'open' ? <Loader2 size={13} className="animate-spin" /> : <SquareTerminal size={13} />} Open as session
            </button>
          </div>
          <textarea
            value={request}
            onChange={(event) => setRequest(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void sendFollowUp(); }
            }}
            rows={2}
            maxLength={16000}
            placeholder={`Ask ${run.agentName ?? 'the agent'} to continue or do something else…`}
            aria-label="Ask the agent to continue"
            className="w-full resize-y rounded-md border border-canvas-border bg-canvas-bg px-2 py-1.5 text-sm text-canvas-text placeholder:text-canvas-muted focus:border-canvas-accent focus:outline-none"
          />
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-canvas-muted">
              It works in the background in the same conversation; the answer shows up here as a new run.
            </span>
            <button className={`${buttonClass} ml-auto border-canvas-accent bg-canvas-accent/20`} disabled={!request.trim() || !!pending}
              onClick={() => void sendFollowUp()} title="Send (Ctrl or ⌘ + Enter)">
              {pending === 'continue' ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />} Send
            </button>
          </div>
          {actionError && <p role="alert" className="text-xs text-red-300">{actionError}</p>}
        </section>
      )}

      {resume && (
        <div className="flex items-center gap-2 rounded-md border border-canvas-border bg-canvas-bg px-2 py-1.5 text-[11px] text-canvas-muted">
          <span className="shrink-0">Continue this run in a terminal:</span>
          <code className="min-w-0 flex-1 truncate text-canvas-text" title={resume}>{resume}</code>
          <button className="rounded p-1 hover:text-canvas-text" aria-label="Copy resume command"
            onClick={() => { void navigator.clipboard?.writeText(resume); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
            {copied ? <CheckCheck size={12} /> : <Copy size={12} />}
          </button>
        </div>
      )}
    </article>
  );
}

function ActivityList({ activity }: { activity: string[] }) {
  if (activity.length === 0) return <p className="text-xs text-canvas-muted">Starting…</p>;
  return (
    <ol className="space-y-0.5 font-mono text-[11px] text-canvas-muted">
      {activity.slice(-40).map((line, index) => <li key={index} className="truncate" title={line}>{line}</li>)}
    </ol>
  );
}

function AgentsOverview({ agents, prefs, tagFilter, knownTags, onPrefs, onOpen, onToggle, onRun, onNew }: {
  agents: ScheduledAgent[]; prefs: ViewPrefs; tagFilter: string[]; knownTags: string[];
  onPrefs: (patch: Partial<ViewPrefs>) => void; onOpen: (agent: ScheduledAgent) => void;
  onToggle: (agent: ScheduledAgent) => void; onRun: (agent: ScheduledAgent) => Promise<void>; onNew: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const counts = useMemo(() => tagCounts(agents), [agents]);
  const visible = useMemo(() => filterByTags(agents, tagFilter), [agents, tagFilter]);
  const groups = prefs.groupByTag ? groupByTag(visible) : [{ tag: '', agents: visible }];
  const isOn = (tag: string) => tagFilter.some((t) => t.toLowerCase() === tag.toLowerCase());
  const toggleTag = (tag: string) => onPrefs({ tagFilter: isOn(tag) ? tagFilter.filter((t) => t.toLowerCase() !== tag.toLowerCase()) : [...tagFilter, tag] });
  const run = (agent: ScheduledAgent) => { setError(null); void onRun(agent).catch((err) => setError((err as Error).message)); };
  const segment = (active: boolean) =>
    `flex items-center gap-1 px-2.5 py-1.5 text-xs ${active ? 'bg-canvas-accent/25 text-canvas-text' : 'text-canvas-muted hover:text-canvas-text'}`;

  return (
    <section className="p-6" aria-label="All agents">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <LayoutGrid size={16} className="text-canvas-accent" />
        <h2 className="text-lg font-semibold">All agents</h2>
        <span className="text-xs text-canvas-muted">{visible.length === agents.length ? agents.length : `${visible.length} of ${agents.length}`}</span>
        <div className="ml-auto flex items-center gap-2">
          <div role="radiogroup" aria-label="Layout" className="flex overflow-hidden rounded-lg border border-canvas-border">
            <button role="radio" aria-checked={prefs.layout === 'grid'} onClick={() => onPrefs({ layout: 'grid' })} className={segment(prefs.layout === 'grid')}>
              <LayoutGrid size={13} /> Grid
            </button>
            <button role="radio" aria-checked={prefs.layout === 'list'} onClick={() => onPrefs({ layout: 'list' })} className={`${segment(prefs.layout === 'list')} border-l border-canvas-border`}>
              <List size={13} /> List
            </button>
          </div>
          <button aria-pressed={prefs.groupByTag} onClick={() => onPrefs({ groupByTag: !prefs.groupByTag })}
            className={`${buttonClass} ${prefs.groupByTag ? 'border-canvas-accent bg-canvas-accent/20' : ''}`}>
            <Tags size={13} /> Group by tag
          </button>
          <button onClick={onNew} className={`${buttonClass} border-canvas-accent bg-canvas-accent/20`}><Plus size={13} /> New agent</button>
        </div>
      </div>

      {counts.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-1.5" aria-label="Filter by tag">
          <button onClick={() => onPrefs({ tagFilter: [] })} aria-pressed={tagFilter.length === 0}
            className={`rounded-full border px-2.5 py-0.5 text-xs ${tagFilter.length === 0 ? 'border-canvas-accent bg-canvas-accent/20 text-canvas-text' : 'border-canvas-border text-canvas-muted hover:text-canvas-text'}`}>
            All
          </button>
          {counts.map(({ tag, count }) => (
            <button key={tag} onClick={() => toggleTag(tag)} aria-pressed={isOn(tag)} aria-label={`Filter tag ${tag}`}
              className={`flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs ${isOn(tag) ? 'border-canvas-accent bg-canvas-accent/20 text-canvas-text' : 'border-canvas-border text-canvas-muted hover:text-canvas-text'}`}>
              <Tag size={10} /> {tag} <span className="opacity-70">{count}</span>
            </button>
          ))}
        </div>
      )}
      {error && <p role="alert" className="mb-3 text-xs text-red-300">{error}</p>}

      {agents.length === 0 ? (
        <p className="text-sm text-canvas-muted">No agents yet. Press <b>New agent</b> to create one from a template.</p>
      ) : visible.length === 0 ? (
        <p className="text-sm text-canvas-muted">No agent has the tags {tagFilter.join(', ')}.</p>
      ) : groups.map((group) => (
        <div key={group.tag || 'all'} className="mb-6" aria-label={group.tag ? `Group ${group.tag}` : undefined} role={group.tag ? 'group' : undefined}>
          {group.tag && (
            <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-canvas-muted">
              <Tag size={11} className={group.tag === NO_TAG ? '' : 'text-canvas-accent'} /> {group.tag}
              <span className="font-normal">({group.agents.length})</span>
            </h3>
          )}
          {prefs.layout === 'grid' ? (
            <ul className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(250px,1fr))]">
              {group.agents.map((agent) => (
                <li key={agent.id}><AgentCard agent={agent} onOpen={() => onOpen(agent)} onToggle={() => onToggle(agent)} onRun={() => run(agent)} /></li>
              ))}
            </ul>
          ) : (
            <ul className="divide-y divide-canvas-border overflow-hidden rounded-lg border border-canvas-border">
              {group.agents.map((agent) => (
                <li key={agent.id}><AgentListItem agent={agent} onOpen={() => onOpen(agent)} onToggle={() => onToggle(agent)} onRun={() => run(agent)} /></li>
              ))}
            </ul>
          )}
        </div>
      ))}
      {knownTags.length === 0 && agents.length > 0 && (
        <p className="text-xs text-canvas-muted">Tip: add tags to agents (Edit → Tags) to filter and group them here.</p>
      )}
    </section>
  );
}

function agentState(agent: ScheduledAgent): { status: ScheduledRunStatus | undefined; next: string; tone: string } {
  const status = agent.running ? 'running' : agent.lastRun?.status;
  if (agent.running) return { status, next: 'Running now', tone: 'text-sky-300' };
  if (agent.schedule.kind === 'manual') return { status, next: 'Manual only', tone: 'text-canvas-muted' };
  if (!agent.enabled) return { status, next: 'Paused', tone: 'text-amber-300/80' };
  return { status, next: agent.nextRunAt ? `Next ${relativeTime(agent.nextRunAt)}${agent.nextRunPick ? ' (agent picked)' : ''}` : 'Not planned', tone: 'text-canvas-accent' };
}

function lastRunLabel(agent: ScheduledAgent): string {
  if (!agent.lastRun) return 'Never ran';
  return `${STATUS_WORD[agent.lastRun.status]} ${relativeTime(agent.lastRun.finished_at ?? agent.lastRun.started_at)}`;
}

function AgentActions({ agent, onToggle, onRun }: { agent: ScheduledAgent; onToggle: () => void; onRun: () => void }) {
  return (
    <div className="flex items-center gap-1.5">
      <button onClick={(e) => { e.stopPropagation(); onRun(); }} disabled={agent.running} aria-label={`Run ${agent.name} now`} title="Run now"
        className="rounded-md border border-canvas-border p-1 text-canvas-muted hover:border-canvas-accent hover:text-canvas-text disabled:opacity-40">
        {agent.running ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
      </button>
      {agent.schedule.kind !== 'manual' && (
        <button role="switch" aria-checked={agent.enabled} aria-label={`${agent.enabled ? 'Pause' : 'Resume'} ${agent.name}`}
          title={agent.enabled ? 'Pause schedule' : 'Resume schedule'} onClick={(e) => { e.stopPropagation(); onToggle(); }}
          className={`h-4 w-7 shrink-0 rounded-full p-0.5 transition ${agent.enabled ? 'bg-canvas-accent' : 'bg-canvas-border'}`}>
          <span className={`block h-3 w-3 rounded-full bg-white transition ${agent.enabled ? 'translate-x-3' : ''}`} />
        </button>
      )}
    </div>
  );
}

function AgentCard({ agent, onOpen, onToggle, onRun }: { agent: ScheduledAgent; onOpen: () => void; onToggle: () => void; onRun: () => void }) {
  const state = agentState(agent);
  return (
    <div role="button" tabIndex={0} onClick={onOpen} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(); }} aria-label={`Open agent ${agent.name}`}
      data-agent-card={agent.id}
      className="flex h-full cursor-pointer flex-col rounded-xl border border-canvas-border bg-canvas-surface/60 p-3.5 transition hover:border-canvas-accent hover:bg-canvas-surface">
      <div className="flex items-start gap-3">
        <AgentAvatar avatar={agent.avatar} seed={agent.id} name={agent.name} size={42} className={agent.enabled ? '' : 'opacity-60'} />
        <div className="min-w-0 flex-1">
          <div className={`truncate text-sm font-semibold ${agent.enabled ? '' : 'text-canvas-muted'}`}>{agent.name}</div>
          <div className="truncate text-[11px] text-canvas-muted">{scheduleLabel(agent.schedule)}</div>
        </div>
        <AgentActions agent={agent} onToggle={onToggle} onRun={onRun} />
      </div>
      <p className="mt-2 line-clamp-2 min-h-[2.5em] text-xs leading-[1.25em] text-canvas-muted">{agent.description || 'No description.'}</p>
      {(agent.tags.length > 0 || agent.tabId) && (
        <div className="mt-2 flex flex-wrap gap-1"><SpaceBadge agent={agent} />{agent.tags.map((tag) => <TagChip key={tag} tag={tag} />)}</div>
      )}
      <div className="mt-auto flex items-center gap-1.5 border-t border-canvas-border/60 pt-2 text-[11px]">
        <StatusIcon status={state.status} size={12} />
        <span className="text-canvas-muted">{lastRunLabel(agent)}</span>
        <span className={`ml-auto ${state.tone}`}>{state.next}</span>
      </div>
    </div>
  );
}

function AgentListItem({ agent, onOpen, onToggle, onRun }: { agent: ScheduledAgent; onOpen: () => void; onToggle: () => void; onRun: () => void }) {
  const state = agentState(agent);
  return (
    <div role="button" tabIndex={0} onClick={onOpen} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(); }} aria-label={`Open agent ${agent.name}`}
      data-agent-row={agent.id}
      className="flex cursor-pointer items-center gap-3 bg-canvas-surface/40 px-3 py-2 hover:bg-canvas-surface">
      <AgentAvatar avatar={agent.avatar} seed={agent.id} name={agent.name} size={30} className={agent.enabled ? '' : 'opacity-60'} />
      <div className="min-w-0 flex-[2]">
        <div className={`truncate text-sm font-medium ${agent.enabled ? '' : 'text-canvas-muted'}`}>{agent.name}</div>
        <div className="truncate text-[11px] text-canvas-muted">{agent.description || scheduleLabel(agent.schedule)}</div>
      </div>
      <div className="hidden min-w-0 flex-[1.5] flex-wrap gap-1 md:flex"><SpaceBadge agent={agent} small />{agent.tags.map((tag) => <TagChip key={tag} tag={tag} small />)}</div>
      <div className="w-36 truncate text-[11px] text-canvas-muted">{scheduleLabel(agent.schedule)}</div>
      <div className="flex w-32 items-center gap-1 text-[11px] text-canvas-muted"><StatusIcon status={state.status} size={12} /><span className="truncate">{lastRunLabel(agent)}</span></div>
      <div className={`w-24 text-right text-[11px] ${state.tone}`}>{state.next}</div>
      <AgentActions agent={agent} onToggle={onToggle} onRun={onRun} />
    </div>
  );
}

function randomIconAvatar(): string {
  const icons = Object.keys(AVATAR_ICONS);
  const colors = Object.keys(AVATAR_COLORS);
  return iconAvatar(icons[Math.floor(Math.random() * icons.length)], colors[Math.floor(Math.random() * colors.length)]);
}

function EditView({ agent, settings, knownTags, defaultTabId = null, onCancel, onSaved, onOpenSettings }: {
  agent: ScheduledAgent | null; settings: DeliverySettingsView | null; knownTags: string[]; defaultTabId?: string | null;
  onCancel: () => void; onSaved: (agent: ScheduledAgent) => void; onOpenSettings: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // New agents start with a concrete random picture so the preview is exactly what gets saved.
  const initial = useMemo<ScheduledAgentDraft>(() => agent ? draftFromAgent(agent) : { ...emptyDraft(), avatar: randomIconAvatar(), tabId: defaultTabId }, [agent, defaultTabId]);
  const save = async (draft: ScheduledAgentDraft) => {
    setSaving(true);
    setError(null);
    try {
      onSaved(agent ? await updateScheduledAgent(agent.id, draft) : await createScheduledAgent(draft));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div>
      <button onClick={onCancel} className="ml-6 mt-4 flex items-center gap-1 text-xs text-canvas-muted hover:text-canvas-text">
        <ArrowLeft size={12} /> Back
      </button>
      <ScheduledAgentEditor initial={initial} isNew={!agent} settings={settings} saving={saving} error={error}
        avatarSeed={agent?.id ?? 'new'} knownTags={knownTags}
        onSave={(draft) => void save(draft)} onCancel={onCancel} onOpenSettings={onOpenSettings} />
    </div>
  );
}

/** Where scheduled agent messages go. Also shown on the Settings page (`embedded`). */
export function DeliverySettingsPanel({ settings, onSaved, embedded = false }: {
  settings: DeliverySettingsView; onSaved: (settings: DeliverySettingsView) => void; embedded?: boolean;
}) {
  return (
    <section className={embedded ? 'space-y-4' : 'mx-auto max-w-3xl space-y-5 p-6'} aria-label="Delivery settings">
      <div>
        {!embedded && <h2 className="text-lg font-semibold">Delivery settings</h2>}
        <p className="text-sm text-canvas-muted">
          Every message lands in the AI Space inbox. You can also get it as a Mac notification, in Teams, or by email.
          Failed runs only go to the inbox and Mac notification.
        </p>
      </div>
      <div className="rounded-lg border border-canvas-border p-4 text-sm">
        <div className="flex items-center gap-2 font-medium"><Bell size={14} /> Mac notification</div>
        <p className="mt-1 text-xs text-canvas-muted">
          {settings.desktopSupported ? 'Works out of the box. Turn it on per agent.' : 'Only available on macOS.'}
        </p>
        {settings.desktopSupported && <TestButton channel="desktop" />}
      </div>
      <WebhookCard
        channel="teams" title="Teams" current={settings.teamsWebhook} onSaved={onSaved}
        help={<>In Teams, open the chat or channel → <b>…</b> → <b>Workflows</b> → <b>"Send webhook alerts to a chat"</b> (or channel).
          Finish the steps and paste the URL it gives you here. Messages arrive as a card.</>}
      />
      <WebhookCard
        channel="email" title="Email" current={settings.emailWebhook} onSaved={onSaved}
        help={<>In Power Automate, create a flow: <b>"When an HTTP request is received"</b> → <b>"Send an email (V2)"</b> (Outlook).
          Use <code>title</code> as the subject and <code>message</code> / <code>report</code> as the body. Save, then paste the HTTP POST URL here.</>}
      />
    </section>
  );
}

function WebhookCard({ channel, title, current, help, onSaved }: {
  channel: 'teams' | 'email'; title: string; current: string | null; help: React.ReactNode;
  onSaved: (settings: DeliverySettingsView) => void;
}) {
  const [value, setValue] = useState('');
  const [state, setState] = useState<{ busy: boolean; error: string | null; note: string | null }>({ busy: false, error: null, note: null });
  const key = channel === 'teams' ? 'teamsWebhookUrl' : 'emailWebhookUrl';
  const save = async (url: string) => {
    setState({ busy: true, error: null, note: null });
    try {
      onSaved(await saveScheduledSettings({ [key]: url }));
      setValue('');
      setState({ busy: false, error: null, note: url ? 'Saved.' : 'Removed.' });
    } catch (err) {
      setState({ busy: false, error: (err as Error).message, note: null });
    }
  };
  return (
    <div className="rounded-lg border border-canvas-border p-4 text-sm" aria-label={`${title} delivery`}>
      <div className="flex items-center gap-2 font-medium">
        <Send size={14} /> {title}
        <span className={`ml-auto text-xs ${current ? 'text-emerald-400' : 'text-canvas-muted'}`}>{current ? `Connected: ${current}` : 'Not set up'}</span>
      </div>
      <p className="mt-1 text-xs leading-5 text-canvas-muted">{help}</p>
      <div className="mt-2 flex gap-2">
        <input type="url" value={value} onChange={(e) => setValue(e.target.value)} aria-label={`${title} webhook URL`}
          placeholder={current ? 'Paste a new URL to replace it' : 'https://…'}
          className="min-w-0 flex-1 rounded-md border border-canvas-border bg-canvas-bg px-2.5 py-1.5 text-xs focus:border-canvas-accent focus:outline-none" />
        <button className={buttonClass} disabled={state.busy || !value.trim()} onClick={() => void save(value.trim())}>Save</button>
        {current && <button className={buttonClass} disabled={state.busy} onClick={() => void save('')}>Remove</button>}
      </div>
      {current && <TestButton channel={channel} />}
      {state.error && <p role="alert" className="mt-1 text-xs text-red-300">{state.error}</p>}
      {state.note && <p className="mt-1 text-xs text-emerald-400">{state.note}</p>}
    </div>
  );
}

function TestButton({ channel }: { channel: DeliveryChannel }) {
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="mt-2 flex items-center gap-2">
      <button className={buttonClass} disabled={busy} onClick={() => {
        setBusy(true);
        setResult(null);
        void testScheduledChannel(channel)
          .then(() => setResult('Test sent.'))
          .catch((err) => setResult(`Failed: ${(err as Error).message}`))
          .finally(() => setBusy(false));
      }}>
        {busy ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />} Send test
      </button>
      {result && <span className={`text-xs ${result.startsWith('Failed') ? 'text-red-300' : 'text-emerald-400'}`}>{result}</span>}
    </div>
  );
}
