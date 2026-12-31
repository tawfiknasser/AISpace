import type { Point3D } from './map3d';

export type PatrolState = 'pass' | 'warn' | 'fail';
export type PatrolVerdict = 'healthy' | 'attention' | 'problem';

export interface PatrolCheck {
  id: string;
  label: string;
  state: PatrolState;
  detail: string;
}

export interface PatrolReport {
  session_id: string;
  name: string;
  kind: 'session' | 'document';
  verdict: PatrolVerdict;
  summary: string;
  checks: PatrolCheck[];
  checked_at: string;
}

export const VERDICT_LOOK: Record<PatrolVerdict, { color: string; label: string; mark: string }> = {
  healthy: { color: '#34d399', label: 'Working well', mark: '✓' },
  attention: { color: '#fbbf24', label: 'Needs a look', mark: '!' },
  problem: { color: '#f87171', label: 'Problem', mark: '✕' },
};

export const PATROL_PREF_KEY = 'ai-space.patrol';
export const PATROL_SILENT_PREF_KEY = 'ai-space.patrolSilent';

export type PatrolCheckId = 'terminal' | 'waiting' | 'progress' | 'tools' | 'errors' | 'messages' | 'settings' | 'source';
export type PatrolSpeed = 'slow' | 'normal' | 'fast';

export interface PatrolLimits {
  launchStuckMin: number;
  waitingLongMin: number;
  silentRunningMin: number;
  queuedLongMin: number;
  errorWindowHours: number;
  recentTools: number;
}

/** Saved per project tab on the server (GET/PUT /api/tabs/:id/patrol-settings). */
export interface PatrolSettings {
  checks: Record<PatrolCheckId, boolean>;
  limits: PatrolLimits;
  speed: PatrolSpeed;
  stopSeconds: number;
  skip: string[];
}

export const DEFAULT_PATROL_SETTINGS: PatrolSettings = {
  checks: { terminal: true, waiting: true, progress: true, tools: true, errors: true, messages: true, settings: true, source: true },
  limits: { launchStuckMin: 3, waitingLongMin: 15, silentRunningMin: 20, queuedLongMin: 15, errorWindowHours: 2, recentTools: 30 },
  speed: 'normal',
  stopSeconds: 2,
  skip: [],
};

export const PATROL_CHECKS: { id: PatrolCheckId; label: string; hint: string }[] = [
  { id: 'terminal', label: 'Terminal', hint: 'Terminal process ended, or stuck while starting' },
  { id: 'waiting', label: 'Waiting for you', hint: 'Waits too long for your answer' },
  { id: 'progress', label: 'Progress', hint: 'Running, but nothing new for a long time' },
  { id: 'tools', label: 'Tool calls', hint: 'Many recent tool calls failed' },
  { id: 'errors', label: 'Errors', hint: 'Recent Copilot errors' },
  { id: 'messages', label: 'Messages', hint: 'Messages failed or stuck in the queue' },
  { id: 'settings', label: 'Settings', hint: 'Terminal needs a restart to use new settings' },
  { id: 'source', label: 'Document file sync', hint: 'A document cannot follow its file' },
];

export const PATROL_LIMIT_FIELDS: { key: keyof PatrolLimits; label: string; unit: string; min: number; max: number }[] = [
  { key: 'launchStuckMin', label: 'Stuck starting after', unit: 'min', min: 1, max: 120 },
  { key: 'waitingLongMin', label: 'Waiting too long after', unit: 'min', min: 1, max: 1440 },
  { key: 'silentRunningMin', label: 'No progress after', unit: 'min', min: 1, max: 1440 },
  { key: 'queuedLongMin', label: 'Message stuck after', unit: 'min', min: 1, max: 1440 },
  { key: 'errorWindowHours', label: 'Count errors from the last', unit: 'hours', min: 1, max: 72 },
  { key: 'recentTools', label: 'Tool calls to look at', unit: 'calls', min: 5, max: 200 },
];

type PrefStorage = Pick<Storage, 'getItem'> | null;
const browserStorage = (): PrefStorage => (typeof localStorage === 'undefined' ? null : localStorage);

function readOnPref(key: string, storage?: PrefStorage): boolean {
  try {
    return (storage === undefined ? browserStorage() : storage)?.getItem(key) === 'on';
  } catch {
    return false;
  }
}

/** Off until the user turns the patrol on. */
export const readPatrolPref = (storage?: PrefStorage): boolean => readOnPref(PATROL_PREF_KEY, storage);
export const readPatrolSilentPref = (storage?: PrefStorage): boolean => readOnPref(PATROL_SILENT_PREF_KEY, storage);

export interface PatrolStop {
  id: string;
  at: Point3D;
}

const distance = (a: Point3D, b: Point3D) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * The next node the ship visits: never-checked nodes first, then the one
 * checked longest ago; the nearest one wins a tie so the route stays short.
 */
export function nextPatrolTarget(
  stops: PatrolStop[],
  from: Point3D | null,
  lastChecked: ReadonlyMap<string, number>,
  currentId: string | null = null,
): string | null {
  const options = stops.length > 1 ? stops.filter((stop) => stop.id !== currentId) : stops;
  let best: PatrolStop | null = null;
  let bestKey: [number, number] = [Infinity, Infinity];
  for (const stop of options) {
    const key: [number, number] = [lastChecked.get(stop.id) ?? -1, from ? distance(from, stop.at) : 0];
    if (key[0] < bestKey[0] || (key[0] === bestKey[0] && key[1] < bestKey[1])) {
      best = stop;
      bestKey = key;
    }
  }
  return best?.id ?? null;
}

const SPEED_FACTOR: Record<PatrolSpeed, number> = { slow: 1.7, normal: 1, fast: 0.55 };

/** How long the ship takes to cross a distance (map units): quick hops, long trips capped. */
export function flightMs(length: number, speed: PatrolSpeed = 'normal'): number {
  return Math.round(Math.min(6000, Math.max(1400, 900 + length * 160)) * SPEED_FACTOR[speed]);
}

export interface PatrolTally { healthy: number; attention: number; problem: number }

export function tallyReports(reports: Iterable<PatrolReport>): PatrolTally {
  const tally: PatrolTally = { healthy: 0, attention: 0, problem: 0 };
  for (const report of reports) tally[report.verdict]++;
  return tally;
}
