import React, { useEffect, useMemo, useState } from 'react';
import {
  PanelLeftClose, PanelLeftOpen, Search, X, Filter, Layers, Merge, GitBranch,
  Globe, ChevronLeft, ChevronRight, Mail,
} from 'lucide-react';
import { useStore, type SessionGrouping } from '../../lib/state/store';
import {
  filterSessions, groupSessions, pageOf, universeSessions, UNIVERSE_PAGE_SIZE,
} from '../../lib/sessions/sessionView';
import { readUiPreference, writeUiPreference } from '../../lib/state/uiPersistence';
import { folderPath } from '../../lib/graph/spaceTree';
import { unreadForUser } from '../../lib/sessions/messagingView';
import IconButton from '../common/IconButton';
import MessagesPanel from './MessagesPanel';
import { matchesMedia, PHONE_QUERY } from '../../lib/state/responsive';
import { isSessionContainer } from '../../types';

const STATUS_DOT: Record<string, string> = {
  idle: 'bg-gray-500',
  running: 'bg-green-500 animate-pulse',
  waiting: 'bg-yellow-500 animate-pulse',
};

const UNIVERSE_KEY = 'ai-space.sessionsUniverse';
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

const GROUPINGS: { value: SessionGrouping; label: string }[] = [
  { value: 'none', label: 'Flat' },
  { value: 'status', label: 'Status' },
  { value: 'container', label: 'Context' },
  { value: 'agent', label: 'Agent' },
  { value: 'relations', label: 'Relations' },
];

/**
 * Collapsible outline of the sessions in this space, with filtering and
 * grouping. "Universe" lists the sessions of every space instead, most
 * recently used first, a page at a time.
 *
 * Collapsed it becomes a narrow rail that still reports how many sessions are
 * running or waiting, so it stays useful without taking canvas space.
 */
export default function SessionsPanel() {
  const {
    sessions: allSessions, containers, agents, contextLinks, subagents,
    sessionsPanelOpen, setSessionsPanelOpen, sessionsPanelTab, setSessionsPanelTab, messaging,
    filters, setFilters, resetFilters,
    grouping, setGrouping,
    activeSessionId, focusSession, setShowAgentPanel, activeTabId, setActiveTab, machines,
    tabs, tabFolders,
  } = useStore();
  const [universe, setUniverseState] = useState(() => readUiPreference(UNIVERSE_KEY, false, isBoolean));
  const [page, setPage] = useState(0);
  const setUniverse = (on: boolean) => {
    setUniverseState(on);
    writeUiPreference(UNIVERSE_KEY, on);
  };

  // Off, the panel mirrors the canvas: it lists the active tab only.
  const sessions = useMemo(
    () => allSessions.filter((s) => (universe || s.tab_id === activeTabId) && s.kind !== 'document'),
    [allSessions, activeTabId, universe]
  );

  const visible = useMemo(
    () => universe ? universeSessions(sessions, filters, subagents) : filterSessions(sessions, filters, subagents),
    [sessions, filters, subagents, universe]
  );

  useEffect(() => { setPage(0); }, [universe, filters]);
  const paged = useMemo(() => pageOf(visible, page, UNIVERSE_PAGE_SIZE), [visible, page]);

  const groups = useMemo(
    () => universe
      ? [{ key: 'universe', label: `${visible.length} session${visible.length === 1 ? '' : 's'} in all spaces`, sessions: paged.items }]
      : groupSessions(visible, grouping, { containers, agents, links: contextLinks }),
    [universe, visible, paged, grouping, containers, agents, contextLinks]
  );

  const spaceLabel = (tabId: string | null) => {
    const tab = tabs.find((item) => item.id === tabId);
    if (!tab) return 'Unknown space';
    return [...folderPath(tab.folder_id, tabFolders), tab.name].join(' / ');
  };

  const openSession = (sessionId: string, tabId: string | null) => {
    if (tabId && tabId !== activeTabId) setActiveTab(tabId);
    focusSession(sessionId);
  };

  const running = sessions.filter((s) => s.status === 'running').length;
  const waiting = sessions.filter((s) => s.status === 'waiting').length;

  const unread = useMemo(
    () => unreadForUser(messaging, new Set(allSessions.filter((s) => s.tab_id === activeTabId && s.kind !== 'document').map((s) => s.id))),
    [messaging, allSessions, activeTabId]
  );
  const messagesLabel = `Messages${unread ? `, ${unread} new for you` : ''}`;
  const showMessages = sessionsPanelTab === 'messages';

  const filtersActive =
    !!filters.search || filters.statuses.length > 0 || filters.containerId !== null ||
    filters.agentId !== null || filters.liveOnly;

  if (!sessionsPanelOpen) {
    return (
      <div data-screenshot-target="sessions-rail" className="w-11 shrink-0 border-r border-canvas-border bg-canvas-surface flex flex-col items-center py-3 gap-3">
        <IconButton
          onClick={() => { setSessionsPanelTab('sessions'); setSessionsPanelOpen(true); }}
          className="p-1.5 rounded-md text-canvas-muted hover:text-canvas-text hover:bg-canvas-border"
          tooltip="Expand the sessions panel"
        >
          <PanelLeftOpen size={16} />
        </IconButton>
        <button
          type="button"
          aria-label={messagesLabel}
          title="Messages between sessions in this project"
          onClick={() => { setSessionsPanelTab('messages'); setSessionsPanelOpen(true); }}
          className={`relative rounded-md p-1.5 hover:bg-canvas-border ${unread ? 'text-violet-300' : 'text-canvas-muted hover:text-canvas-text'}`}
        >
          <Mail size={16} />
          {unread > 0 && (
            <span className="absolute -right-0.5 -top-0.5 min-w-3.5 rounded-full bg-violet-400 px-0.5 text-center text-[8px] font-bold leading-[14px] text-slate-950">{unread}</span>
          )}
        </button>
        <div className="flex flex-col items-center gap-1.5 text-[10px]">
          <span className="text-canvas-muted">{sessions.length}</span>
          {running > 0 && (
            <span className="flex flex-col items-center text-green-400" title={`${running} running`}>
              <span className="w-2 h-2 rounded-full bg-green-500 animate-pulse" />
              {running}
            </span>
          )}
          {waiting > 0 && (
            <span className="flex flex-col items-center text-yellow-400" title={`${waiting} waiting for you`}>
              <span className="w-2 h-2 rounded-full bg-yellow-500 animate-pulse" />
              {waiting}
            </span>
          )}
        </div>
      </div>
    );
  }

  const tabClass = (on: boolean) => `flex items-center gap-1 border-b-2 px-1 py-0.5 text-sm font-semibold ${on
    ? 'border-canvas-accent text-canvas-text' : 'border-transparent text-canvas-muted hover:text-canvas-text'}`;
  const select = 'w-full px-2 py-1 text-[11px] rounded-md bg-canvas-bg border border-canvas-border text-canvas-text focus:outline-none focus:border-canvas-accent';

  return (
    <>
    {/* On phones the open list floats over the map; tapping outside it closes it */}
    <div className="absolute inset-0 z-20 bg-black/40 md:hidden" aria-hidden="true" onClick={() => setSessionsPanelOpen(false)} />
    <div data-screenshot-target="sessions-panel" className="w-72 shrink-0 border-r border-canvas-border bg-canvas-surface flex flex-col max-md:absolute max-md:inset-y-0 max-md:left-0 max-md:z-30 max-md:w-[min(20rem,88vw)] max-md:shadow-2xl">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-canvas-border">
        <div role="tablist" aria-label="Left panel" className="flex items-center gap-1">
          <button type="button" role="tab" aria-selected={!showMessages} onClick={() => setSessionsPanelTab('sessions')} className={tabClass(!showMessages)}>
            Sessions
            <span className="text-[10px] font-normal text-canvas-muted">
              {visible.length === sessions.length ? `${sessions.length}` : `${visible.length}/${sessions.length}`}
            </span>
          </button>
          <button type="button" role="tab" aria-selected={showMessages} aria-label={messagesLabel} onClick={() => setSessionsPanelTab('messages')} className={tabClass(showMessages)}>
            Messages
            {unread > 0 && <span className="rounded-full bg-violet-400 px-1 text-[9px] font-bold text-slate-950">{unread}</span>}
          </button>
        </div>
        <div className="flex-1" />
        {!showMessages && <button
          type="button"
          onClick={() => setUniverse(!universe)}
          aria-pressed={universe}
          aria-label="Universe"
          data-testid="sessions-universe"
          title={universe ? 'Showing sessions from every space. Click to show this space only.' : 'Show sessions from every space and galaxy'}
          className={`flex items-center rounded-md border p-1 transition-colors
            ${universe
              ? 'border-canvas-accent bg-canvas-accent/10 text-canvas-text'
              : 'border-canvas-border text-canvas-muted hover:text-canvas-text'}`}
        >
          <Globe size={12} />
        </button>}
        <IconButton
          onClick={() => setSessionsPanelOpen(false)}
          className="p-1 rounded text-canvas-muted hover:text-canvas-text hover:bg-canvas-border"
          tooltip="Collapse the sessions panel"
        >
          <PanelLeftClose size={15} />
        </IconButton>
      </div>

      {showMessages ? <MessagesPanel /> : <>
      {/* Search */}
      <div className="px-3 pt-2">
        <div className="relative">
          <Search size={11} className="absolute left-2 top-1/2 -translate-y-1/2 text-canvas-muted" />
          <input
            value={filters.search}
            onChange={(e) => setFilters({ search: e.target.value })}
            placeholder="Search sessions…"
            className="w-full pl-6 pr-2 py-1.5 text-[11px] rounded-md bg-canvas-bg border border-canvas-border text-canvas-text placeholder:text-canvas-muted focus:outline-none focus:border-canvas-accent"
          />
        </div>
      </div>

      {/* Status chips */}
      <div className="px-3 pt-2 flex gap-1">
        {(['running', 'waiting', 'idle'] as const).map((status) => {
          const on = filters.statuses.includes(status);
          return (
            <button
              key={status}
              onClick={() =>
                setFilters({
                  statuses: on
                    ? filters.statuses.filter((s) => s !== status)
                    : [...filters.statuses, status],
                })
              }
              className={`flex-1 flex items-center justify-center gap-1 px-1 py-1 rounded-md text-[10px] border capitalize transition-colors
                ${on ? 'border-canvas-accent bg-canvas-accent/10 text-canvas-text' : 'border-canvas-border text-canvas-muted hover:text-canvas-text'}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${STATUS_DOT[status]}`} />
              {status}
            </button>
          );
        })}
      </div>

      {/* Filters */}
      <div className="px-3 pt-2 space-y-1.5">
        {!universe && <select
          value={filters.containerId ?? ''}
          onChange={(e) => setFilters({ containerId: e.target.value || null })}
          className={select}
        >
          <option value="">Any container</option>
          {containers.filter((c) => isSessionContainer(c) && c.tab_id === activeTabId).map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
          <option value="__none__">No container</option>
        </select>}

        <select
          value={filters.agentId ?? ''}
          onChange={(e) => setFilters({ agentId: e.target.value || null })}
          className={select}
        >
          <option value="">Any agent</option>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>

        <label className="flex items-center gap-1.5 text-[11px] text-canvas-muted cursor-pointer">
          <input
            type="checkbox"
            checked={filters.liveOnly}
            onChange={(e) => setFilters({ liveOnly: e.target.checked })}
            className="accent-indigo-500"
          />
          Copilot attached only
        </label>
      </div>

      {/* Grouping */}
      <div className="px-3 pt-2 pb-2 border-b border-canvas-border">
        <div className="flex items-center gap-1 mb-1">
          <Layers size={10} className="text-canvas-muted" />
          <span className="text-[10px] uppercase tracking-wider text-canvas-muted font-semibold">
            {universe ? 'All spaces, last used first' : 'Group by'}
          </span>
          {filtersActive && (
            <IconButton
              onClick={resetFilters}
              className="ml-auto flex items-center gap-0.5 text-[10px] text-canvas-muted hover:text-red-400"
              tooltip="Clear all session filters"
            >
              <X size={9} /> clear
            </IconButton>
          )}
        </div>
        {!universe && <div className="flex flex-wrap gap-1">
          {GROUPINGS.map((g) => (
            <button
              key={g.value}
              onClick={() => setGrouping(g.value)}
              className={`px-1.5 py-0.5 rounded text-[10px] border transition-colors
                ${grouping === g.value
                  ? 'border-canvas-accent bg-canvas-accent/10 text-canvas-text'
                  : 'border-canvas-border text-canvas-muted hover:text-canvas-text'}`}
            >
              {g.label}
            </button>
          ))}
        </div>}
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto px-2 py-2 space-y-3">
        {visible.length === 0 && (
          <p className="px-1 text-[11px] text-canvas-muted italic flex items-center gap-1">
            <Filter size={10} />
            {sessions.length === 0 ? 'No sessions yet' : 'Nothing matches these filters'}
          </p>
        )}

        {groups.map((group) => (
          <div key={group.key}>
            <div className="flex items-center gap-1.5 px-1 mb-1">
              {group.color && (
                <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: group.color }} />
              )}
              <span className="text-[10px] uppercase tracking-wider text-canvas-muted font-semibold truncate">
                {group.label}
              </span>
              <span className="text-[10px] text-canvas-muted ml-auto">{group.sessions.length}</span>
            </div>

            <div className="space-y-1">
              {group.sessions.map((session) => {
                const summary = subagents[session.id];
                const container = containers.find((c) => c.id === session.container_id);
                const branchTitle = session.branch
                  ? session.branch_source === 'linked_repo'
                    ? `Current branch of linked repo${session.branch_repository ? `: ${session.branch_repository}` : ''}`
                    : `Branch recorded by Copilot${session.branch_repository ? `: ${session.branch_repository}` : ''}`
                  : undefined;
                return (
                  <button
                    key={session.id}
                    onClick={() => { openSession(session.id, session.tab_id); if (matchesMedia(PHONE_QUERY)) setSessionsPanelOpen(false); }}
                    onDoubleClick={() => { openSession(session.id, session.tab_id); setShowAgentPanel(true); }}
                    data-session-row={session.id}
                    className={`w-full text-left px-2 py-1.5 rounded-lg border transition-colors
                      ${activeSessionId === session.id
                        ? 'border-canvas-accent bg-canvas-accent/10'
                        : 'border-transparent hover:border-canvas-border hover:bg-canvas-bg'}`}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className={`w-2 h-2 rounded-full shrink-0 ${STATUS_DOT[session.status]}`} />
                      <span className="text-[11px] font-medium text-canvas-text truncate">
                        {session.name}
                      </span>
                      {session.machine_id && (
                        <span
                          className="shrink-0 rounded bg-sky-500/20 px-1 text-[8px] font-bold uppercase tracking-wider text-sky-300"
                          title={`Remote session on ${machines.find((m) => m.id === session.machine_id)?.name ?? 'a removed machine'}`}
                        >
                          Remote
                        </span>
                      )}
                      {summary?.live && (
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" title="Copilot attached" />
                      )}
                      {summary && summary.running > 0 && (
                        <span className="ml-auto text-[9px] text-green-400 shrink-0">
                          {summary.running} sub
                        </span>
                      )}
                    </div>

                    {universe && (
                      <div className="mt-0.5 flex items-center gap-1 text-[9px] text-canvas-muted" title={spaceLabel(session.tab_id)}>
                        <span className="truncate">in {spaceLabel(session.tab_id)}</span>
                        {session.tab_id === activeTabId && <span className="ml-auto shrink-0 text-canvas-accent">here</span>}
                      </div>
                    )}

                    {session.branch && (
                      <div className="mt-1 flex items-center gap-1 text-[9px] text-canvas-muted" title={branchTitle}>
                        <GitBranch size={9} className="shrink-0" />
                        <span className="truncate">{session.branch}</span>
                        <span className="ml-auto shrink-0 opacity-70">
                          {session.branch_source === 'linked_repo' ? 'repo' : 'session'}
                        </span>
                      </div>
                    )}

                    {(session.agents.length > 0 || container) && (
                      <div className="flex items-center gap-1 mt-1 flex-wrap">
                        {session.agents.map((a) => (
                          <span
                            key={a.agent_id}
                            className="flex items-center gap-1 px-1 rounded text-[9px] text-canvas-muted"
                            style={{ backgroundColor: `${a.agent_color}22` }}
                          >
                            <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: a.agent_color }} />
                            {a.agent_name}
                            {a.agent_is_merged === 1 && (
                              <Merge size={8} className="text-canvas-accent shrink-0" />
                            )}
                          </span>
                        ))}
                        {container && grouping !== 'container' && (
                          <span className="text-[9px] text-canvas-muted truncate">
                            in {container.name}
                          </span>
                        )}
                      </div>
                    )}

                    {summary && summary.violations.length > 0 && (
                      <p className="mt-1 text-[9px] text-red-400 truncate">
                        not allowed: {summary.violations.join(', ')}
                      </p>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {universe && paged.pages > 1 && (
        <div className="flex items-center gap-2 px-3 py-1.5 border-t border-canvas-border text-[10px] text-canvas-muted" data-testid="sessions-pages">
          <IconButton
            onClick={() => setPage(paged.page - 1)}
            disabled={paged.page === 0}
            className="p-0.5 rounded hover:text-canvas-text disabled:opacity-30"
            tooltip="Previous page"
          >
            <ChevronLeft size={12} />
          </IconButton>
          <span className="flex-1 text-center">
            {paged.page * UNIVERSE_PAGE_SIZE + 1}–{paged.page * UNIVERSE_PAGE_SIZE + paged.items.length} of {visible.length} · page {paged.page + 1}/{paged.pages}
          </span>
          <IconButton
            onClick={() => setPage(paged.page + 1)}
            disabled={paged.page >= paged.pages - 1}
            className="p-0.5 rounded hover:text-canvas-text disabled:opacity-30"
            tooltip="Next page"
          >
            <ChevronRight size={12} />
          </IconButton>
        </div>
      )}
      </>}
    </div>
    </>
  );
}
