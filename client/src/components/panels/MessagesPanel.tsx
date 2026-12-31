import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, ArrowRight, Pause, Play, RotateCcw, Send, Square, Trash2, Pencil } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import {
  cancelMessageDelivery, deleteMessageChannel, deleteSessionMessage, editSessionMessage, fetchSessionMessage,
  markUserInboxRead, retrySessionMessage, sendUserMessage, setMessagingPaused, updateMessageChannel,
  updateSessionPermissions,
} from '../../lib/api/api';
import type { SessionMessage, SessionMessageStatus } from '../../types';
import {
  canEditMessage, canRetryMessage, channelsForTab, mailboxFor, STATUS_LABELS, unreadIdsForUser, visibleMessages,
} from '../../lib/sessions/messagingView';
import IconButton from '../common/IconButton';
import { PromptTemplatesButton } from '../dialogs/PromptTemplates';

const statusStyles: Record<SessionMessageStatus, string> = {
  queued: 'text-violet-300 border-violet-400/40',
  held: 'text-amber-300 border-amber-400/40',
  delivered: 'text-sky-300 border-sky-400/40',
  read: 'text-canvas-muted border-canvas-border',
  answered: 'text-emerald-300 border-emerald-400/40',
  failed: 'text-red-300 border-red-400/40',
};

const time = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

const iconButton = 'p-1 rounded text-canvas-muted hover:text-canvas-text hover:bg-canvas-border disabled:opacity-40';

function MessageRow({ message, running, onError }: {
  message: SessionMessage;
  running: boolean;
  onError: (error: unknown) => void;
}) {
  const [full, setFull] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const truncated = message.body_length > message.body.length;
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try { await action(); } catch (error) { onError(error); } finally { setBusy(false); }
  };

  return (
    <li className="px-3 py-2 border-b border-canvas-border/60" data-message-id={message.id}>
      <div className="flex items-center gap-1.5 text-[11px]">
        <span className="truncate max-w-[110px] text-canvas-text font-medium" title={message.from_name}>{message.from_name}</span>
        <ArrowRight size={10} className="text-canvas-muted shrink-0" />
        <span className="truncate max-w-[110px] text-canvas-text font-medium" title={message.to_name}>{message.to_name}</span>
        <span className={`ml-auto shrink-0 rounded-full border px-1.5 text-[9px] font-semibold uppercase ${statusStyles[message.status]}`}>
          {running ? 'Reading' : message.to_session_id === null && message.status === 'delivered' ? 'New' : STATUS_LABELS[message.status]}
        </span>
        <span className="shrink-0 text-[9px] text-canvas-muted">{time(message.created_at)}</span>
      </div>
      {editing !== null ? (
        <div className="mt-1.5">
          <textarea
            value={editing}
            onChange={(event) => setEditing(event.target.value)}
            rows={4}
            aria-label="Edit message"
            className="w-full resize-y rounded border border-canvas-border bg-canvas-bg p-1.5 text-xs text-canvas-text focus:border-violet-400 focus:outline-none"
          />
          <div className="mt-1 flex justify-end gap-2 text-[11px]">
            <button type="button" className="text-canvas-muted hover:text-canvas-text" onClick={() => setEditing(null)}>Cancel</button>
            <button
              type="button"
              disabled={busy || !editing.trim()}
              className="text-violet-300 hover:underline disabled:opacity-40"
              onClick={() => run(async () => { await editSessionMessage(message.id, editing); setFull(null); setEditing(null); })}
            >Save</button>
          </div>
        </div>
      ) : (
        <p className="mt-1 whitespace-pre-wrap break-words text-xs text-canvas-muted line-clamp-6">
          {full ?? message.body}
          {truncated && full === null && (
            <button
              type="button"
              className="ml-1 text-violet-300 hover:underline"
              onClick={() => run(async () => setFull((await fetchSessionMessage(message.id)).body))}
            >more</button>
          )}
        </p>
      )}
      {message.error && <p className="mt-1 text-[11px] text-red-300">{message.error}</p>}
      {message.hop > 0 && <p className="mt-0.5 text-[9px] text-canvas-muted">Hop {message.hop}</p>}
      {editing === null && (
        <div className="mt-1 flex items-center gap-0.5">
          {canEditMessage(message) && (
            <IconButton className={iconButton} tooltip="Edit" disabled={busy}
              onClick={() => run(async () => setEditing(full ?? (truncated ? (await fetchSessionMessage(message.id)).body : message.body)))}>
              <Pencil size={11} />
            </IconButton>
          )}
          {canRetryMessage(message) && (
            <IconButton className={iconButton} tooltip={message.status === 'held' ? 'Release' : 'Retry'} disabled={busy}
              onClick={() => run(() => retrySessionMessage(message.id))}>
              <RotateCcw size={11} />
            </IconButton>
          )}
          {running && message.delivery_id && (
            <IconButton className={iconButton} tooltip="Stop reading" disabled={busy}
              onClick={() => run(() => cancelMessageDelivery(message.delivery_id!))}>
              <Square size={11} />
            </IconButton>
          )}
          {!running && (
            <IconButton className={iconButton} tooltip="Delete" disabled={busy}
              onClick={() => run(() => deleteSessionMessage(message.id))}>
              <Trash2 size={11} />
            </IconButton>
          )}
        </div>
      )}
    </li>
  );
}

/** Messages between this project's sessions: the Messages tab of the left panel. */
export default function MessagesPanel() {
  const {
    messaging, messagesSessionId, openMessages, sessions: allSessions, activeTabId,
  } = useStore();
  const sessions = useMemo(
    () => allSessions.filter((s) => s.tab_id === activeTabId && s.kind !== 'document'),
    [allSessions, activeTabId]
  );
  const sessionIds = useMemo(() => new Set(sessions.map((s) => s.id)), [sessions]);
  const scope = messagesSessionId && sessionIds.has(messagesSessionId) ? messagesSessionId : null;
  const messages = useMemo(() => visibleMessages(messaging, sessionIds, scope), [messaging, sessionIds, scope]);
  const channels = useMemo(
    () => channelsForTab(messaging, activeTabId, sessionIds)
      .filter((c) => !scope || c.source_session_id === scope || c.target_session_id === scope),
    [messaging, activeTabId, sessionIds, scope]
  );
  const runningDeliveries = useMemo(
    () => new Set(messaging?.deliveries.filter((d) => d.status === 'running').map((d) => d.id) ?? []),
    [messaging]
  );
  const unreadIds = unreadIdsForUser(messaging, sessionIds);
  const unreadKey = unreadIds.join(',');
  const stuck = sessions
    .filter((s) => !scope || s.id === scope)
    .map((s) => ({ session: s, mailbox: mailboxFor(messaging, s.id) }))
    .filter(({ mailbox }) => mailbox.waitingReason && !mailbox.delivering);
  const nameOf = (id: string) => sessions.find((s) => s.id === id)?.name ?? 'Session';

  const [to, setTo] = useState<string>(scope ?? '');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const report = (e: unknown) => setError(e instanceof Error ? e.message : 'Something went wrong.');

  useEffect(() => { if (scope) setTo(scope); }, [scope]);
  useEffect(() => {
    if (unreadKey) markUserInboxRead(unreadKey.split(',')).catch(() => {});
  }, [unreadKey]);

  const send = async () => {
    if (!to || !draft.trim()) return;
    setSending(true);
    setError(null);
    try {
      await sendUserMessage(to, draft);
      setDraft('');
    } catch (e) { report(e); } finally { setSending(false); }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-messages-panel="">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-canvas-border text-[11px]">
        <select
          value={scope ?? ''}
          onChange={(event) => openMessages(event.target.value || null)}
          aria-label="Show messages for"
          className="min-w-0 flex-1 rounded border border-canvas-border bg-canvas-bg px-1.5 py-0.5 text-[11px] text-canvas-text"
        >
          <option value="">All sessions</option>
          {sessions.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <button
          type="button"
          aria-pressed={!!messaging?.paused}
          onClick={() => setMessagingPaused(!messaging?.paused).catch(report)}
          title={messaging?.paused ? 'Deliveries are paused everywhere. Click to resume.' : 'Pause all deliveries'}
          className={`flex items-center gap-1 rounded border px-1.5 py-0.5 ${messaging?.paused ? 'border-amber-400/50 text-amber-300' : 'border-canvas-border text-canvas-muted hover:text-canvas-text'}`}
        >
          {messaging?.paused ? <Play size={10} /> : <Pause size={10} />}
          {messaging?.paused ? 'Resume' : 'Pause all'}
        </button>
      </div>

      {error && (
        <p role="alert" className="mx-3 mt-2 rounded border border-red-400/40 px-2 py-1 text-[11px] text-red-300">
          {error} <button type="button" className="underline" onClick={() => setError(null)}>Dismiss</button>
        </p>
      )}
      {stuck.map(({ session, mailbox }) => (
        <div key={session.id} className="mx-3 mt-2 rounded border border-amber-400/30 px-2 py-1.5 text-[11px] text-amber-200" data-waiting-session={session.id}>
          <span className="font-semibold">{session.name}</span> has {mailbox.pending} waiting. {mailbox.waitingReason}
          {session.permission_mode === 'ask' && session.copilot_app_managed !== 1 && (
            <button
              type="button"
              className="mt-1 block text-violet-300 hover:underline"
              title="Switches this session to Automatic safety review, so a safety judge approves its actions while it answers in the background."
              onClick={() => updateSessionPermissions(session.id, 'assisted', session.no_ask_user === 1).catch(report)}
            >Allow background replies</button>
          )}
        </div>
      ))}

      <div className="flex-1 overflow-y-auto">
        {channels.length > 0 && (
          <details className="border-b border-canvas-border" open={channels.length <= 3}>
            <summary className="cursor-pointer px-3 py-1.5 text-[10px] uppercase tracking-wider text-canvas-muted font-semibold">
              Connections ({channels.length})
            </summary>
            <ul className="pb-1">
              {channels.map((channel) => (
                <li key={channel.id} className="flex items-center gap-1 px-3 py-0.5 text-[11px]">
                  <span className="truncate text-canvas-text">{nameOf(channel.source_session_id)}</span>
                  <ArrowLeftRight size={10} className="shrink-0 text-violet-300" aria-label="two-way" />
                  <span className="truncate text-canvas-text">{nameOf(channel.target_session_id)}</span>
                  {channel.paused === 1 && <span className="text-[9px] text-amber-300">paused</span>}
                  <span className="ml-auto flex shrink-0 items-center">
                    <IconButton className={iconButton} tooltip={channel.paused ? 'Resume' : 'Pause'}
                      onClick={() => updateMessageChannel(channel.id, { paused: !channel.paused }).catch(report)}>
                      {channel.paused ? <Play size={11} /> : <Pause size={11} />}
                    </IconButton>
                    <IconButton className={iconButton} tooltip="Remove connection"
                      onClick={() => deleteMessageChannel(channel.id).catch(report)}>
                      <Trash2 size={11} />
                    </IconButton>
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}

        {messages.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-canvas-muted">
            No messages yet. Pick “Messaging” in <span className="text-canvas-text">Connect as</span> and draw a line between two sessions, or send one below.
          </p>
        ) : (
          <ul aria-label="Messages">
            {messages.map((message) => (
              <MessageRow
                key={message.id}
                message={message}
                running={!!message.delivery_id && runningDeliveries.has(message.delivery_id) && message.status === 'delivered'}
                onError={report}
              />
            ))}
          </ul>
        )}
      </div>
      <div className="border-t border-canvas-border p-3 space-y-1.5">
        <select
          value={to}
          onChange={(event) => setTo(event.target.value)}
          aria-label="Send to"
          className="w-full rounded border border-canvas-border bg-canvas-bg px-1.5 py-1 text-xs text-canvas-text"
        >
          <option value="">Send to…</option>
          {sessions.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <div className="flex items-end gap-1.5">
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void send(); }}
            rows={2}
            placeholder="Message as you"
            aria-label="Message"
            className="min-w-0 flex-1 resize-none rounded border border-canvas-border bg-canvas-bg p-1.5 text-xs text-canvas-text focus:border-violet-400 focus:outline-none"
          />
          <IconButton
            onClick={() => void send()}
            disabled={sending || !to || !draft.trim()}
            tooltip="Send (⌘/Ctrl+Enter)"
            className="p-2 rounded bg-violet-500/20 text-violet-300 hover:bg-violet-500/30 disabled:opacity-40"
          >
            <Send size={13} />
          </IconButton>
        </div>
        <PromptTemplatesButton value={draft} onChange={setDraft} />
      </div>
    </div>
  );
}
