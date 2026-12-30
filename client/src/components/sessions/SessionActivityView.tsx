import React, { useEffect, useState } from 'react';
import {
  Activity, CircleDot, GitFork, Loader2, RefreshCw, TerminalSquare,
  Wrench,
} from 'lucide-react';
import { useStore } from '../../lib/state/store';
import { sessionCliName } from '../../lib/sessions/sessionCli';
import type { SessionCli } from '../../types';
import ActivityEventDetails from './ActivityEventDetails';
import {
  activityStateLabel, fetchSessionActivity, formatActivityTime,
  type ActivityEvent, type SessionActivity,
} from '../../lib/sessions/sessionActivity';

const KIND_ICON = {
  status: CircleDot,
  tool: Wrench,
  process: TerminalSquare,
  context_link: GitFork,
  turn: Activity,
};

function EventRow({ event, cli }: { event: ActivityEvent; cli?: SessionCli }) {
  const Icon = KIND_ICON[event.kind];
  const failed = event.state === 'failed';
  const active = event.state === 'running' || event.state === 'started';
  return (
    <li className="relative pl-10">
      <span className={`absolute left-1 top-3 flex h-7 w-7 items-center justify-center rounded-full border bg-canvas-surface ${
        failed ? 'border-red-500/50 text-red-300'
          : active ? 'border-canvas-accent/60 text-canvas-accent'
            : 'border-canvas-border text-canvas-muted'
      }`}>
        <Icon size={14} aria-hidden="true" />
      </span>
      <div className="rounded-lg border border-canvas-border bg-canvas-bg px-3 py-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-semibold text-canvas-text">{event.title}</span>
          <span className={`rounded-full px-2 py-0.5 text-[10px] ${
            failed ? 'bg-red-900/30 text-red-300'
              : active ? 'bg-canvas-accent/10 text-canvas-accent'
                : 'bg-canvas-border/50 text-canvas-muted'
          }`}>
            {activityStateLabel(event.state)}
          </span>
          <span className="ml-auto text-[10px] text-canvas-muted">
            {event.execution?.status === 'available' && !event.execution.recordedAt
              ? 'Timestamp unavailable' : formatActivityTime(event.timestamp)}
          </span>
        </div>
        {event.detail && <p className="mt-1 text-xs text-canvas-muted">{event.detail}</p>}
        <p className="mt-1 text-[10px] uppercase tracking-wide text-canvas-muted">
          {event.source === 'copilot' ? `${sessionCliName(cli)} event stream` : 'AI Space'}
        </p>
        <ActivityEventDetails event={event} />
      </div>
    </li>
  );
}

export function ActivitySnapshot({ activity, cli }: { activity: SessionActivity; cli?: SessionCli }) {
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-canvas-border bg-canvas-bg px-4 py-3 text-xs text-canvas-muted">
        <p>{activity.privacyNotice}</p>
        <p className="mt-2">
          Newest first. Showing at most {activity.limits.maxEvents.toLocaleString()} normalized events from a bounded{' '}
          {(activity.limits.maxReadBytes / (1024 * 1024)).toLocaleString()} MiB log window.
        </p>
        {activity.limits.maxFieldChars !== undefined && activity.limits.maxDetailBytes !== undefined && (
          <p className="mt-2">
            Expand an event for recorded execution details. Up to {activity.limits.maxFieldChars.toLocaleString()} characters per field,
            {' '}{activity.limits.messageExcerptChars?.toLocaleString()} per message excerpt,
            {' '}{(activity.limits.maxDetailBytes / 1024).toLocaleString()} KiB of serialized details total (newest first).
            Structured previews are limited to {activity.limits.maxCollectionEntries} entries per collection,
            {' '}{activity.limits.maxDetailDepth} levels, and {activity.limits.maxNodesPerField} nodes per field.
            Correlations and durations use only explicit records within the bounded {sessionCliName(cli)} read window.
            A matching event’s separate row may be outside the combined event limit.
          </p>
        )}
      </div>

      {(activity.partial || activity.truncated) && (
        <aside role="status" className="rounded-lg border border-yellow-500/30 bg-yellow-900/20 px-4 py-3 text-xs text-yellow-200">
          <p className="font-semibold">Partial activity snapshot.</p>
          <ul className="mt-1 list-disc space-y-1 pl-4">
            {activity.warnings.map((warning) => <li key={warning.code}>{warning.message}</li>)}
          </ul>
        </aside>
      )}

      {activity.events.length === 0 ? (
        <p role="status" className="py-8 text-center text-sm text-canvas-muted">
          {activity.status === 'unavailable'
            ? activity.unavailableReason || 'Session activity is unavailable.'
            : 'No session activity has been recorded yet.'}
        </p>
      ) : (
        <ol aria-label="Session activity, newest first" className="relative space-y-3 before:absolute before:bottom-3 before:left-[18px] before:top-3 before:w-px before:bg-canvas-border">
          {activity.events.slice().reverse().map((event) => <EventRow key={event.id} event={event} cli={cli} />)}
        </ol>
      )}
    </div>
  );
}

export function ActivityLoadState({
  loading, error, hasSnapshot,
}: {
  loading: boolean;
  error: string | null;
  hasSnapshot: boolean;
}) {
  return (
    <>
      {loading && !hasSnapshot && (
        <p role="status" className="flex items-center justify-center gap-2 py-8 text-sm text-canvas-muted">
          <Loader2 size={16} className="animate-spin" /> Loading session activity…
        </p>
      )}
      {error && (
        <div role="alert" className="rounded-lg border border-red-500/30 bg-red-900/20 px-4 py-3 text-xs text-red-300">
          {error}
          {hasSnapshot && <p className="mt-1">Showing the last successful snapshot while refresh retries.</p>}
        </div>
      )}
    </>
  );
}

export default function SessionActivityView({ sessionId, cli }: { sessionId: string; cli?: SessionCli }) {
  const timelineRevision = useStore((state) => state.timelineInvalidations[sessionId] ?? 0);
  const realtimeEpoch = useStore((state) => state.realtimeEpoch);
  const [activity, setActivity] = useState<SessionActivity | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let stopped = false;
    const deadline = window.setTimeout(() => controller.abort(), 15_000);
    setLoading(true);
    fetchSessionActivity(sessionId, controller.signal)
      .then((result) => {
        if (stopped) return;
        setActivity(result);
        setLoadedAt(new Date().toISOString());
        setError(null);
      })
      .catch((reason) => {
        if (!stopped) {
          setError(reason instanceof Error ? reason.message : 'Could not load session activity.');
        }
      })
      .finally(() => {
        window.clearTimeout(deadline);
        if (!stopped) setLoading(false);
      });
    return () => {
      stopped = true;
      window.clearTimeout(deadline);
      controller.abort();
    };
  }, [sessionId, refreshKey, timelineRevision, realtimeEpoch]);

  return (
    <div className="max-w-4xl mx-auto space-y-4" aria-busy={loading}>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-canvas-muted">
        <p>
          Updates stream while connected.
          {loadedAt && <span className="ml-2">Snapshot loaded {formatActivityTime(loadedAt)}</span>}
        </p>
        <button
          type="button"
          onClick={() => setRefreshKey((value) => value + 1)}
          disabled={loading}
          className="flex items-center gap-1.5 rounded-md border border-canvas-border px-2.5 py-1.5 text-canvas-text hover:bg-canvas-border disabled:opacity-40 focus-visible:outline focus-visible:outline-canvas-accent"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} aria-hidden="true" />
          {loading && activity ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      <ActivityLoadState loading={loading} error={error} hasSnapshot={activity !== null} />
      {activity && <ActivitySnapshot activity={activity} cli={cli} />}
    </div>
  );
}
