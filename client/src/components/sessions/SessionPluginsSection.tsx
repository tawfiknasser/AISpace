import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Plus, Puzzle, RefreshCw, Settings2, Trash2, X } from 'lucide-react';
import {
  addPluginSource,
  deletePluginSource,
  refreshPluginSource,
  setSessionPluginAttached,
} from '../../lib/api/api';
import { requestPluginLibraryRefresh } from '../../hooks/useWebSocket';
import { hasManagedTerminalRuntime } from '../../lib/sessions/sessionPermissions';
import { findPlugin, hasPendingPluginChanges } from '../../lib/sessions/sessionPlugins';
import { useStore } from '../../lib/state/store';
import type { Session } from '../../types';

function errorText(reason: unknown, fallback: string): string {
  return reason instanceof Error ? reason.message : fallback;
}

/** Attach and detach plugins for one session, and manage the plugin library. */
export default function SessionPluginsSection({ session }: { session: Session }) {
  const library = useStore((state) => state.pluginLibrary);
  const realtimeEpoch = useStore((state) => state.realtimeEpoch);
  const revealSessionId = useStore((state) => state.pluginsRevealSessionId);
  const clearPluginsReveal = useStore((state) => state.clearPluginsReveal);
  const rootRef = useRef<HTMLDivElement>(null);
  const upsertSession = useStore((state) => state.updateSession);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [managing, setManaging] = useState(false);
  const [location, setLocation] = useState('');
  const [ref, setRef] = useState('');

  useEffect(() => {
    requestPluginLibraryRefresh();
  }, [realtimeEpoch]);

  useEffect(() => {
    if (revealSessionId !== session.id) return;
    rootRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    clearPluginsReveal();
  }, [revealSessionId, session.id, clearPluginsReveal]);

  const externallyManaged = session.copilot_app_managed === 1;
  const attachedKeys = useMemo(() => new Set(session.plugins.map((p) => p.key)), [session.plugins]);
  const available = (library ?? [])
    .map((source) => ({ source, plugins: source.plugins.filter((p) => !attachedKeys.has(p.key)) }))
    .filter((group) => group.plugins.length > 0);
  const pending = hasPendingPluginChanges(session, library);
  const running = hasManagedTerminalRuntime(session);

  const act = async (label: string, action: () => Promise<unknown>, fallback: string) => {
    setBusy(label);
    setError(null);
    try {
      await action();
    } catch (reason) {
      setError(errorText(reason, fallback));
    } finally {
      setBusy(null);
    }
  };

  const setAttached = (sourceId: string, name: string, attached: boolean) =>
    act(`${attached ? 'attach' : 'detach'}:${sourceId}/${name}`, async () => {
      upsertSession(await setSessionPluginAttached(session.id, sourceId, name, attached));
    }, attached ? 'Could not attach plugin' : 'Could not detach plugin');

  const addSource = () =>
    act('add-source', async () => {
      await addPluginSource(location.trim(), ref.trim());
      setLocation('');
      setRef('');
      requestPluginLibraryRefresh();
    }, 'Could not add plugin source');

  return (
    <div ref={rootRef} className="space-y-2 text-[11px] leading-snug">
      {session.plugins.length === 0 ? (
        <p className="text-canvas-muted italic">No plugins attached.</p>
      ) : (
        <div className="space-y-1.5">
          {session.plugins.map((ref) => {
            const found = findPlugin(library, ref.key);
            return (
              <div
                key={ref.key}
                data-testid="attached-plugin"
                className="flex items-start gap-2 rounded-lg border border-canvas-border bg-canvas-bg px-2.5 py-1.5"
              >
                <Puzzle size={12} className="mt-0.5 shrink-0 text-canvas-accent" />
                <div className="min-w-0 flex-1">
                  <p className="text-canvas-text truncate">
                    {ref.name}
                    {found?.plugin.version && (
                      <span className="ml-1 text-[10px] text-canvas-muted">v{found.plugin.version}</span>
                    )}
                  </p>
                  {found ? (
                    <p className="text-[10px] text-canvas-muted truncate" title={found.plugin.description ?? undefined}>
                      {found.plugin.skills.length > 0
                        ? `Skills: ${found.plugin.skills.join(', ')}`
                        : found.plugin.description ?? found.source.name}
                    </p>
                  ) : library !== null ? (
                    <p className="text-[10px] text-red-300">Not found in the library. It will be skipped.</p>
                  ) : null}
                </div>
                <button
                  type="button"
                  aria-label={`Detach ${ref.name}`}
                  title="Detach"
                  disabled={busy !== null || externallyManaged}
                  onClick={() => setAttached(ref.source_id, ref.name, false)}
                  className="shrink-0 rounded p-0.5 text-canvas-muted hover:text-red-300 hover:bg-red-500/10 disabled:opacity-50"
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {!externallyManaged && (
        <select
          aria-label="Attach a plugin"
          value=""
          disabled={busy !== null || available.length === 0}
          onChange={(event) => {
            const [sourceId, ...rest] = event.target.value.split('/');
            if (sourceId && rest.length) void setAttached(sourceId, rest.join('/'), true);
          }}
          className="w-full rounded-md border border-canvas-border bg-canvas-bg px-2 py-1.5 text-canvas-text focus:border-canvas-accent focus:outline-none disabled:opacity-50"
        >
          <option value="">
            {library === null
              ? 'Loading plugins…'
              : available.length === 0
                ? (library.length === 0 ? 'No plugins yet. Add a source below.' : 'All plugins are attached')
                : 'Attach a plugin…'}
          </option>
          {available.map(({ source, plugins }) => (
            <optgroup key={source.id} label={source.name}>
              {plugins.map((plugin) => (
                <option key={plugin.key} value={plugin.key}>
                  {plugin.name}{plugin.version ? ` (v${plugin.version})` : ''}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      )}

      {externallyManaged && (
        <p className="text-[10px] text-sky-200">Managed by GitHub Copilot. Plugins can't be chosen here.</p>
      )}

      {pending && (
        <div className="rounded-md border border-yellow-500/30 bg-yellow-500/10 px-2.5 py-2 text-[10px] text-yellow-100">
          Plugin changes apply after restart. Close this terminal and open it again.
        </div>
      )}
      {running && !pending && session.plugins.length > 0 && (
        <p className="text-[10px] text-canvas-muted">Loaded in the running terminal.</p>
      )}

      <button
        type="button"
        onClick={() => setManaging((value) => !value)}
        className="inline-flex items-center gap-1 text-[10px] text-canvas-muted hover:text-canvas-text"
      >
        <Settings2 size={11} /> {managing ? 'Hide plugin sources' : 'Manage plugin sources'}
      </button>

      {managing && (
        <div className="space-y-2 rounded-md border border-canvas-border bg-canvas-bg/60 p-2">
          {(library ?? []).map((source) => (
            <div key={source.id} className="rounded border border-canvas-border px-2 py-1.5">
              <div className="flex items-center gap-1">
                <span className="min-w-0 flex-1 truncate text-canvas-text" title={source.location}>
                  {source.name}
                </span>
                <span className="text-[10px] text-canvas-muted">
                  {source.plugins.length} plugin{source.plugins.length === 1 ? '' : 's'}
                </span>
                {source.kind === 'git' && (
                  <button
                    type="button"
                    aria-label={`Update ${source.name}`}
                    title="Pull latest"
                    disabled={busy !== null}
                    onClick={() => act(`refresh:${source.id}`, () => refreshPluginSource(source.id), 'Could not update source')}
                    className="rounded p-0.5 text-canvas-muted hover:text-canvas-text disabled:opacity-50"
                  >
                    <RefreshCw size={11} className={busy === `refresh:${source.id}` ? 'animate-spin' : ''} />
                  </button>
                )}
                <button
                  type="button"
                  aria-label={`Remove ${source.name}`}
                  title="Remove source"
                  disabled={busy !== null}
                  onClick={() => {
                    if (!window.confirm(`Remove "${source.name}"? Sessions using its plugins will lose them on next launch.`)) return;
                    void act(`delete:${source.id}`, () => deletePluginSource(source.id), 'Could not remove source');
                  }}
                  className="rounded p-0.5 text-canvas-muted hover:text-red-300 disabled:opacity-50"
                >
                  <Trash2 size={11} />
                </button>
              </div>
              <p className="mt-0.5 truncate text-[10px] text-canvas-muted" title={source.location}>
                {source.location}{source.ref ? ` @ ${source.ref}` : ''}
              </p>
              {source.last_error && <p className="mt-0.5 text-[10px] text-red-300">{source.last_error}</p>}
            </div>
          ))}
          <form
            className="space-y-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              if (location.trim()) void addSource();
            }}
          >
            <input
              aria-label="Plugin folder or git URL"
              value={location}
              onChange={(event) => setLocation(event.target.value)}
              placeholder="Folder path or git URL"
              className="w-full rounded-md border border-canvas-border bg-canvas-bg px-2 py-1 text-canvas-text focus:border-canvas-accent focus:outline-none"
            />
            <div className="flex gap-1.5">
              <input
                aria-label="Branch (optional)"
                value={ref}
                onChange={(event) => setRef(event.target.value)}
                placeholder="Branch (optional)"
                className="min-w-0 flex-1 rounded-md border border-canvas-border bg-canvas-bg px-2 py-1 text-canvas-text focus:border-canvas-accent focus:outline-none"
              />
              <button
                type="submit"
                disabled={busy !== null || !location.trim()}
                className="inline-flex items-center gap-1 rounded-md bg-canvas-accent px-2 py-1 text-white disabled:opacity-50"
              >
                {busy === 'add-source' ? <Loader2 size={11} className="animate-spin" /> : <Plus size={11} />} Add
              </button>
            </div>
            <p className="text-[10px] text-canvas-muted">
              A plugin folder, or a marketplace repo (a repo with .github/plugin/marketplace.json) to list all its plugins.
            </p>
          </form>
        </div>
      )}

      {busy && busy !== 'add-source' && (
        <p className="flex items-center gap-1.5 text-[10px] text-canvas-muted">
          <Loader2 size={10} className="animate-spin" /> Working…
        </p>
      )}
      {error && <p className="text-[10px] text-red-400" role="alert">{error}</p>}
    </div>
  );
}
