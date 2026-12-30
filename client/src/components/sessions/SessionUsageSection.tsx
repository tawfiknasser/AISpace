import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { fetchSessionUsage } from '../../lib/api/api';
import { compactNumber, exactNumber, formatCredits, share } from '../../lib/sessions/sessionUsage';
import type { Session, SessionUsage } from '../../types';

const REFRESH_MS = 30_000;

/** Tokens, calls and credits this session has used. */
export default function SessionUsageSection({ session }: { session: Session }) {
  const [usage, setUsage] = useState<SessionUsage | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      fetchSessionUsage(session.id)
        .then((next) => { if (!cancelled) { setUsage(next); setError(null); } })
        .catch((reason) => { if (!cancelled) setError(reason instanceof Error ? reason.message : 'Could not load usage'); });
    };
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [session.id, session.status, session.copilot_session_id]);

  if (usage === null) {
    return error
      ? <p className="text-[11px] text-red-300">{error}</p>
      : (
        <p className="flex items-center gap-2 text-[11px] text-canvas-muted">
          <Loader2 size={12} className="animate-spin" /> Loading usage…
        </p>
      );
  }

  if (!usage.available) {
    return <p className="text-[11px] text-canvas-muted" data-testid="session-usage">{usage.reason ?? 'No usage yet.'}</p>;
  }

  const { tokens } = usage;
  const parts: Array<[string, number]> = [
    ['New input', tokens.input],
    ['Cache read', tokens.cacheRead],
    ['Cache write', tokens.cacheWrite],
    ['Output', tokens.output],
  ];

  return (
    <div className="space-y-2 text-[11px] leading-snug" data-testid="session-usage">
      <div className="flex items-baseline gap-2">
        <span className="text-lg font-semibold text-canvas-text" title={`${exactNumber(tokens.total)} tokens`} data-testid="session-usage-total">
          {compactNumber(tokens.total)}
        </span>
        <span className="text-canvas-muted">tokens</span>
      </div>

      <div className="grid grid-cols-2 gap-1">
        {parts.map(([label, value]) => (
          <div key={label} className="rounded-lg border border-canvas-border bg-canvas-bg px-2 py-1" title={`${exactNumber(value)} tokens`}>
            <span className="block text-[10px] text-canvas-muted">{label}</span>
            <span className="text-canvas-text">{compactNumber(value)}</span>
            <span className="ml-1 text-[10px] text-canvas-muted">{share(value, tokens.total)}</span>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-canvas-muted">
        <span><span className="text-canvas-text">{exactNumber(usage.calls)}</span> model calls</span>
        {usage.premiumRequests !== null && (
          <span><span className="text-canvas-text">{exactNumber(usage.premiumRequests)}</span> premium requests</span>
        )}
        {usage.aiCredits !== null && (
          <span><span className="text-canvas-text">{formatCredits(usage.aiCredits)}</span> AI credits</span>
        )}
      </div>

      {usage.models.length > 1 && (
        <div className="space-y-0.5" data-testid="session-usage-models">
          {usage.models.map((model) => (
            <div key={model.model} className="flex justify-between gap-2" title={`${exactNumber(model.total)} tokens`}>
              <span className="truncate text-canvas-text">{model.model}</span>
              <span className="shrink-0 text-canvas-muted">
                {compactNumber(model.total)} · {exactNumber(model.calls)} calls
              </span>
            </div>
          ))}
        </div>
      )}

      <p className="text-[10px] text-canvas-muted">
        Most tokens are cache reads: each call re-reads the conversation, at a lower price. Sub-agents included.
      </p>
    </div>
  );
}
