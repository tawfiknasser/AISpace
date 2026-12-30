import React, { useState } from 'react';
import { setSessionCli } from '../../lib/api/api';
import { SESSION_CLI_INFO, SESSION_CLI_OPTIONS, sessionCliLabel } from '../../lib/sessions/sessionCli';
import type { Session, SessionCli } from '../../types';

export default function SessionCliPicker({ session }: { session: Session }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current: SessionCli = session.cli ?? 'copilot';
  const lockReason = session.copilot_app_managed === 1
    ? 'Copilot App sessions always run GitHub Copilot CLI.'
    : session.cli_locked
      ? 'Set once the first conversation starts. Fork or create a new session to use another CLI.'
      : null;

  const change = async (value: SessionCli) => {
    setSaving(true);
    setError(null);
    try {
      await setSessionCli(session.id, value);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not change the CLI');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-1.5 text-[11px] leading-snug">
      {lockReason ? (
        <p className="text-canvas-text">{sessionCliLabel(current)}</p>
      ) : (
        <label className="block">
          <span className="text-canvas-muted">Runs with</span>
          <select
            aria-label="Session CLI"
            value={current}
            disabled={saving}
            onChange={(event) => void change(event.target.value as SessionCli)}
            className="mt-1 w-full rounded-md border border-canvas-border bg-canvas-bg px-2 py-1.5 text-canvas-text focus:border-canvas-accent focus:outline-none disabled:opacity-50"
          >
            {SESSION_CLI_OPTIONS.map((option) => (
              <option key={option.value} value={option.value} disabled={option.value !== 'copilot' && !!session.machine_id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <p className="text-[10px] text-canvas-muted">
        {lockReason ?? (current === 'copilot'
          ? 'You can change this until the first conversation starts.'
          : `${SESSION_CLI_INFO[current].description} You can change this until the first conversation starts.`)}
      </p>
      {error && <p className="text-[10px] text-red-400" role="alert">{error}</p>}
    </div>
  );
}
