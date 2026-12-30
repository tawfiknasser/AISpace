import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, Orbit, Save, Sparkles, Tag, X } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import { fetchPluginLibrary } from '../../lib/api/api';
import { PERMISSION_OPTIONS } from '../../lib/sessions/sessionPermissions';
import { sessionCliName } from '../../lib/sessions/sessionCli';
import { useCliModels, useDefaultCli } from '../../hooks/useCli';
import type { PluginSource } from '../../types';
import {
  AGENT_TEMPLATES, ALL_DAYS, CHANNEL_OPTIONS, DAY_NAMES, MAX_TAGS, MAX_TAG_LENGTH, NOTIFY_OPTIONS, UNATTENDED_PERMISSIONS, WORK_DAYS,
  applyTemplate, normalizeTags, scheduleLabel, type DeliverySettingsView, type ScheduleKind, type ScheduledAgentDraft,
} from '../../lib/projects/scheduledAgents';
import { AvatarPicker } from '../common/AgentAvatar';
import { PromptTemplatesButton } from './PromptTemplates';

const inputClass =
  'w-full rounded-md border border-canvas-border bg-canvas-bg px-2.5 py-1.5 text-sm text-canvas-text placeholder:text-canvas-muted/60 focus:border-canvas-accent focus:outline-none';
const labelClass = 'mb-1 block text-[11px] font-semibold uppercase tracking-wide text-canvas-muted';

const KINDS: { value: ScheduleKind; label: string }[] = [
  { value: 'interval', label: 'Every few hours' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'manual', label: 'Manual only' },
];

type IntervalUnit = 'minutes' | 'hours' | 'days';
const UNIT_MINUTES: Record<IntervalUnit, number> = { minutes: 1, hours: 60, days: 1440 };

function splitInterval(minutes: number | null): { amount: number; unit: IntervalUnit } {
  const value = minutes ?? 180;
  if (value % 1440 === 0) return { amount: value / 1440, unit: 'days' };
  if (value % 60 === 0) return { amount: value / 60, unit: 'hours' };
  return { amount: value, unit: 'minutes' };
}

export function TagInput({ tags, knownTags, onChange }: {
  tags: string[]; knownTags: string[]; onChange: (tags: string[]) => void;
}) {
  const [text, setText] = useState('');
  const add = (raw: string) => {
    const parts = raw.split(',').map((part) => part.trim()).filter(Boolean);
    if (!parts.length) return;
    const existing = new Map(knownTags.map((tag) => [tag.toLowerCase(), tag]));
    onChange(normalizeTags([...tags, ...parts.map((part) => existing.get(part.toLowerCase()) ?? part)]));
    setText('');
  };
  const suggestions = knownTags.filter((tag) => !tags.some((t) => t.toLowerCase() === tag.toLowerCase()));
  const full = tags.length >= MAX_TAGS;
  return (
    <div>
      <div className="flex min-h-[34px] flex-wrap items-center gap-1 rounded-md border border-canvas-border bg-canvas-bg px-1.5 py-1 focus-within:border-canvas-accent">
        {tags.map((tag) => (
          <span key={tag} className="flex items-center gap-1 rounded-full bg-canvas-accent/20 py-0.5 pl-2 pr-1 text-xs text-canvas-text">
            <Tag size={10} className="text-canvas-accent" />{tag}
            <button type="button" aria-label={`Remove tag ${tag}`} onClick={() => onChange(tags.filter((t) => t !== tag))}
              className="rounded-full p-0.5 text-canvas-muted hover:bg-canvas-bg hover:text-canvas-text"><X size={10} /></button>
          </span>
        ))}
        <input
          aria-label="Add a tag"
          list="scheduled-agent-tags"
          className="min-w-[120px] flex-1 bg-transparent px-1 py-0.5 text-sm text-canvas-text placeholder:text-canvas-muted/60 focus:outline-none"
          value={text}
          maxLength={MAX_TAG_LENGTH}
          disabled={full}
          placeholder={full ? `Up to ${MAX_TAGS} tags` : tags.length ? 'Add another…' : 'e.g. PRs, Release, Team'}
          onChange={(e) => {
            const value = e.target.value;
            if (value.includes(',')) add(value);
            else if (suggestions.some((tag) => tag === value)) add(value);
            else setText(value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); add(text); }
            else if (e.key === 'Backspace' && !text && tags.length) onChange(tags.slice(0, -1));
          }}
          onBlur={() => add(text)}
        />
        <datalist id="scheduled-agent-tags">
          {suggestions.map((tag) => <option key={tag} value={tag} />)}
        </datalist>
      </div>
      <span className="mt-1 block text-[11px] text-canvas-muted">Press Enter or comma to add. Tags let you filter and group agents.</span>
    </div>
  );
}

export default function ScheduledAgentEditor({
  initial, isNew, settings, saving, error, onSave, onCancel, onOpenSettings, avatarSeed = 'new', knownTags = [],
}: {
  initial: ScheduledAgentDraft;
  isNew: boolean;
  avatarSeed?: string;
  knownTags?: string[];
  settings: DeliverySettingsView | null;
  saving: boolean;
  error: string | null;
  onSave: (draft: ScheduledAgentDraft) => void;
  onCancel: () => void;
  onOpenSettings: () => void;
}) {
  const [draft, setDraft] = useState<ScheduledAgentDraft>(initial);
  const tabs = useStore((state) => state.tabs);
  // Every run starts the default CLI.
  const cli = useDefaultCli();
  const models = useCliModels(cli);
  const [library, setLibrary] = useState<PluginSource[]>([]);
  const interval = splitInterval(draft.schedule.intervalMinutes);

  useEffect(() => {
    const controller = new AbortController();
    void fetchPluginLibrary(controller.signal)
      .then((list) => { if (!controller.signal.aborted) setLibrary(Array.isArray(list) ? list : []); })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const plugins = useMemo(() => library.flatMap((source) => source.plugins), [library]);
  const update = (patch: Partial<ScheduledAgentDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const updateSchedule = (patch: Partial<ScheduledAgentDraft['schedule']>) =>
    setDraft((current) => ({ ...current, schedule: { ...current.schedule, ...patch } }));

  const setKind = (kind: ScheduleKind) => {
    if (kind === 'interval') updateSchedule({ kind, intervalMinutes: draft.schedule.intervalMinutes ?? 180 });
    else if (kind === 'weekly') updateSchedule({ kind, time: draft.schedule.time ?? '09:00', days: [draft.schedule.days.find((d) => d !== 0 && d !== 6) ?? 1] });
    else if (kind === 'daily') updateSchedule({ kind, time: draft.schedule.time ?? '09:00', days: draft.schedule.days.length > 1 ? draft.schedule.days : WORK_DAYS });
    else updateSchedule({ kind });
  };
  const toggleDay = (day: number) => {
    const days = draft.schedule.days.includes(day)
      ? draft.schedule.days.filter((d) => d !== day)
      : [...draft.schedule.days, day].sort();
    updateSchedule({ days });
  };
  const toggle = <T,>(list: T[], value: T): T[] => list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
  const channelReady = (channel: string) =>
    channel === 'desktop' ? settings?.desktopSupported !== false
      : channel === 'teams' ? !!settings?.teamsWebhook : !!settings?.emailWebhook;

  return (
    <form
      className="mx-auto max-w-3xl space-y-5 p-6"
      onSubmit={(event) => { event.preventDefault(); onSave({ ...draft, tags: normalizeTags(draft.tags) }); }}
      aria-label={isNew ? 'New scheduled agent' : `Edit ${initial.name}`}
    >
      <div className="flex items-center gap-2">
        <h2 className="text-lg font-semibold text-canvas-text">{isNew ? 'New scheduled agent' : `Edit ${initial.name}`}</h2>
      </div>

      {isNew && (
        <section aria-label="Templates">
          <span className={labelClass}>Start from a template</span>
          <div className="grid grid-cols-3 gap-2">
            {AGENT_TEMPLATES.map((template) => (
              <button
                key={template.id}
                type="button"
                onClick={() => setDraft((current) => ({ ...applyTemplate(template), tabId: current.tabId }))}
                className="rounded-lg border border-canvas-border bg-canvas-bg/60 p-3 text-left hover:border-canvas-accent"
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold text-canvas-text">
                  <Sparkles size={12} className="text-canvas-accent" /> {template.title}
                </div>
                <div className="mt-1 text-[11px] leading-snug text-canvas-muted">{template.summary}</div>
              </button>
            ))}
          </div>
        </section>
      )}

      <div className="flex items-start gap-3">
        <div className="pt-4">
          <AvatarPicker value={draft.avatar} seed={avatarSeed} name={draft.name} onChange={(avatar) => update({ avatar })} />
        </div>
      <div className="grid flex-1 grid-cols-2 gap-3">
        <label className="block">
          <span className={labelClass}>Name</span>
          <input className={inputClass} value={draft.name} maxLength={80} required
            onChange={(e) => update({ name: e.target.value })} placeholder="e.g. My stale PRs" />
        </label>
        <label className="block">
          <span className={labelClass}>Short description</span>
          <input className={inputClass} value={draft.description} maxLength={300}
            onChange={(e) => update({ description: e.target.value })} placeholder="What it watches for" />
        </label>
        <div className="col-span-2">
          <span className={labelClass}>Tags</span>
          <TagInput tags={draft.tags} knownTags={knownTags} onChange={(tags) => update({ tags })} />
        </div>
        <label className="col-span-2 block">
          <span className={labelClass}><Orbit size={11} className="mr-1 inline" />Space</span>
          <select aria-label="Space" className={inputClass} value={draft.tabId ?? ''}
            onChange={(e) => update({ tabId: e.target.value || null })}>
            <option value="">General (no space)</option>
            {tabs.map((tab) => <option key={tab.id} value={tab.id}>Space: {tab.name}</option>)}
          </select>
          <span className="mt-1 block text-[11px] text-canvas-muted">
            A space agent shows on that space's map, knows its sessions, and the space's Captain can see its reports.
          </span>
        </label>
      </div>
      </div>

      <label className="block">
        <span className={labelClass}>Instructions</span>
        <textarea
          className={`${inputClass} min-h-[220px] font-mono text-xs leading-5`}
          value={draft.instructions}
          required
          onChange={(e) => update({ instructions: e.target.value })}
          placeholder={'What should the agent check?\nWhat counts as "needs my attention"?\nWhat should the report contain?'}
        />
        <PromptTemplatesButton value={draft.instructions} onChange={(instructions) => update({ instructions })} className="mt-1" />
        <span className="mt-1 block text-[11px] text-canvas-muted">
          Markdown. The agent also gets its previous report, so it can tell you what changed.
        </span>
      </label>

      <section aria-label="Schedule" className="rounded-lg border border-canvas-border p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className={labelClass}>When it runs</span>
          <span className="text-xs text-canvas-accent">{scheduleLabel(draft.schedule)}</span>
        </div>
        <div role="radiogroup" aria-label="How often" className="mb-3 flex gap-1">
          {KINDS.map((kind) => (
            <button
              key={kind.value}
              type="button"
              role="radio"
              aria-checked={draft.schedule.kind === kind.value}
              onClick={() => setKind(kind.value)}
              className={`rounded-md border px-3 py-1.5 text-xs ${
                draft.schedule.kind === kind.value
                  ? 'border-canvas-accent bg-canvas-accent/20 text-canvas-text'
                  : 'border-canvas-border text-canvas-muted hover:text-canvas-text'
              }`}
            >{kind.label}</button>
          ))}
        </div>
        {draft.schedule.kind === 'interval' && (
          <div className="flex items-center gap-2 text-sm text-canvas-text">
            Every
            <input
              type="number" min={1} aria-label="Interval amount" className={`${inputClass} w-20`}
              value={interval.amount}
              onChange={(e) => updateSchedule({ intervalMinutes: Math.max(1, Number(e.target.value) || 1) * UNIT_MINUTES[interval.unit] })}
            />
            <select
              aria-label="Interval unit" className={`${inputClass} w-28`} value={interval.unit}
              onChange={(e) => updateSchedule({ intervalMinutes: interval.amount * UNIT_MINUTES[e.target.value as IntervalUnit] })}
            >
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
              <option value="days">days</option>
            </select>
            <span className="text-[11px] text-canvas-muted">(minimum 15 minutes)</span>
          </div>
        )}
        {(draft.schedule.kind === 'daily' || draft.schedule.kind === 'weekly') && (
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-sm text-canvas-text">
              {draft.schedule.kind === 'weekly' && (
                <>
                  On
                  <select aria-label="Day of week" className={`${inputClass} w-36`} value={draft.schedule.days[0] ?? 1}
                    onChange={(e) => updateSchedule({ days: [Number(e.target.value)] })}>
                    {DAY_NAMES.map((day, index) => <option key={day} value={index}>{day}</option>)}
                  </select>
                </>
              )}
              at
              <input type="time" aria-label="Time" className={`${inputClass} w-32`} value={draft.schedule.time ?? '09:00'}
                onChange={(e) => updateSchedule({ time: e.target.value })} />
              <span className="text-[11px] text-canvas-muted">this computer's time</span>
            </div>
            {draft.schedule.kind === 'daily' && (
              <div className="flex items-center gap-1" aria-label="Days">
                {DAY_NAMES.map((day, index) => (
                  <button key={day} type="button" aria-pressed={draft.schedule.days.includes(index)} title={day}
                    onClick={() => toggleDay(index)}
                    className={`h-7 w-9 rounded border text-[11px] ${draft.schedule.days.includes(index)
                      ? 'border-canvas-accent bg-canvas-accent/20 text-canvas-text' : 'border-canvas-border text-canvas-muted'}`}
                  >{day.slice(0, 2)}</button>
                ))}
                <button type="button" className="ml-2 text-[11px] text-canvas-accent hover:underline" onClick={() => updateSchedule({ days: ALL_DAYS })}>Every day</button>
                <button type="button" className="text-[11px] text-canvas-accent hover:underline" onClick={() => updateSchedule({ days: WORK_DAYS })}>Weekdays</button>
              </div>
            )}
          </div>
        )}
        {draft.schedule.kind === 'manual' && (
          <p className="text-xs text-canvas-muted">It runs only when you press Run now.</p>
        )}
        {draft.schedule.kind !== 'manual' && (
          <label className="mt-3 flex items-center gap-2 text-xs text-canvas-text">
            <input type="checkbox" checked={draft.enabled} onChange={(e) => update({ enabled: e.target.checked })} />
            Schedule is on (turn off to pause it)
          </label>
        )}
        {draft.schedule.kind !== 'manual' && (
          <label className="mt-2 flex items-start gap-2 text-xs text-canvas-text">
            <input type="checkbox" className="mt-0.5" checked={draft.dynamicSchedule}
              onChange={(e) => update({ dynamicSchedule: e.target.checked })} />
            <span>
              Let the agent pick when to run next
              <span className="block text-[11px] text-canvas-muted">
                After each run it can ask to come back sooner or later (15 minutes to 30 days). With nothing new, it keeps this schedule.
              </span>
            </span>
          </label>
        )}
      </section>

      <section aria-label="Notifications" className="rounded-lg border border-canvas-border p-3">
        <span className={labelClass}>Notify me</span>
        <div className="space-y-1.5">
          {NOTIFY_OPTIONS.map((option) => (
            <label key={option.value} className="flex items-start gap-2 text-sm text-canvas-text">
              <input type="radio" name="notify" className="mt-1" checked={draft.notifyMode === option.value}
                onChange={() => update({ notifyMode: option.value })} />
              <span>{option.label} <span className="text-[11px] text-canvas-muted">— {option.hint}</span></span>
            </label>
          ))}
        </div>
        <span className={`${labelClass} mt-3`}>Send it to</span>
        <div className="flex flex-wrap items-center gap-3 text-sm text-canvas-text">
          <label className="flex items-center gap-1.5 opacity-80"><input type="checkbox" checked disabled /> AI Space inbox</label>
          {CHANNEL_OPTIONS.map((channel) => (
            <label key={channel.value} className="flex items-center gap-1.5">
              <input type="checkbox" checked={draft.channels.includes(channel.value)}
                onChange={() => update({ channels: toggle(draft.channels, channel.value) })} />
              {channel.label}
              {draft.channels.includes(channel.value) && !channelReady(channel.value) && (
                <button type="button" onClick={onOpenSettings} className="text-[11px] text-amber-300 hover:underline">
                  (set up)
                </button>
              )}
            </label>
          ))}
        </div>
      </section>

      <details className="rounded-lg border border-canvas-border p-3">
        <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wide text-canvas-muted">
          Advanced: permissions, model, folder, plugins
        </summary>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <label className="block">
            <span className={labelClass}>Permissions</span>
            <select className={inputClass} value={draft.permissionMode}
              onChange={(e) => update({ permissionMode: e.target.value as ScheduledAgentDraft['permissionMode'] })}>
              {UNATTENDED_PERMISSIONS.map((mode) => {
                const option = PERMISSION_OPTIONS.find((item) => item.value === mode);
                return <option key={mode} value={mode}>{option?.label ?? mode}</option>;
              })}
            </select>
            <span className="mt-1 block text-[11px] text-canvas-muted">
              {PERMISSION_OPTIONS.find((item) => item.value === draft.permissionMode)?.description(cli)}
            </span>
          </label>
          <label className="block">
            <span className={labelClass}>Model</span>
            <select className={inputClass} value={draft.model ?? ''} onChange={(e) => update({ model: e.target.value || null })}>
              <option value="">{cli ? `${sessionCliName(cli)} default` : 'Default'}</option>
              {draft.model && !models.includes(draft.model) && <option value={draft.model}>{draft.model}</option>}
              {models.map((model) => <option key={model} value={model}>{model}</option>)}
            </select>
          </label>
          <label className="col-span-2 block">
            <span className={labelClass}>Working folder (optional)</span>
            <input className={inputClass} value={draft.cwd ?? ''} onChange={(e) => update({ cwd: e.target.value || null })}
              placeholder="Leave empty to use the agent's own folder. Use a repo path if it needs local code." />
          </label>
          <div className="col-span-2">
            <span className={labelClass}>Plugins</span>
            {plugins.length === 0 ? (
              <p className="text-[11px] text-canvas-muted">No plugins in the library yet. Add sources from a session's Plugins section.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {plugins.map((plugin) => (
                  <label key={plugin.key} className="flex items-center gap-1.5 rounded border border-canvas-border px-2 py-1 text-xs text-canvas-text" title={plugin.description ?? ''}>
                    <input type="checkbox" checked={draft.pluginKeys.includes(plugin.key)}
                      onChange={() => update({ pluginKeys: toggle(draft.pluginKeys, plugin.key) })} />
                    {plugin.name}
                  </label>
                ))}
              </div>
            )}
          </div>
        </div>
      </details>

      {error && <div role="alert" className="rounded-md border border-red-500/40 bg-red-500/10 p-2 text-xs text-red-200">{error}</div>}

      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="flex items-center gap-1.5 rounded-lg border border-canvas-border px-3 py-1.5 text-xs text-canvas-muted hover:text-canvas-text">
          <X size={13} /> Cancel
        </button>
        <button type="submit" disabled={saving}
          className="flex items-center gap-1.5 rounded-lg bg-canvas-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-600 disabled:opacity-60">
          {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
          {isNew ? 'Create agent' : 'Save changes'}
        </button>
      </div>
    </form>
  );
}
