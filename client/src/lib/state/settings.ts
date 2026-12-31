/**
 * Look-and-feel preferences from the Settings page. They live in localStorage
 * and are applied to <html> (data-theme, font size, reduce-motion class).
 * index.html applies the same keys before the first paint so there is no flash.
 */

export type ThemeId = 'space' | 'deep' | 'nebula' | 'aurora' | 'solar' | 'graphite';
export type UiScale = 'small' | 'default' | 'large' | 'larger';

export interface ThemeInfo {
  id: ThemeId;
  label: string;
  description: string;
  /** bg, surface, border, accent as hex, for the preview swatches. */
  swatch: [string, string, string, string];
}

export const THEMES: readonly ThemeInfo[] = [
  { id: 'space', label: 'Space', description: 'The classic dark look', swatch: ['#0d1117', '#161b22', '#30363d', '#6366f1'] },
  { id: 'deep', label: 'Deep space', description: 'Dark navy with a blue glow', swatch: ['#080e1e', '#0e172c', '#243454', '#3b82f6'] },
  { id: 'nebula', label: 'Nebula', description: 'Deep purple', swatch: ['#110b1c', '#1b132a', '#3a2c52', '#a855f7'] },
  { id: 'aurora', label: 'Aurora', description: 'Dark teal and green', swatch: ['#071416', '#0d1f22', '#214042', '#0d9488'] },
  { id: 'solar', label: 'Solar', description: 'Warm brown with an orange glow', swatch: ['#140e0a', '#201710', '#443224', '#ea580c'] },
  { id: 'graphite', label: 'Graphite', description: 'Neutral grey', swatch: ['#121212', '#1c1c1c', '#3a3a3a', '#6366f1'] },
];

export const UI_SCALES: readonly { id: UiScale; label: string; percent: number }[] = [
  { id: 'small', label: 'Small', percent: 90 },
  { id: 'default', label: 'Normal', percent: 100 },
  { id: 'large', label: 'Large', percent: 110 },
  { id: 'larger', label: 'Larger', percent: 125 },
];

export const PREF_KEYS = {
  theme: 'ai-space.theme',
  scale: 'ai-space.uiScale',
  reduceMotion: 'ai-space.reduceMotion',
  mapMode: 'ai-space.mapMode',
  patrol: 'ai-space.patrol',
  patrolSilent: 'ai-space.patrolSilent',
} as const;

/** Fired on window when a setting changes, so open views can pick it up without a reload. */
export const PREFS_CHANGED_EVENT = 'ai-space-prefs-changed';

/** View layout choices that "Reset view layout" clears. Data and look settings stay. */
const LAYOUT_PREFIXES = [
  'ai-space.panel-width.', 'ai-space.review-dialog.size', 'ai-space.review-dialog.aside', 'ai-space.review-dialog.view',
  'aiSpace.scheduledAgents.view',
];

export interface LookPrefs { theme: ThemeId; scale: UiScale; reduceMotion: boolean }

type ReadStorage = Pick<Storage, 'getItem'> | null;
type WriteStorage = Pick<Storage, 'setItem' | 'removeItem'> | null;

function browserStorage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

function get(storage: ReadStorage, key: string): string | null {
  try { return storage?.getItem(key) ?? null; } catch { return null; }
}

export function isThemeId(value: unknown): value is ThemeId {
  return THEMES.some((theme) => theme.id === value);
}

export function readLookPrefs(storage: ReadStorage = browserStorage()): LookPrefs {
  const theme = get(storage, PREF_KEYS.theme);
  const scale = get(storage, PREF_KEYS.scale);
  return {
    theme: isThemeId(theme) ? theme : 'space',
    scale: UI_SCALES.some((option) => option.id === scale) ? scale as UiScale : 'default',
    reduceMotion: get(storage, PREF_KEYS.reduceMotion) === 'on',
  };
}

export function applyLookPrefs(prefs: LookPrefs, root: HTMLElement | null = typeof document === 'undefined' ? null : document.documentElement): void {
  if (!root) return;
  if (prefs.theme === 'space') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', prefs.theme);
  const percent = UI_SCALES.find((option) => option.id === prefs.scale)?.percent ?? 100;
  root.style.fontSize = percent === 100 ? '' : `${percent}%`;
  root.classList.toggle('reduce-motion', prefs.reduceMotion);
}

export function writePref(key: string, value: string | null, storage: WriteStorage = browserStorage()): void {
  try {
    if (value === null) storage?.removeItem(key);
    else storage?.setItem(key, value);
  } catch { /* storage unavailable; the choice lasts until reload */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(PREFS_CHANGED_EVENT, { detail: { key } }));
}

export function saveLookPrefs(prefs: LookPrefs, storage: WriteStorage = browserStorage()): void {
  writePref(PREF_KEYS.theme, prefs.theme === 'space' ? null : prefs.theme, storage);
  writePref(PREF_KEYS.scale, prefs.scale === 'default' ? null : prefs.scale, storage);
  writePref(PREF_KEYS.reduceMotion, prefs.reduceMotion ? 'on' : null, storage);
  applyLookPrefs(prefs);
}

/** Keys that "Reset view layout" removes: panel widths, dialog sizes, list filters. */
export function layoutKeys(storage: Pick<Storage, 'length' | 'key'> | null = browserStorage()): string[] {
  if (!storage) return [];
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key && LAYOUT_PREFIXES.some((prefix) => key.startsWith(prefix))) keys.push(key);
  }
  return keys;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

export function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}
