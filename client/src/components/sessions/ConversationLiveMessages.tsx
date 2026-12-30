import React from 'react';
import { sessionCliName } from '../../lib/sessions/sessionCli';
import type { ContextBlock, ContextBlocksResponse, LiveConversation, SessionCli } from '../../types';

export function ConversationLatestDirection({ block }: { block: ContextBlock }) {
  const latest = block.turns[block.turns.length - 1];
  if (!latest?.user_message || latest.turn_index === block.start_turn_index) return null;
  return (
    <section aria-label="Latest saved direction">
      <h4 className="text-[10px] uppercase tracking-wider font-semibold text-canvas-muted">
        Latest direction · turn {latest.turn_index}
      </h4>
      <p className="mt-1.5 text-xs text-canvas-text whitespace-pre-wrap break-words">{latest.user_message}</p>
    </section>
  );
}

export function SavedHistoryNotice({ history }: { history?: ContextBlocksResponse['history'] }) {
  if (!history || history.status === 'available') return null;
  return (
    <p role="status" className="max-w-4xl mx-auto mb-4 rounded-lg border border-yellow-500/30 bg-yellow-900/20 px-4 py-3 text-xs text-yellow-200">
      {history.reason} Previously loaded saved blocks, if any, are retained.
    </p>
  );
}

export default function ConversationLiveMessages({ live, cli }: { live?: LiveConversation; cli?: SessionCli }) {
  return (
    <div className="max-w-4xl mx-auto space-y-3">
      {live?.status === 'unavailable' && (
        <p role="status" className="text-xs text-canvas-muted">
          {live.reason} {live.retained
            ? 'Showing the last successfully loaded live messages, which may now be stale.'
            : 'Saved turns are still shown when available.'}
        </p>
      )}
      {!!live?.warnings.length && (
        <div role="status" className="rounded-lg border border-yellow-500/30 bg-yellow-900/20 px-4 py-3 text-xs text-yellow-200">
          <p className="font-semibold">Partial live-message snapshot</p>
          {live.warnings.map((warning) => <p key={warning.code} className="mt-1">{warning.message}</p>)}
        </div>
      )}
      {!!live?.messages.length && (
        <section aria-label="Live recorded conversation" className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-canvas-text">Live recorded messages</h3>
            <p className="mt-1 text-xs text-canvas-muted">
              Newest first. Not yet matched to saved turns. No turn numbers or fork cutoffs are assigned here.
              Forking is available only from saved blocks in the Blocks tab.
            </p>
          </div>
          {[...live.messages].reverse().map((message) => (
            <article key={message.id} data-conversation-message={message.id}
              className="rounded-lg border border-canvas-accent/30 bg-canvas-bg px-4 py-3">
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-canvas-muted">
                <span className={message.role === 'user' ? 'text-canvas-accent' : 'text-emerald-400'}>
                  {message.role === 'user' ? 'You' : sessionCliName(cli)} · Recorded live
                </span>
                <span>{message.timestamp ? new Date(message.timestamp).toLocaleString() : 'Timestamp unavailable'}</span>
                {message.state === 'streaming' && <span>Stream fragments · may be incomplete</span>}
              </div>
              <p className="mt-2 text-xs text-canvas-text whitespace-pre-wrap break-words">{message.content}</p>
              {message.truncated && <p className="mt-2 text-xs text-yellow-200">Message text shortened by the live snapshot limit.</p>}
            </article>
          ))}
        </section>
      )}
    </div>
  );
}
