import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Inbox, Loader2, Send, Square, TerminalSquare } from 'lucide-react';
import { fetchSessionChat, sendSessionChat, stopSessionChat } from '../../lib/api/api';
import { useStore } from '../../lib/state/store';
import { MarkdownContent } from '../documents/MarkdownView';
import type { Session, SessionChat as SessionChatState, SessionChatMessage } from '../../types';

const POLL_MS = 2500;
/** Keep polling this long after a send, until the reply shows up in the log. */
const AFTER_SEND_MS = 90_000;
const NEAR_BOTTOM_PX = 80;

/** Unsent text per session, so switching sessions does not lose a draft. */
const drafts = new Map<string, string>();

/** Prompts AI Space itself sent (message deliveries and reminders), shown as small notices. */
export function systemNotice(content: string): string | null {
  const text = content.trimStart();
  if (text.startsWith('[AI Space messages]')) return 'AI Space delivered messages';
  if (text.startsWith('[AI Space]')) return 'AI Space reminder';
  return null;
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

/** True once the conversation log holds this prompt as a user message after `since`. */
export function promptLanded(messages: SessionChatMessage[], prompt: string, since: number): boolean {
  const wanted = squash(prompt);
  return messages.some((message) => message.role === 'user'
    && squash(message.content) === wanted
    && (!message.timestamp || Date.parse(message.timestamp) >= since - 5_000));
}

function Notice({ label, content }: { label: string; content: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="text-[11px] text-canvas-muted">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="inline-flex items-center gap-1 hover:text-canvas-text"
        aria-expanded={open}
      >
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <Inbox size={12} />
        {label}
      </button>
      {open && (
        <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded border border-canvas-border bg-canvas-bg/60 p-2 text-[11px]">
          {content}
        </pre>
      )}
    </div>
  );
}

const FOLD_CHARS = 600;

function UserBubble({ content, pending = false }: { content: string; pending?: boolean }) {
  const [open, setOpen] = useState(false);
  const folded = !open && content.length > FOLD_CHARS;
  return (
    <div className="flex justify-end">
      <div
        className={`max-w-[85%] whitespace-pre-wrap break-words rounded-lg rounded-br-sm px-3 py-2 text-xs ${
          pending ? 'bg-canvas-accent/10 text-canvas-text border border-dashed border-canvas-accent/40' : 'bg-canvas-accent/20 text-canvas-text'
        }`}
        data-chat-role="user"
      >
        {folded ? `${content.slice(0, FOLD_CHARS).trimEnd()}…` : content}
        {content.length > FOLD_CHARS && (
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            className="mt-1 block text-[10px] text-canvas-muted underline hover:text-canvas-text"
          >
            {open ? 'Show less' : 'Show all'}
          </button>
        )}
      </div>
    </div>
  );
}

function ChatMessage({ message }: { message: SessionChatMessage }) {
  const notice = message.role === 'user' ? systemNotice(message.content) : null;
  if (notice) return <Notice label={notice} content={message.content} />;
  if (message.role === 'user') return <UserBubble content={message.content} />;
  return (
    <div className="text-xs text-canvas-text" data-chat-role="assistant">
      <MarkdownContent content={message.content} compact />
      {message.truncated && <p className="mt-1 text-[10px] text-canvas-muted">Shortened. Open its terminal for the full reply.</p>}
    </div>
  );
}

export default function SessionChat({ session }: { session: Session }) {
  const timelineRevision = useStore((state) => state.timelineInvalidations[session.id] ?? 0);
  const realtimeEpoch = useStore((state) => state.realtimeEpoch);
  const deliveryKey = useStore((state) => (state.messaging?.deliveries ?? [])
    .filter((delivery) => delivery.session_id === session.id)
    .map((delivery) => `${delivery.id}:${delivery.status}`)
    .join('|'));

  const [chat, setChat] = useState<SessionChatState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraftState] = useState(() => drafts.get(session.id) ?? '');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ prompt: string; at: number; route: 'background' | 'terminal'; turnId: string | null } | null>(null);
  const [, setTick] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const latestRequest = useRef(0);

  const setDraft = (value: string) => {
    setDraftState(value);
    if (value) drafts.set(session.id, value);
    else drafts.delete(session.id);
  };

  useEffect(() => {
    setChat(null);
    setLoadError(null);
    setSendError(null);
    setSent(null);
    setDraftState(drafts.get(session.id) ?? '');
    stick.current = true;
  }, [session.id]);

  const load = useCallback(async (signal?: AbortSignal) => {
    const request = ++latestRequest.current;
    try {
      const next = await fetchSessionChat(session.id, signal);
      if (request !== latestRequest.current) return;
      setChat(next);
      setLoadError(null);
    } catch (reason) {
      if (signal?.aborted || request !== latestRequest.current) return;
      setLoadError(reason instanceof Error ? reason.message : 'Could not load the chat.');
    }
  }, [session.id]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, timelineRevision, realtimeEpoch, session.status, session.copilot_session_id, deliveryKey]);

  // A background turn that has ended (done, failed or stopped) needs no more waiting.
  const sentTurnEnded = !!sent?.turnId && chat?.turn?.id === sent.turnId && chat.turn.status !== 'running';
  const waitingForSent = !!sent && !sentTurnEnded && Date.now() - sent.at < AFTER_SEND_MS
    && !(chat && promptLanded(chat.messages, sent.prompt, sent.at) && !chat.busy);
  const polling = !!chat?.busy || waitingForSent;
  useEffect(() => {
    if (!polling) return;
    const timer = window.setInterval(() => { void load(); setTick((n) => n + 1); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [polling, load]);

  const onScroll = () => {
    const el = scroller.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
  };
  const messageCount = chat?.messages.length ?? 0;
  const lastContent = chat?.messages[messageCount - 1]?.content.length ?? 0;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messageCount, lastContent, sent, chat?.busy, chat?.turn?.status]);

  const runningTurn = chat?.turn?.status === 'running' ? chat.turn : null;
  const pendingPrompt = (() => {
    if (!chat) return sent?.prompt ?? null;
    if (runningTurn?.prompt && !promptLanded(chat.messages, runningTurn.prompt, Date.parse(runningTurn.started_at))) {
      return runningTurn.prompt;
    }
    if (sent && waitingForSent && !promptLanded(chat.messages, sent.prompt, sent.at)) return sent.prompt;
    return null;
  })();
  const thinking = !!chat?.busy || (!!sent && waitingForSent);
  const endedTurn = sentTurnEnded ? chat!.turn : null;
  const failedTurn = endedTurn?.status === 'failed' && endedTurn.error ? endedTurn : null;
  const stoppedTurn = endedTurn?.status === 'cancelled' ? endedTurn : null;
  // A stopped turn may end before the CLI logs the prompt; still show what was sent.
  const unloggedPrompt = endedTurn && sent && chat && !promptLanded(chat.messages, sent.prompt, sent.at) ? sent.prompt : null;

  const blocked = chat?.route === 'blocked';
  const canSend = !!draft.trim() && !sending && !blocked && !chat?.busy;

  const send = async () => {
    const prompt = draft.trim();
    if (!prompt || !canSend) return;
    setSending(true);
    setSendError(null);
    stick.current = true;
    try {
      const result = await sendSessionChat(session.id, prompt);
      setSent({ prompt, at: Date.now(), route: result.route, turnId: result.turn?.id ?? null });
      setDraft('');
      await load();
    } catch (reason) {
      setSendError(reason instanceof Error ? reason.message : 'Could not send.');
      void load();
    } finally {
      setSending(false);
    }
  };

  const stop = async () => {
    try {
      await stopSessionChat(session.id);
    } catch (reason) {
      setSendError(reason instanceof Error ? reason.message : 'Could not stop.');
    }
    void load();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  };

  const routeHint = chat?.route === 'terminal'
    ? 'Types into its open terminal, as one line.'
    : chat?.route === 'background'
      ? 'Runs in this session’s own conversation, in the background.'
      : null;

  return (
    <div className="flex-1 min-h-0 flex flex-col" data-session-chat>
      <div ref={scroller} onScroll={onScroll} className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3" aria-live="polite">
        {!chat && !loadError && (
          <p className="flex items-center gap-2 text-xs text-canvas-muted"><Loader2 size={12} className="animate-spin" /> Loading chat…</p>
        )}
        {loadError && <p className="text-xs text-red-400">{loadError}</p>}
        {chat?.earlier && <p className="text-center text-[10px] text-canvas-muted">Older messages are not shown.</p>}
        {chat && chat.status === 'unavailable' && chat.reason && <p className="text-xs text-canvas-muted">{chat.reason}</p>}
        {chat && chat.messages.length === 0 && !pendingPrompt && chat.status !== 'unavailable' && (
          <p className="text-xs text-canvas-muted">No messages yet. Write below to talk to this session.</p>
        )}
        {chat?.messages.map((message) => <ChatMessage key={message.id} message={message} />)}
        {pendingPrompt && <UserBubble content={pendingPrompt} pending />}
        {!pendingPrompt && unloggedPrompt && <UserBubble content={unloggedPrompt} />}
        {thinking && (
          <div className="flex items-center gap-2 text-[11px] text-canvas-muted" data-chat-thinking>
            <Loader2 size={12} className="animate-spin" />
            {sent?.route === 'terminal' && !chat?.busy ? 'Sent to its terminal. Waiting for the reply…' : 'Working…'}
          </div>
        )}
        {failedTurn && <p className="text-xs text-red-400">The turn failed: {failedTurn.error}</p>}
        {stoppedTurn && <p className="text-[11px] text-canvas-muted" data-chat-stopped>Stopped.</p>}
      </div>

      <div className="shrink-0 border-t border-canvas-border p-3 space-y-2 bg-canvas-surface">
        {blocked && chat?.blocker && <p className="text-[11px] text-amber-400" data-chat-blocker>{chat.blocker}</p>}
        {sendError && <p className="text-[11px] text-red-400" role="alert">{sendError}</p>}
        <div className="flex items-end gap-2">
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            rows={Math.min(6, Math.max(2, draft.split('\n').length))}
            placeholder={blocked ? 'Can’t send right now' : `Message ${session.name}…`}
            aria-label={`Message ${session.name}`}
            className="flex-1 resize-none rounded-md border border-canvas-border bg-canvas-bg px-2.5 py-2 text-xs text-canvas-text placeholder:text-canvas-muted focus:outline-none focus:border-canvas-accent"
          />
          {runningTurn ? (
            <button
              type="button"
              onClick={() => void stop()}
              className="inline-flex items-center gap-1 rounded-md border border-canvas-border px-2.5 py-2 text-xs text-canvas-text hover:bg-canvas-border"
              title="Stop this turn"
            >
              <Square size={12} /> Stop
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void send()}
              disabled={!canSend}
              className="inline-flex items-center gap-1 rounded-md bg-canvas-accent px-2.5 py-2 text-xs font-medium text-white disabled:opacity-40"
              title="Send (Enter). Shift+Enter adds a line."
            >
              {sending ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />} Send
            </button>
          )}
        </div>
        {routeHint && (
          <p className="flex items-center gap-1 text-[10px] text-canvas-muted">
            {chat?.route === 'terminal' && <TerminalSquare size={11} />}
            {routeHint} Enter sends, Shift+Enter adds a line.
          </p>
        )}
      </div>
    </div>
  );
}
