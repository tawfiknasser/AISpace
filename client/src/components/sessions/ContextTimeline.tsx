import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  X, GitFork, ChevronDown, ChevronRight, Clock, Loader2,
  CircleDot, Lightbulb, Flag, RefreshCw,
} from 'lucide-react';
import { useStore } from '../../lib/state/store';
import { useWebSocket } from '../../hooks/useWebSocket';
import { fetchContextBlocks, forkSession, openTerminal } from '../../lib/api/api';
import type { ContextBlock, ContextBlocksResponse, LiveConversation } from '../../types';
import IconButton from '../common/IconButton';
import TimelineViewToggle from './TimelineViewToggle';
import SessionActivityView from './SessionActivityView';
import ConversationLiveMessages, { ConversationLatestDirection, SavedHistoryNotice } from './ConversationLiveMessages';
import { DEFAULT_TIMELINE_VIEW, type TimelineView } from '../../lib/sessions/sessionActivity';
import {
  ConversationRefresh, conversationContentKey,
  reconcileConversationExpansion, retainConversationSnapshot,
} from '../../lib/sessions/conversationTimeline';
import { sessionCliName } from '../../lib/sessions/sessionCli';
import { PHONE_SHEET_BACKDROP, PHONE_SHEET_PANEL } from '../../lib/state/responsive';

function formatTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

export default function ContextTimeline() {
  const { send } = useWebSocket();
  const {
    contextTimelineSessionId, setContextTimelineSession,
    sessions, containers, setActiveSession, timelineInvalidations, realtimeEpoch,
  } = useStore();
  const session = sessions.find((item) => item.id === contextTimelineSessionId);
  const cliName = sessionCliName(session?.cli);
  const isolated = containers.some(
    (container) => container.id === session?.container_id && container.kind === 'boundary'
  );
  const [blocks, setBlocks] = useState<ContextBlock[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [forking, setForking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linked, setLinked] = useState(true);
  const [truncated, setTruncated] = useState(false);
  const [truncationReason, setTruncationReason] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [live, setLive] = useState<LiveConversation>();
  const [history, setHistory] = useState<ContextBlocksResponse['history']>();
  const [hasNewContent, setHasNewContent] = useState(false);
  const loadedSessionId = useRef<string | null>(null);
  const snapshot = useRef<ContextBlocksResponse | null>(null);
  const refresher = useRef<ConversationRefresh | null>(null);
  const scrollArea = useRef<HTMLDivElement | null>(null);
  const followLatest = useRef(true);
  const copilotSessionId = session?.copilot_session_id ?? null;
  const sourceKey = contextTimelineSessionId ? `${contextTimelineSessionId}:${copilotSessionId ?? ''}` : null;
  const timelineRevision = contextTimelineSessionId
    ? timelineInvalidations[contextTimelineSessionId] ?? 0
    : 0;
  const [viewChoice, setViewChoice] = useState<{ sessionId: string | null; view: TimelineView }>({
    sessionId: null, view: DEFAULT_TIMELINE_VIEW,
  });
  const view = viewChoice.sessionId === contextTimelineSessionId
    ? viewChoice.view
    : DEFAULT_TIMELINE_VIEW;
  // Blocks and Live both read the same conversation snapshot.
  const conversation = view === 'blocks' || view === 'live';

  useEffect(() => {
    const initialLoad = loadedSessionId.current !== sourceKey;
    if (initialLoad) {
      setBlocks([]);
      setExpanded(new Set());
      setLive(undefined);
      setHistory(undefined);
      setError(null);
      setLinked(!!copilotSessionId);
      setTruncated(false);
      setTruncationReason(null);
      setHasNewContent(false);
      followLatest.current = true;
      snapshot.current = null;
      loadedSessionId.current = sourceKey;
    }
    if (!contextTimelineSessionId || !conversation) {
      setLoading(false);
      return;
    }
    const loader = new ConversationRefresh(
      (signal) => fetchContextBlocks(contextTimelineSessionId, signal),
      (incoming) => {
        const before = snapshot.current;
        const result = retainConversationSnapshot(before, incoming);
        if (before && conversationContentKey(before) !== conversationContentKey(result)
          && !followLatest.current) setHasNewContent(true);
        setExpanded((current) => reconcileConversationExpansion(before?.blocks ?? [], result.blocks, current));
        setBlocks(result.blocks);
        setLive(result.live);
        setHistory(result.history);
        setLinked(result.linked);
        setTruncated(!!result.truncated);
        setTruncationReason(result.truncationReason ?? null);
        setError(null);
        snapshot.current = result;
      },
      (reason) => setError(reason instanceof Error ? reason.message : 'Could not load context'),
      setLoading
    );
    refresher.current = loader;
    return () => {
      loader.dispose();
      if (refresher.current === loader) refresher.current = null;
    };
  }, [contextTimelineSessionId, copilotSessionId, sourceKey, conversation]);

  useEffect(() => {
    refresher.current?.refresh();
  }, [contextTimelineSessionId, copilotSessionId, refreshKey, timelineRevision, realtimeEpoch, conversation]);

  useEffect(() => {
    if (!contextTimelineSessionId) return;
    send({ type: 'conversation:watch', sessionId: contextTimelineSessionId });
    return () => send({ type: 'conversation:watch', sessionId: null });
  }, [contextTimelineSessionId, copilotSessionId, realtimeEpoch, send]);

  useLayoutEffect(() => {
    if (conversation && followLatest.current) scrollToLatest();
  }, [blocks, live, view]);

  // Live lists the newest message first, so its latest end is the top.
  function scrollToLatest() {
    const area = scrollArea.current;
    if (area) area.scrollTop = view === 'live' ? 0 : area.scrollHeight;
  }

  useEffect(() => {
    if (!contextTimelineSessionId) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setContextTimelineSession(null);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [contextTimelineSessionId, setContextTimelineSession]);

  if (!contextTimelineSessionId || !session) return null;

  const toggle = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const forkFrom = async (block: ContextBlock) => {
    if (isolated) return;
    setForking(block.id);
    setError(null);
    try {
      const result = await forkSession(session.id, block.end_turn_index);
      setActiveSession(result.session.id);
      setContextTimelineSession(null);
      try {
        await openTerminal(result.session.id);
      } catch (reason) {
        const message = reason instanceof Error ? reason.message : 'Could not open terminal';
        window.alert(`The fork was created, but its terminal did not open: ${message}`);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not fork from block');
    } finally {
      setForking(null);
    }
  };

  return (
    <div
      className={`fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-6 ${PHONE_SHEET_BACKDROP}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setContextTimelineSession(null);
      }}
    >
      <div
        className={`w-full max-w-5xl h-[86vh] rounded-xl border border-canvas-border bg-canvas-surface shadow-2xl flex flex-col overflow-hidden ${PHONE_SHEET_PANEL}`}
        role="dialog"
        aria-modal="true"
        aria-label={`${session.name} context timeline`}
        tabIndex={-1}
        autoFocus
      >
        <div className="flex items-center gap-3 px-5 py-3 border-b border-canvas-border">
          <Clock size={18} className="text-canvas-accent" />
          <div>
            <h2 className="font-semibold text-canvas-text">{session.name}</h2>
            <p className="text-[11px] text-canvas-muted">
              Context timeline · {view === 'blocks'
                ? `${loadedSessionId.current === sourceKey ? blocks.length : 0} saved logical blocks`
                : view === 'live'
                  ? `${loadedSessionId.current === sourceKey ? live?.messages.length ?? 0 : 0} live recorded messages`
                  : 'recorded session activity'}
            </p>
          </div>
          <div className="flex-1" />
          {conversation && <IconButton
            onClick={() => setRefreshKey((value) => value + 1)}
            disabled={loading}
            className="p-1.5 rounded-md text-canvas-muted hover:text-canvas-text hover:bg-canvas-border disabled:opacity-40"
            tooltip="Refresh the context timeline"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
          </IconButton>}
          <IconButton
            onClick={() => setContextTimelineSession(null)}
            className="p-1.5 rounded-md text-canvas-muted hover:text-canvas-text hover:bg-canvas-border"
            tooltip="Close the context timeline"
          >
            <X size={17} />
          </IconButton>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-b border-canvas-border px-5 py-2">
          <TimelineViewToggle
            value={view}
            onChange={(next) => {
              followLatest.current = true;
              setHasNewContent(false);
              setViewChoice({ sessionId: session.id, view: next });
            }}
          />
          <p className="text-[11px] text-canvas-muted">
            {view === 'blocks'
              ? 'Saved blocks of the conversation. Expand one or fork from it.'
              : view === 'live'
                ? 'Messages recorded live, before they are saved as blocks'
                : 'Sanitized status, tool, process, link, and turn lifecycle'}
          </p>
          {conversation && hasNewContent && (
            <button type="button" className="ml-auto text-xs text-canvas-accent"
              onClick={() => {
                followLatest.current = true;
                setHasNewContent(false);
                scrollToLatest();
              }}>
              New conversation content {view === 'live' ? '↑' : '↓'}
            </button>
          )}
        </div>

        <div ref={scrollArea} className="flex-1 overflow-y-auto px-5 py-5"
          onScroll={(event) => {
            if (!conversation) return;
            const area = event.currentTarget;
            followLatest.current = view === 'live'
              ? area.scrollTop < 80
              : area.scrollHeight - area.scrollTop - area.clientHeight < 80;
            if (followLatest.current) setHasNewContent(false);
          }}>
          {isolated && (
            <div className="max-w-4xl mx-auto mb-4 rounded-lg border border-red-500/30 bg-red-900/20 px-4 py-3 text-xs text-red-300">
              This session is in a boundary container. Its timeline is visible, but forking
              from old history is disabled so the new session cannot bypass isolation.
            </div>
          )}
          {conversation && loadedSessionId.current === sourceKey && <>
          {error && (
            <div className="max-w-4xl mx-auto mb-4 rounded-lg border border-red-500/30 bg-red-900/20 px-4 py-3 text-sm text-red-300">
              {error}
              {snapshot.current && <p className="mt-1 text-xs">Showing the last successful conversation snapshot.</p>}
            </div>
          )}

          {!loading && !error && !linked && (
            <div className="h-full flex items-center justify-center text-center">
              <div>
                <Clock size={28} className="mx-auto mb-3 text-canvas-muted" />
                <p className="text-sm text-canvas-text">No {cliName} conversation is linked yet.</p>
                <p className="mt-1 text-xs text-canvas-muted">
                  Open this session’s terminal, then return when its first turn is recorded.
                </p>
              </div>
            </div>
          )}
          </>}
          <div id="context-timeline-blocks" hidden={view !== 'blocks'}>
          {view === 'blocks' && loadedSessionId.current === sourceKey && <>
          <SavedHistoryNotice history={history} />
          {truncated && (
            <div className="max-w-4xl mx-auto mb-4 rounded-lg border border-yellow-500/30 bg-yellow-900/20 px-4 py-3 text-xs text-yellow-200">
              {truncationReason || 'Only part of this conversation is shown in the timeline.'}
            </div>
          )}
          {loading && blocks.length === 0 && (
            <div className="h-full flex items-center justify-center gap-2 text-sm text-canvas-muted">
              <Loader2 size={16} className="animate-spin" /> Building context blocks…
            </div>
          )}

          {!loading && !error && linked && blocks.length === 0 && history?.status !== 'unavailable' && (
            <p className="text-center text-sm text-canvas-muted">
              This conversation has no saved turns yet.
              {!!live?.messages.length && ' New messages are in the Live tab until they are saved.'}
            </p>
          )}

          {blocks.length > 0 && (
            <div className="relative max-w-4xl mx-auto">
              <div className="absolute left-[15px] top-5 bottom-5 w-px bg-canvas-border" />
              <div className="space-y-4">
                {blocks.map((block) => {
                  const isExpanded = expanded.has(block.id);
                  return (
                    <article key={block.id} className="relative pl-11">
                      <div className="absolute left-2 top-5 w-4 h-4 rounded-full bg-canvas-accent border-4 border-canvas-surface" />
                      <div className="rounded-xl border border-canvas-border bg-canvas-bg overflow-hidden">
                        <div className="flex items-start gap-2 px-2 py-2 hover:bg-canvas-border/30">
                          <IconButton
                            onClick={() => toggle(block.id)}
                            aria-expanded={isExpanded}
                            aria-controls={`context-block-${block.id}`}
                            className="min-w-0 flex-1 flex items-start gap-3 px-2 py-1 text-left"
                            tooltip={`${isExpanded ? 'Collapse' : 'Expand'} context block ${block.sequence}`}
                          >
                            {isExpanded
                              ? <ChevronDown size={16} className="mt-0.5 text-canvas-muted shrink-0" />
                              : <ChevronRight size={16} className="mt-0.5 text-canvas-muted shrink-0" />}
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="text-[10px] uppercase tracking-wider font-semibold text-canvas-accent">
                                  Block {block.sequence}
                                </span>
                                <span className="text-[10px] text-canvas-muted">
                                  turns {block.start_turn_index}–{block.end_turn_index}
                                </span>
                              </div>
                              <h3 className="mt-0.5 text-sm font-semibold text-canvas-text">{block.title}</h3>
                              <p className="mt-1 text-[11px] text-canvas-muted">{formatTime(block.started_at)}</p>
                            </div>
                          </IconButton>
                          <IconButton
                            onClick={(event) => { event.stopPropagation(); forkFrom(block); }}
                            disabled={forking !== null || isolated}
                            className="mt-1 mr-1 shrink-0 flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-canvas-accent/50 text-xs text-canvas-accent hover:bg-canvas-accent/10 disabled:opacity-40"
                            tooltip={isolated
                              ? 'Boundary containers cannot fork from earlier session history'
                              : `Create a new session with history through block ${block.sequence}`}
                          >
                            {forking === block.id
                              ? <Loader2 size={12} className="animate-spin" />
                              : <GitFork size={12} />}
                            Fork from here
                          </IconButton>
                        </div>

                        {isExpanded && (
                          <div
                            id={`context-block-${block.id}`}
                            className="border-t border-canvas-border px-4 py-4 space-y-4"
                          >
                            <section>
                              <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider font-semibold text-canvas-muted">
                                <CircleDot size={11} /> Goal
                              </div>
                              <p className="mt-1.5 text-sm text-canvas-text whitespace-pre-wrap">{block.goal}</p>
                            </section>

                            {block.decisions.length > 0 && (
                              <section>
                                <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider font-semibold text-canvas-muted">
                                  <Lightbulb size={11} /> Decisions and findings
                                </div>
                                <ul className="mt-1.5 space-y-1">
                                  {block.decisions.map((decision) => (
                                    <li key={decision} className="text-xs text-canvas-text flex gap-2">
                                      <span className="text-canvas-accent">•</span>
                                      <span>{decision}</span>
                                    </li>
                                  ))}
                                </ul>
                              </section>
                            )}

                            {block.outcome ? (
                              <section>
                                <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider font-semibold text-canvas-muted">
                                  <Flag size={11} /> Outcome
                                </div>
                                <p className="mt-1.5 text-sm text-canvas-text whitespace-pre-wrap">{block.outcome}</p>
                              </section>
                            ) : (
                              <p className="text-xs italic text-canvas-muted">This branch is still in progress.</p>
                            )}

                            <ConversationLatestDirection block={block} />

                            <details className="rounded-lg border border-canvas-border">
                              <summary className="cursor-pointer px-3 py-2 text-xs text-canvas-muted hover:text-canvas-text">
                                Underlying messages ({block.turn_count})
                              </summary>
                              <div className="border-t border-canvas-border divide-y divide-canvas-border max-h-80 overflow-y-auto">
                                {block.turns.map((turn) => (
                                  <div key={turn.turn_index} className="px-3 py-3 space-y-2">
                                    {turn.user_message && (
                                      <div>
                                        <div className="text-[9px] uppercase font-semibold text-canvas-accent">You</div>
                                        <p className="mt-0.5 text-xs text-canvas-text whitespace-pre-wrap">{turn.user_message}</p>
                                      </div>
                                    )}
                                    {turn.assistant_response && (
                                      <div>
                                        <div className="text-[9px] uppercase font-semibold text-emerald-400">{cliName}</div>
                                        <p className="mt-0.5 text-xs text-canvas-muted whitespace-pre-wrap">{turn.assistant_response}</p>
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </details>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          )}
          </>}
          </div>
          <div id="context-timeline-live" hidden={view !== 'live'}>
          {view === 'live' && loadedSessionId.current === sourceKey && <>
          {loading && !live?.messages.length && (
            <div className="h-full flex items-center justify-center gap-2 text-sm text-canvas-muted">
              <Loader2 size={16} className="animate-spin" /> Loading live messages…
            </div>
          )}
          {!loading && !error && linked && !live?.messages.length && live?.status !== 'unavailable' && (
            <p className="text-center text-sm text-canvas-muted">
              No live messages right now. New messages show here while they are recorded, then move to Blocks once saved.
            </p>
          )}
          <ConversationLiveMessages live={live} cli={session.cli} />
          </>}
          </div>
          <div id="context-timeline-activity" hidden={view !== 'activity'}>
            {view === 'activity' && <SessionActivityView key={session.id} sessionId={session.id} cli={session.cli} />}
          </div>
        </div>
      </div>
    </div>
  );
}
