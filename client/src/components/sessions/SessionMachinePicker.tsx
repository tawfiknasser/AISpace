import React, { useState } from 'react';
import { useStore } from '../../lib/state/store';
import { setSessionMachine } from '../../lib/api/api';
import { SESSION_CLI_INFO } from '../../lib/sessions/sessionCli';
import type { Session } from '../../types';
import { platformLabel } from '../panels/MachinesPanel';

export default function SessionMachinePicker({ session }: { session: Session }) {
  const machines = useStore((state) => state.machines);
  const openMachines = useStore((state) => state.openMachines);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = session.machine_id ?? '';
  const known = !current || machines.some((machine) => machine.id === current);
  const externallyManaged = session.copilot_app_managed === 1;
  const { label: cliLabel, remote: cliRunsRemotely } = SESSION_CLI_INFO[session.cli ?? 'copilot'];
  // Remote sessions run unattended, which "Confirm sensitive actions" cannot do.
  const needsUnattended = !current && session.permission_mode === 'ask';

  const change = async (value: string) => {
    setSaving(true);
    setError(null);
    try {
      await setSessionMachine(session.id, value || null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not change where this session runs');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-1.5 text-[11px] leading-snug">
      <label className="block">
        <span className="text-canvas-muted">Runs on</span>
        <select
          aria-label="Runs on"
          value={current}
          disabled={saving || externallyManaged}
          onChange={(event) => void change(event.target.value)}
          className="mt-1 w-full rounded-md border border-canvas-border bg-canvas-bg px-2 py-1.5 text-canvas-text focus:border-canvas-accent focus:outline-none disabled:opacity-50"
        >
          <option value="">This computer</option>
          {machines.map((machine) => (
            <option key={machine.id} value={machine.id} disabled={needsUnattended || !cliRunsRemotely}>
              {machine.name} · {machine.online ? 'online' : 'offline'}{machine.info.platform ? ` · ${platformLabel(machine.info.platform)}` : ''}
            </option>
          ))}
          {!known && <option value={current}>Removed machine</option>}
        </select>
      </label>
      {current ? (
        <p className="text-[10px] text-canvas-muted">
          Messages, flows and worker runs start this session on that machine. The terminal button opens it in a Copilot window there.
        </p>
      ) : !cliRunsRemotely && machines.length > 0 ? (
        <p className="text-[10px] text-canvas-muted">{cliLabel} sessions run on this computer only.</p>
      ) : needsUnattended && machines.length > 0 ? (
        <p className="text-[10px] text-canvas-muted">
          To run it on another machine, first change its permission level from "Confirm sensitive actions"; remote sessions run unattended.
        </p>
      ) : machines.length === 0 ? (
        <button type="button" className="text-[10px] text-canvas-accent hover:underline" onClick={openMachines}>
          Connect another computer
        </button>
      ) : null}
      {externallyManaged && <p className="text-[10px] text-canvas-muted">Copilot App sessions always run on this computer.</p>}
      {error && <p className="text-[10px] text-red-400" role="alert">{error}</p>}
    </div>
  );
}
