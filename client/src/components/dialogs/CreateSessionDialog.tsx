import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Bot, Loader2, Server, ShieldCheck, Terminal, X } from 'lucide-react';
import { createSession, openTerminal, sendUserMessage } from '../../lib/api/api';
import { PERMISSION_OPTIONS } from '../../lib/sessions/sessionPermissions';
import { useStore } from '../../lib/state/store';
import { platformLabel } from '../panels/MachinesPanel';
import type { PermissionMode, SessionCli } from '../../types';
import { SESSION_CLI_INFO, SESSION_CLI_OPTIONS, sessionCliName } from '../../lib/sessions/sessionCli';
import { useDefaultCli } from '../../hooks/useCli';
import { PHONE_SHEET_BACKDROP, PHONE_SHEET_PANEL } from '../../lib/state/responsive';
import { PromptTemplatesButton } from './PromptTemplates';

interface CreateSessionDialogProps {
  defaultName: string;
  tabId?: string;
  onClose: () => void;
}

export default function CreateSessionDialog({
  defaultName,
  tabId,
  onClose,
}: CreateSessionDialogProps) {
  const [name, setName] = useState(defaultName);
  const defaultCli = useDefaultCli();
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(defaultCli === 'claude' ? 'assisted' : 'ask');
  const [noAskUser, setNoAskUser] = useState(false);
  const machines = useStore((state) => state.machines);
  const openMachines = useStore((state) => state.openMachines);
  const [machineId, setMachineId] = useState('');
  const [cli, setCli] = useState<SessionCli | null>(defaultCli);
  const cliTouched = useRef(false);
  const chooseCli = (value: SessionCli) => {
    setCli(value);
    // Chatting from the panel runs in the background, where nobody can approve single actions.
    if (value === 'claude') setPermissionMode((mode) => (mode === 'ask' ? 'assisted' : mode));
  };
  useEffect(() => {
    if (defaultCli && !cliTouched.current) chooseCli(defaultCli);
  }, [defaultCli]);
  const aiName = cli ? sessionCliName(cli) : 'The AI';
  const [firstPrompt, setFirstPrompt] = useState('');
  // Kept if the session was created but its terminal did not open, so a retry only opens the terminal.
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [fullAccessConfirmed, setFullAccessConfirmed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !creating) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [creating, onClose]);

  const canCreate =
    name.trim().length > 0 &&
    cli !== null &&
    (permissionMode !== 'full_access' || fullAccessConfirmed) &&
    !creating;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canCreate || !cli) return;

    setCreating(true);
    setError(null);
    try {
      let id = createdId;
      if (!id) {
        // Land in the middle of what the user is looking at, not a random spot.
        const spot = useStore.getState().mapCenterSpot?.({ width: 240, height: 120 });
        id = (await createSession({
          name: name.trim(),
          tabId,
          ...(spot ?? {}),
          permissionMode,
          noAskUser,
          ...(machineId ? { machineId } : {}),
          cli,
        })).id;
        setCreatedId(id);
      }
      if (machineId) {
        try {
          await openTerminal(id, firstPrompt.trim() || undefined);
        } catch (reason) {
          // A machine with no desktop can't show a window; it still works through messages.
          if ((reason as { code?: string })?.code === 'no-desktop') {
            if (firstPrompt.trim()) await sendUserMessage(id, firstPrompt.trim());
            onClose();
            return;
          }
          throw new Error(`The session was created, but its terminal did not open there: ${reason instanceof Error ? reason.message : 'unknown error'}`);
        }
      }
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not create session');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6 backdrop-blur-sm ${PHONE_SHEET_BACKDROP}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !creating) onClose();
      }}
    >
      <form
        onSubmit={submit}
        className={`flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-canvas-border bg-canvas-surface shadow-2xl ${PHONE_SHEET_PANEL}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-session-title"
      >
        <div className="flex items-center gap-3 border-b border-canvas-border px-5 py-4">
          <ShieldCheck size={18} className="text-canvas-accent" />
          <div>
            <h2 id="create-session-title" className="text-sm font-semibold text-canvas-text">
              Create session
            </h2>
            <p className="mt-0.5 text-[11px] text-canvas-muted">
              Choose how independently the agent works and what this session may access.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={creating}
            className="ml-auto rounded-md p-1.5 text-canvas-muted hover:bg-canvas-border hover:text-canvas-text disabled:opacity-40"
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          <label className="block">
            <span className="text-xs font-medium text-canvas-text">Session name</span>
            <input
              autoFocus
              disabled={!!createdId}
              value={name}
              onChange={(event) => setName(event.target.value)}
              className="mt-1.5 w-full rounded-md border border-canvas-border bg-canvas-bg px-3 py-2 text-sm text-canvas-text focus:border-canvas-accent focus:outline-none"
            />
          </label>

          <fieldset disabled={!!createdId} className="disabled:opacity-60">
            <legend className="flex items-center gap-1.5 text-xs font-medium text-canvas-text">
              <Terminal size={12} className="text-canvas-accent" /> CLI
            </legend>
            <div className="mt-2 grid grid-cols-2 gap-2" role="radiogroup" aria-label="CLI">
              {SESSION_CLI_OPTIONS.map((option) => {
                const unavailable = !option.remote && !!machineId;
                return (
                  <label
                    key={option.value}
                    title={unavailable ? `${option.label} runs on this computer only for now.` : undefined}
                    className={`rounded-lg border p-3 transition-colors ${
                      unavailable ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
                    } ${
                      cli === option.value
                        ? 'border-canvas-accent bg-canvas-accent/10'
                        : 'border-canvas-border bg-canvas-bg hover:border-gray-500'
                    }`}
                  >
                    <input
                      type="radio"
                      name="session-cli"
                      value={option.value}
                      checked={cli === option.value}
                      disabled={unavailable}
                      onChange={() => { cliTouched.current = true; chooseCli(option.value); }}
                      className="sr-only"
                    />
                    <span className="text-xs font-medium text-canvas-text">{option.label}</span>
                    <span className="mt-1 block text-[10px] leading-relaxed text-canvas-muted">
                      {unavailable ? 'Runs on this computer only for now.' : option.description}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          <div>
            {machines.length > 0 ? (
              <>
              <label className="block">
                <span className="flex items-center gap-1.5 text-xs font-medium text-canvas-text">
                  <Server size={12} className="text-canvas-accent" /> Runs on
                </span>
                <select
                  aria-label="Runs on"
                  value={machineId}
                  disabled={!!createdId}
                  onChange={(event) => {
                    setMachineId(event.target.value);
                    // Other machines run Copilot, so a default that arrives later must not change it.
                    if (event.target.value && !cli) { cliTouched.current = true; chooseCli('copilot'); }
                    // Remote sessions run unattended, so they need a level that does not stop to ask.
                    if (event.target.value && permissionMode === 'ask') setPermissionMode('workspace_tools');
                  }}
                  className="mt-1.5 w-full rounded-md border border-canvas-border bg-canvas-bg px-3 py-2 text-sm text-canvas-text focus:border-canvas-accent focus:outline-none"
                >
                  <option value="">This computer</option>
                  {machines.map((machine) => (
                    <option key={machine.id} value={machine.id} disabled={!!cli && !SESSION_CLI_INFO[cli].remote}>
                      {machine.name} · {machine.online ? 'online' : 'offline'}{machine.info.platform ? ` · ${platformLabel(machine.info.platform)}` : ''}
                    </option>
                  ))}
                </select>
                {machineId && (
                  <span className="mt-1 block text-[10px] text-canvas-muted">
                    Copilot opens in a terminal window on that machine, ready for you to type in. You follow it here on its card.
                  </span>
                )}
              </label>
              {machineId && (
                <label className="mt-3 block">
                  <span className="text-xs font-medium text-canvas-text">First prompt <span className="font-normal text-canvas-muted">(optional)</span></span>
                  <textarea
                    aria-label="First prompt"
                    value={firstPrompt}
                    onChange={(event) => setFirstPrompt(event.target.value)}
                    rows={3}
                    placeholder="Leave empty to just open Copilot there, or type what it should start with."
                    className="mt-1.5 w-full resize-y rounded-md border border-canvas-border bg-canvas-bg px-3 py-2 text-sm text-canvas-text placeholder:text-canvas-muted/70 focus:border-canvas-accent focus:outline-none"
                  />
                  <PromptTemplatesButton value={firstPrompt} onChange={setFirstPrompt} />
                </label>
              )}
              </>
            ) : (
              <p className="flex items-center gap-1.5 text-[11px] text-canvas-muted">
                <Server size={12} /> Runs on this computer.
                <button
                  type="button"
                  className="text-canvas-accent hover:underline"
                  onClick={() => { onClose(); openMachines(); }}
                >
                  Connect another computer
                </button>
              </p>
            )}
          </div>

          <fieldset disabled={!!createdId} className="disabled:opacity-60">
            <legend className="text-xs font-medium text-canvas-text">Working style</legend>
            <p className="mt-1 text-[11px] text-canvas-muted">
              This controls clarification questions, independently of access permissions.
            </p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {[
                {
                  value: false,
                  label: 'Interactive',
                  description: `${aiName} may pause to ask for clarification.`,
                },
                {
                  value: true,
                  label: 'Independent',
                  description: `${aiName} makes reasonable assumptions and continues.`,
                },
              ].map((option) => (
                <label
                  key={option.label}
                  className={`cursor-pointer rounded-lg border p-3 transition-colors ${
                    noAskUser === option.value
                      ? 'border-canvas-accent bg-canvas-accent/10'
                      : 'border-canvas-border bg-canvas-bg hover:border-gray-500'
                  }`}
                >
                  <input
                    type="radio"
                    name="working-style"
                    checked={noAskUser === option.value}
                    onChange={() => setNoAskUser(option.value)}
                    className="sr-only"
                  />
                  <span className="flex items-center gap-2 text-xs font-medium text-canvas-text">
                    <Bot size={13} className="text-canvas-accent" />
                    {option.label}
                  </span>
                  <span className="mt-1 block text-[10px] leading-relaxed text-canvas-muted">
                    {option.description}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset disabled={!!createdId} className="disabled:opacity-60">
            <legend className="text-xs font-medium text-canvas-text">Permission level</legend>
            <div className="mt-2 space-y-2">
              {PERMISSION_OPTIONS.map((option) => {
                const selected = permissionMode === option.value;
                const fullAccess = option.value === 'full_access';
                const unavailable = !!machineId && option.value === 'ask';
                return (
                  <label
                    key={option.value}
                    className={`block rounded-lg border p-3 transition-colors ${
                      unavailable
                        ? 'cursor-not-allowed border-canvas-border bg-canvas-bg opacity-50'
                        : selected
                        ? fullAccess
                          ? 'border-red-500/70 bg-red-500/10'
                          : 'border-canvas-accent bg-canvas-accent/10'
                        : 'cursor-pointer border-canvas-border bg-canvas-bg hover:border-gray-500'
                    }`}
                  >
                    <input
                      type="radio"
                      name="permission-level"
                      disabled={unavailable}
                      value={option.value}
                      checked={selected}
                      onChange={() => {
                        setPermissionMode(option.value);
                        if (!fullAccess) setFullAccessConfirmed(false);
                      }}
                      className="sr-only"
                    />
                    <span className="flex items-center gap-2">
                      <span className={`text-xs font-medium ${fullAccess ? 'text-red-300' : 'text-canvas-text'}`}>
                        {option.label}
                      </span>
                      {option.risk === 'experimental' && (
                        <span className="rounded bg-yellow-500/15 px-1.5 py-0.5 text-[9px] uppercase text-yellow-200">
                          Experimental
                        </span>
                      )}
                    </span>
                    <span className="mt-1 block text-[10px] leading-relaxed text-canvas-muted">
                      {unavailable ? 'Not available on another machine: it runs unattended and cannot stop to ask you.' : option.description(cli)}
                    </span>
                    {selected && (
                      <span className="mt-2 grid grid-cols-3 gap-2 text-[9px]">
                        <span><strong className="block text-canvas-muted">Commands and edits</strong>{option.capabilities.tools}</span>
                        <span><strong className="block text-canvas-muted">Websites</strong>{option.capabilities.websites}</span>
                        <span><strong className="block text-canvas-muted">Outside workspace</strong>{option.capabilities.outsideWorkspace}</span>
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
          </fieldset>

          {permissionMode === 'full_access' && (
            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/10 p-3">
              <input
                type="checkbox"
                disabled={!!createdId}
                checked={fullAccessConfirmed}
                onChange={(event) => setFullAccessConfirmed(event.target.checked)}
                className="mt-0.5 accent-red-500"
              />
              <span className="text-[11px] leading-relaxed text-red-200">
                I understand this session can modify files anywhere on this computer and execute commands without approval.
              </span>
            </label>
          )}

          {error && (
            <p className="flex items-center gap-2 text-[11px] text-red-300" role="alert">
              <AlertTriangle size={13} /> {error}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-canvas-border px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={creating}
            className="rounded-md border border-canvas-border px-3 py-1.5 text-xs text-canvas-muted hover:text-canvas-text disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!canCreate}
            className="flex items-center gap-1.5 rounded-md bg-canvas-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-600 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {creating && <Loader2 size={12} className="animate-spin" />}
            {createdId ? 'Open terminal there' : machineId ? 'Create and open terminal' : 'Create session'}
          </button>
        </div>
      </form>
    </div>
  );
}
