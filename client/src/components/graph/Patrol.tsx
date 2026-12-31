import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PREFS_CHANGED_EVENT } from '../../lib/state/settings';
import { ChevronDown, ChevronRight, Pause, Play, Rocket, Settings2 } from 'lucide-react';
import { fetchPatrolReport, fetchPatrolSettings, savePatrolSettings } from '../../lib/api/api';
import type { MapNode3D, Point3D } from '../../lib/graph/map3d';
import {
  DEFAULT_PATROL_SETTINGS, PATROL_CHECKS, PATROL_LIMIT_FIELDS, PATROL_PREF_KEY, PATROL_SILENT_PREF_KEY, VERDICT_LOOK,
  flightMs, nextPatrolTarget, readPatrolPref, readPatrolSilentPref, tallyReports, type PatrolReport, type PatrolSettings, type PatrolStop,
} from '../../lib/graph/patrol';

export const SCAN_COLOR = '#67e8f9';
const SEVERITY = { problem: 0, attention: 1, healthy: 2 } as const;

export interface PatrolLeg { id: string; phase: 'flying' | 'scanning' }
export interface PatrolResult { id: string; verdict: PatrolReport['verdict']; at: number }

export interface Patrol {
  enabled: boolean;
  setEnabled: (on: boolean) => void;
  /** Silent: nodes are still checked, but no ship, badges or counts show on the map. */
  silent: boolean;
  setSilent: (on: boolean) => void;
  /** True when the map may show the ship and its findings. */
  visible: boolean;
  leg: PatrolLeg | null;
  reports: ReadonlyMap<string, PatrolReport>;
  lastResult: PatrolResult | null;
  error: string | null;
  shipAt: React.MutableRefObject<Point3D | null>;
  arrive: (id: string) => void;
  /** This project's patrol settings (defaults until loaded). */
  settings: PatrolSettings;
  /** False when there is no project tab to save settings to. */
  canSaveSettings: boolean;
  saveSettings: (next: PatrolSettings) => Promise<void>;
}

/** Where the ship hovers to scan a node: just above its card, so the HTML card does not hide it. */
export function hoverPoint(node: MapNode3D): Point3D {
  return { x: node.card.x + 0.6, y: node.card.y + 3.4, z: node.card.z + 0.4 };
}

/**
 * The patrol loop: pick the next node, fly there, scan it (ask the server for
 * a quality check), keep the report, pick the next one. Never-checked nodes go
 * first, then the one checked longest ago.
 */
export function usePatrol(nodes: MapNode3D[], viewKey: string): Patrol {
  const [enabled, setEnabledState] = useState(() => readPatrolPref());
  const [silent, setSilentState] = useState(() => readPatrolSilentPref());
  const [leg, setLeg] = useState<PatrolLeg | null>(null);
  const [reports, setReports] = useState<Map<string, PatrolReport>>(() => new Map());
  const [lastResult, setLastResult] = useState<PatrolResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastChecked = useRef(new Map<string, number>());
  const shipAt = useRef<Point3D | null>(null);
  const generation = useRef(0);
  const [settings, setSettings] = useState<PatrolSettings>(DEFAULT_PATROL_SETTINGS);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const stops = useMemo<PatrolStop[]>(() => {
    const skip = new Set(settings.skip);
    return nodes.filter((node) => (node.kind === 'session' || node.kind === 'document') && !skip.has(node.id)).map((node) => ({ id: node.id, at: hoverPoint(node) }));
  }, [nodes, settings.skip]);
  const stopsRef = useRef(stops);
  stopsRef.current = stops;

  const pickNext = useCallback((currentId: string | null) => {
    const id = nextPatrolTarget(stopsRef.current, shipAt.current, lastChecked.current, currentId);
    setLeg(id ? { id, phase: 'flying' } : null);
  }, []);

  // A new project tab starts a fresh patrol.
  useEffect(() => {
    generation.current++;
    lastChecked.current = new Map();
    setReports(new Map());
    setLastResult(null);
    setLeg(null);
    setSettings(DEFAULT_PATROL_SETTINGS);
    if (!viewKey) return;
    const controller = new AbortController();
    fetchPatrolSettings(viewKey, controller.signal).then(setSettings).catch(() => { /* keep the defaults */ });
    return () => controller.abort();
  }, [viewKey]);

  useEffect(() => {
    if (!enabled) { generation.current++; setLeg(null); return; }
    if (!leg || !stops.some((stop) => stop.id === leg.id)) {
      // The node it was heading to is gone or now skipped: drop that scan.
      generation.current++;
      pickNext(null);
    }
  }, [enabled, leg, stops, pickNext]);

  const setEnabled = useCallback((on: boolean) => {
    setEnabledState(on);
    try { localStorage.setItem(PATROL_PREF_KEY, on ? 'on' : 'off'); } catch { /* private mode */ }
  }, []);
  const setSilent = useCallback((on: boolean) => {
    setSilentState(on);
    try { localStorage.setItem(PATROL_SILENT_PREF_KEY, on ? 'on' : 'off'); } catch { /* private mode */ }
  }, []);
  useEffect(() => {
    const onPrefs = (event: Event) => {
      const key = (event as CustomEvent<{ key: string }>).detail?.key;
      if (key === PATROL_PREF_KEY) setEnabledState(readPatrolPref());
      if (key === PATROL_SILENT_PREF_KEY) setSilentState(readPatrolSilentPref());
    };
    window.addEventListener(PREFS_CHANGED_EVENT, onPrefs);
    return () => window.removeEventListener(PREFS_CHANGED_EVENT, onPrefs);
  }, []);

  const arrive = useCallback((id: string) => {
    const run = generation.current;
    setLeg({ id, phase: 'scanning' });
    const started = Date.now();
    const controller = new AbortController();
    void fetchPatrolReport(id, controller.signal)
      .then((report) => ({ report, failure: null as string | null }))
      .catch((failure: unknown) => ({ report: null, failure: failure instanceof Error ? failure.message : 'Check failed' }))
      .then(async ({ report, failure }) => {
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, settingsRef.current.stopSeconds * 1000 - (Date.now() - started))));
        if (run !== generation.current) return;
        lastChecked.current.set(id, Date.now());
        setError(failure);
        if (report) {
          setReports((current) => new Map(current).set(id, report));
          setLastResult({ id, verdict: report.verdict, at: Date.now() });
        }
        pickNext(id);
      });
  }, [pickNext]);

  // The ship reports its own arrival. In silent mode no ship is drawn, so a timer does it.
  useEffect(() => {
    if (!enabled || !silent || leg?.phase !== 'flying') return;
    const timer = window.setTimeout(() => arrive(leg.id), flightMs(0, settings.speed));
    return () => window.clearTimeout(timer);
  }, [enabled, silent, leg, arrive, settings.speed]);

  const saveSettings = useCallback(async (next: PatrolSettings) => {
    if (!viewKey) throw new Error('Open a project first.');
    const saved = await savePatrolSettings(viewKey, next);
    const before = settingsRef.current;
    setSettings(saved);
    // New rules: check every node again soon. Skipped nodes lose their badge.
    if (JSON.stringify(before.checks) !== JSON.stringify(saved.checks) || JSON.stringify(before.limits) !== JSON.stringify(saved.limits)) {
      lastChecked.current = new Map();
    }
    const skip = new Set(saved.skip);
    setReports((current) => (saved.skip.some((id) => current.has(id))
      ? new Map([...current].filter(([id]) => !skip.has(id)))
      : current));
  }, [viewKey]);

  return { enabled, setEnabled, silent, setSilent, visible: enabled && !silent, leg, reports, lastResult, error, shipAt, arrive, settings, canSaveSettings: !!viewKey, saveSettings };
}

/** Names of the nodes the ship can visit, and how many need a look or have a problem. */
export function usePatrolSummary(patrol: Patrol, nodes: MapNode3D[]) {
  const names = useMemo(
    () => new Map(nodes.filter((node) => node.kind === 'session' || node.kind === 'document').map((node) => [node.id, node.name])),
    [nodes],
  );
  const tally = useMemo(() => {
    let attention = 0;
    let problem = 0;
    for (const report of patrol.reports.values()) {
      if (!names.has(report.session_id)) continue;
      if (report.verdict === 'problem') problem++;
      else if (report.verdict === 'attention') attention++;
    }
    return { attention, problem };
  }, [patrol.reports, names]);
  return { names, tally };
}

/** The round button beside the captain that opens the Patrol panel, with a count of what the ship found. */
export function PatrolButton({ patrol, tally, open, onClick }: {
  patrol: Patrol;
  tally: { attention: number; problem: number };
  open: boolean;
  onClick: () => void;
}) {
  const count = patrol.visible ? tally.problem || tally.attention : 0;
  return (
    <button
      type="button"
      data-patrol-open=""
      aria-label="Patrol"
      aria-expanded={open}
      onClick={onClick}
      className={`pointer-events-auto relative flex h-10 w-10 items-center justify-center rounded-full border bg-canvas-surface/95 shadow-lg backdrop-blur-sm transition ${patrol.visible
        ? 'border-cyan-300/50 text-cyan-300 hover:border-cyan-300'
        : 'border-canvas-border text-canvas-muted hover:border-cyan-300/60 hover:text-canvas-text'}`}
      title="Patrol: checks that each session works well. Off until you start it."
    >
      <Rocket size={18} />
      {count > 0 && (
        <span
          data-patrol-count={tally.problem ? 'problem' : 'attention'}
          title={`${tally.problem} with a problem, ${tally.attention} to look at`}
          className={`absolute -right-1 -top-1 min-w-4 rounded-full px-1 text-center text-[9px] font-bold leading-4 text-slate-950 ${tally.problem ? 'bg-rose-400' : 'bg-amber-300'}`}
        >
          {count}
        </span>
      )}
    </button>
  );
}

/** The check result in the corner of a map card. */
export function PatrolBadge({ report, scanning }: { report?: PatrolReport; scanning: boolean }) {
  if (scanning) {
    return (
      <span data-patrol-badge="scanning" title="The patrol ship is checking this node" className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full border border-cyan-200/70 bg-cyan-400/30 text-[8px] text-cyan-100 shadow-[0_0_8px_#67e8f9]">
        <span className="h-1.5 w-1.5 animate-ping rounded-full bg-cyan-200" />
      </span>
    );
  }
  if (!report) return null;
  const look = VERDICT_LOOK[report.verdict];
  return (
    <span
      data-patrol-badge={report.verdict}
      title={`${look.label}: ${report.summary}`}
      className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full text-[9px] font-bold leading-none text-slate-950"
      style={{ background: look.color, boxShadow: `0 0 8px ${look.color}` }}
    >
      {look.mark}
    </span>
  );
}

function ago(iso: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  return `${Math.round(seconds / 60)} min ago`;
}

/** The patrol log: what the ship found, worst first. */
export function PatrolPanel({ patrol, names, onOpen, onClose }: {
  patrol: Patrol;
  names: ReadonlyMap<string, string>;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const list = [...patrol.reports.values()]
    .filter((report) => names.has(report.session_id))
    .sort((a, b) => SEVERITY[a.verdict] - SEVERITY[b.verdict] || Date.parse(b.checked_at) - Date.parse(a.checked_at));
  const tally = tallyReports(list);
  const target = patrol.leg ? names.get(patrol.leg.id) : null;
  return (
    <div data-patrol-panel="" className="pointer-events-auto flex max-h-[min(60vh,460px)] w-72 flex-col rounded-xl border border-canvas-border bg-canvas-surface/95 text-[10px] text-canvas-muted shadow-lg backdrop-blur">
      <div className="flex items-center gap-2 border-b border-canvas-border px-3 py-2">
        <Rocket size={13} className="text-cyan-300" />
        <span className="text-[11px] font-semibold text-canvas-text">Patrol ship</span>
        <button
          type="button"
          data-patrol-toggle=""
          aria-pressed={patrol.enabled}
          onClick={() => patrol.setEnabled(!patrol.enabled)}
          className="ml-auto flex items-center gap-1 rounded-md border border-canvas-border px-1.5 py-0.5 text-[10px] hover:text-canvas-text"
          title={patrol.enabled ? 'Park the ship' : 'Send the ship out again'}
        >
          {patrol.enabled ? <><Pause size={10} />Pause</> : <><Play size={10} />Start</>}
        </button>
        <button
          type="button"
          data-patrol-settings-toggle=""
          aria-pressed={showSettings}
          onClick={() => setShowSettings((on) => !on)}
          className={`rounded-md border border-canvas-border p-1 hover:text-canvas-text ${showSettings ? 'text-cyan-300' : ''}`}
          title="Patrol settings for this project"
          aria-label="Patrol settings"
        >
          <Settings2 size={11} />
        </button>
        <button type="button" onClick={onClose} aria-label="Close patrol panel" className="rounded px-1 text-canvas-muted hover:text-canvas-text">×</button>
      </div>
      {showSettings ? <PatrolSettingsForm patrol={patrol} names={names} onDone={() => setShowSettings(false)} /> : <>
      <div className="space-y-1 border-b border-canvas-border px-3 py-2">
        <div data-patrol-status="" className="text-canvas-text">
          {!patrol.enabled ? 'Parked. Press Start to check your sessions.'
            : !target ? 'Nothing to check on this map.'
              : patrol.silent ? 'Checking quietly. Nothing shows on the map.'
              : patrol.leg?.phase === 'scanning' ? <>Scanning <b>{target}</b>…</> : <>Flying to <b>{target}</b>…</>}
        </div>
        <div className="flex gap-3" data-patrol-tally="">
          {(['healthy', 'attention', 'problem'] as const).map((verdict) => (
            <span key={verdict} className="flex items-center gap-1" title={VERDICT_LOOK[verdict].label}>
              <span className="inline-block h-2 w-2 rounded-full" style={{ background: VERDICT_LOOK[verdict].color }} />
              {tally[verdict]} {VERDICT_LOOK[verdict].label.toLowerCase()}
            </span>
          ))}
        </div>
        <label className="flex items-center gap-1.5" title="Keep checking, but show no ship, badges or counts on the map">
          <input type="checkbox" data-patrol-silent="" checked={patrol.silent} onChange={(event) => patrol.setSilent(event.target.checked)} />
          <span><span className="text-canvas-text">Silent mode</span> · results show only here</span>
        </label>
        {patrol.error && <div role="alert" className="text-rose-300">Last check failed: {patrol.error}</div>}
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto p-1">
        {!list.length && <li className="px-2 py-2">No checks yet. The ship visits every session and document in turn.</li>}
        {list.map((report) => {
          const look = VERDICT_LOOK[report.verdict];
          const open = expanded === report.session_id;
          return (
            <li key={report.session_id} data-patrol-report={report.session_id} data-patrol-verdict={report.verdict} className="rounded-md hover:bg-canvas-border/40">
              <div className="flex items-start gap-1.5 px-2 py-1">
                <button type="button" aria-expanded={open} aria-label={open ? 'Hide checks' : 'Show checks'} onClick={() => setExpanded(open ? null : report.session_id)} className="mt-0.5 text-canvas-muted hover:text-canvas-text">
                  {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                </button>
                <span className="mt-[3px] inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: look.color }} />
                <button type="button" onClick={() => onOpen(report.session_id)} className="min-w-0 flex-1 text-left" title="Open this node">
                  <span className="flex items-baseline gap-1">
                    <span className="truncate font-semibold text-canvas-text">{names.get(report.session_id) ?? report.name}</span>
                    <span className="ml-auto shrink-0 text-[9px]">{ago(report.checked_at, now)}</span>
                  </span>
                  <span className="line-clamp-2 block">{report.summary}</span>
                </button>
              </div>
              {open && (
                <ul className="mb-1 ml-8 mr-2 space-y-0.5 border-l border-canvas-border pl-2">
                  {report.checks.map((check) => (
                    <li key={check.id} data-patrol-check={check.id} className="flex gap-1">
                      <span style={{ color: check.state === 'pass' ? VERDICT_LOOK.healthy.color : check.state === 'warn' ? VERDICT_LOOK.attention.color : VERDICT_LOOK.problem.color }}>
                        {check.state === 'pass' ? '✓' : check.state === 'warn' ? '!' : '✕'}
                      </span>
                      <span><b className="text-canvas-text">{check.label}:</b> {check.detail}</span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      </>}
    </div>
  );
}

type LimitDraft = Record<keyof PatrolSettings['limits'], string>;
const toDraft = (limits: PatrolSettings['limits']): LimitDraft =>
  Object.fromEntries(Object.entries(limits).map(([key, value]) => [key, String(value)])) as LimitDraft;

const fieldClass = 'w-16 rounded border border-canvas-border bg-canvas-bg px-1 py-0.5 text-right text-[10px] text-canvas-text';

/** Patrol settings for the current project: which checks run, their limits, the ship, and nodes to skip. */
function PatrolSettingsForm({ patrol, names, onDone }: {
  patrol: Patrol;
  names: ReadonlyMap<string, string>;
  onDone: () => void;
}) {
  const [checks, setChecks] = useState(patrol.settings.checks);
  const [limits, setLimits] = useState<LimitDraft>(() => toDraft(patrol.settings.limits));
  const [speed, setSpeed] = useState(patrol.settings.speed);
  const [stopSeconds, setStopSeconds] = useState(String(patrol.settings.stopSeconds));
  const [skip, setSkip] = useState(() => new Set(patrol.settings.skip));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = (settings: PatrolSettings) => {
    setChecks(settings.checks);
    setLimits(toDraft(settings.limits));
    setSpeed(settings.speed);
    setStopSeconds(String(settings.stopSeconds));
    setSkip(new Set(settings.skip));
  };

  const save = async () => {
    const number = (text: string, fallback: number) => (text.trim() && Number.isFinite(Number(text)) ? Number(text) : fallback);
    const next: PatrolSettings = {
      checks,
      limits: Object.fromEntries(PATROL_LIMIT_FIELDS.map((field) => [field.key, number(limits[field.key], patrol.settings.limits[field.key])])) as unknown as PatrolSettings['limits'],
      speed,
      stopSeconds: number(stopSeconds, patrol.settings.stopSeconds),
      // Keep skipped nodes that are not on this map right now.
      skip: [...skip],
    };
    setSaving(true);
    setError(null);
    try {
      await patrol.saveSettings(next);
      onDone();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save the settings.');
    } finally {
      setSaving(false);
    }
  };

  const nodes = [...names].sort((a, b) => a[1].localeCompare(b[1]));
  const visiting = nodes.filter(([id]) => !skip.has(id)).length;
  return (
    <div data-patrol-settings="" className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-2">
        {!patrol.canSaveSettings && <div className="text-amber-300">Open a project tab to save patrol settings.</div>}
        <section>
          <div className="mb-1 font-semibold uppercase tracking-wide text-canvas-text">Checks</div>
          {PATROL_CHECKS.map((check) => (
            <label key={check.id} className="flex items-start gap-1.5 py-0.5" title={check.hint}>
              <input
                type="checkbox"
                data-patrol-setting-check={check.id}
                checked={checks[check.id]}
                onChange={(event) => setChecks({ ...checks, [check.id]: event.target.checked })}
                className="mt-0.5"
              />
              <span><span className="text-canvas-text">{check.label}</span> · {check.hint}</span>
            </label>
          ))}
        </section>
        <section>
          <div className="mb-1 font-semibold uppercase tracking-wide text-canvas-text">Limits</div>
          {PATROL_LIMIT_FIELDS.map((field) => (
            <label key={field.key} className="flex items-center gap-1.5 py-0.5">
              <span className="flex-1">{field.label}</span>
              <input
                type="number"
                data-patrol-setting-limit={field.key}
                min={field.min}
                max={field.max}
                value={limits[field.key]}
                onChange={(event) => setLimits({ ...limits, [field.key]: event.target.value })}
                className={fieldClass}
              />
              <span className="w-8">{field.unit}</span>
            </label>
          ))}
        </section>
        <section>
          <div className="mb-1 font-semibold uppercase tracking-wide text-canvas-text">Ship</div>
          <label className="flex items-center gap-1.5 py-0.5">
            <span className="flex-1">Speed</span>
            <select data-patrol-setting-speed="" value={speed} onChange={(event) => setSpeed(event.target.value as PatrolSettings['speed'])} className={`${fieldClass} w-[5.5rem] text-left`}>
              <option value="slow">Slow</option>
              <option value="normal">Normal</option>
              <option value="fast">Fast</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5 py-0.5">
            <span className="flex-1">Time at each node</span>
            <input type="number" data-patrol-setting-stop="" min={1} max={60} value={stopSeconds} onChange={(event) => setStopSeconds(event.target.value)} className={fieldClass} />
            <span className="w-8">sec</span>
          </label>
        </section>
        <section>
          <div className="mb-1 flex items-baseline font-semibold uppercase tracking-wide text-canvas-text">
            Visit
            <span className="ml-1 font-normal normal-case tracking-normal text-canvas-muted">({visiting} of {nodes.length})</span>
            <button type="button" onClick={() => setSkip((current) => new Set([...current].filter((id) => !names.has(id))))} className="ml-auto font-normal normal-case tracking-normal text-cyan-300 hover:underline">All</button>
          </div>
          {!nodes.length && <div>No sessions or documents on this map.</div>}
          {nodes.map(([id, name]) => (
            <label key={id} className="flex items-center gap-1.5 py-0.5">
              <input
                type="checkbox"
                data-patrol-setting-visit={id}
                checked={!skip.has(id)}
                onChange={(event) => setSkip((current) => {
                  const next = new Set(current);
                  if (event.target.checked) next.delete(id); else next.add(id);
                  return next;
                })}
              />
              <span className="truncate text-canvas-text">{name}</span>
            </label>
          ))}
        </section>
      </div>
      <div className="flex items-center gap-2 border-t border-canvas-border px-3 py-2">
        {error && <span role="alert" className="min-w-0 flex-1 truncate text-rose-300" title={error}>{error}</span>}
        <button type="button" data-patrol-settings-reset="" onClick={() => load(DEFAULT_PATROL_SETTINGS)} className="mr-auto text-canvas-muted hover:text-canvas-text" title="Fill the form with the default settings">
          Defaults
        </button>
        <button type="button" onClick={onDone} className="rounded-md border border-canvas-border px-2 py-0.5 hover:text-canvas-text">Cancel</button>
        <button
          type="button"
          data-patrol-settings-save=""
          disabled={saving || !patrol.canSaveSettings}
          onClick={() => void save()}
          className="rounded-md bg-cyan-500/80 px-2 py-0.5 font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}
