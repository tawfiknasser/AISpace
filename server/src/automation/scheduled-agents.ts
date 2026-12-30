import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Router } from 'express';
import { v4 as uuid } from 'uuid';
import { getDb } from '../db/db';
import { launchCopilot } from '../machines/machines';
import { buildClaudeBackgroundArgs, createClaudeOutputReader } from '../cli/claude-run';
import { cliDefaults } from '../cli/cli-defaults';
import { identitySessionId } from '../agents/agent-identity';
import { getPluginSource, discoverPlugins } from '../instructions/plugins';
import { claudeModelArgs, buildCopilotPermissionArgs, buildCopilotPluginArgs } from '../nodes/sessions/terminal-status';
import type { PermissionMode } from '../nodes/sessions/sessions';
import { dataRoot } from '../db/data-root';
import { execOsascript } from '../system/mac-gui';
import { cliName, type SessionCli } from '../cli/session-cli';

export const SCHEDULED_AGENTS_DIR =
  process.env.CLI_MANAGER_SCHEDULED_AGENTS_DIR ||
  path.join(dataRoot(), 'scheduled-agents');

export type ScheduleKind = 'manual' | 'interval' | 'daily' | 'weekly';
export type NotifyMode = 'when_needed' | 'always' | 'never';
export type DeliveryChannel = 'desktop' | 'teams' | 'email';
export type RunStatus = 'running' | 'succeeded' | 'failed' | 'cancelled';
export type RunTrigger = 'schedule' | 'manual';

export interface Schedule {
  kind: ScheduleKind;
  intervalMinutes: number | null;
  time: string | null;
  days: number[];
}

export interface ScheduledAgentRow {
  id: string;
  name: string;
  description: string;
  instructions: string;
  schedule_kind: ScheduleKind;
  interval_minutes: number | null;
  time_of_day: string | null;
  days: string;
  enabled: number;
  permission_mode: PermissionMode;
  model: string | null;
  cwd: string | null;
  plugin_keys: string;
  notify_mode: NotifyMode;
  channels: string;
  avatar: string | null;
  tags: string;
  /** 1 when the agent may pick the time of its next run. */
  dynamic_schedule: number;
  next_run_at: string | null;
  /** The project tab (space) this agent belongs to; null for a general agent. */
  tab_id?: string | null;
  position_x?: number | null;
  position_y?: number | null;
  created_at: string;
  updated_at: string;
}

export interface ScheduledAgentRunRow {
  id: string;
  agent_id: string;
  trigger: RunTrigger;
  status: RunStatus;
  started_at: string;
  finished_at: string | null;
  output: string | null;
  error: string | null;
  activity: string;
  notify: number;
  notify_message: string | null;
  read_at: string | null;
  delivery: string;
  copilot_session_id: string | null;
  /** The CLI that ran it; only that CLI can continue the conversation. */
  cli: SessionCli;
  cwd: string | null;
  /** The user's request when this run continues an earlier run's conversation. */
  prompt: string | null;
  parent_run_id: string | null;
  /** The next run time this run's agent picked, when AI Space used it. */
  next_run_pick: string | null;
  /** One sentence about the next run choice: the agent's reason, or why the default schedule was kept. */
  next_run_note: string | null;
  /** Set when messages on the map woke the agent, e.g. "2 messages". */
  woken_by?: string | null;
}

export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const ALLOWED_PERMISSIONS: PermissionMode[] = ['assisted', 'workspace_tools', 'workspace_tools_network', 'full_access'];
const CHANNELS: DeliveryChannel[] = ['desktop', 'teams', 'email'];
const MIN_INTERVAL = 15;
const MAX_INTERVAL = 60 * 24 * 30;
const MAX_INSTRUCTIONS = 32_000;
const MAX_OUTPUT = 64 * 1024;
// Copilot echoes full shell output in tool.shell_output events, so only a single unfinished line is capped.
const MAX_EVENT_LINE = 4 * 1024 * 1024;
const MAX_ACTIVITY = 200;
export const RUN_TIMEOUT_MS = 30 * 60 * 1000;
export const MAX_PARALLEL_RUNS = 2;
const TICK_MS = 30_000;
const PREVIOUS_RESULT_CHARS = 1500;
export const MAX_FOLLOW_UP = 16_000;

export class ScheduledAgentError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

// ---------------------------------------------------------------------------
// Schedule math. Times are the computer's local time; stored instants are UTC ISO strings.
// ---------------------------------------------------------------------------

export function scheduleOf(row: Pick<ScheduledAgentRow, 'schedule_kind' | 'interval_minutes' | 'time_of_day' | 'days'>): Schedule {
  let days: number[] = ALL_DAYS;
  try {
    const parsed = JSON.parse(row.days);
    if (Array.isArray(parsed)) days = parsed.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  } catch { /* keep every day */ }
  return { kind: row.schedule_kind, intervalMinutes: row.interval_minutes, time: row.time_of_day, days };
}

function parseTime(time: string | null): [number, number] {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time ?? '');
  if (!match) return [9, 0];
  return [Number(match[1]), Number(match[2])];
}

/** The first run strictly after `from`, or null for a manual agent. */
export function computeNextRun(schedule: Schedule, from: Date): Date | null {
  if (schedule.kind === 'manual') return null;
  if (schedule.kind === 'interval') {
    return new Date(from.getTime() + Math.max(MIN_INTERVAL, schedule.intervalMinutes ?? 60) * 60_000);
  }
  const [hours, minutes] = parseTime(schedule.time);
  const days = schedule.days.length ? schedule.days : ALL_DAYS;
  for (let offset = 0; offset <= 7; offset++) {
    const candidate = new Date(from.getFullYear(), from.getMonth(), from.getDate() + offset, hours, minutes, 0, 0);
    if (candidate.getTime() > from.getTime() && days.includes(candidate.getDay())) return candidate;
  }
  return null;
}

export function upcomingRuns(schedule: Schedule, nextRunAt: string | null, count: number): string[] {
  if (!nextRunAt || schedule.kind === 'manual') return [];
  const result = [nextRunAt];
  let cursor = new Date(nextRunAt);
  while (result.length < count) {
    const next = computeNextRun(schedule, cursor);
    if (!next) break;
    result.push(next.toISOString());
    cursor = next;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Prompt and result protocol
// ---------------------------------------------------------------------------

export function buildScheduledPrompt(input: {
  name: string;
  instructions: string;
  trigger: RunTrigger;
  now: Date;
  workFolder: string;
  previous: Pick<ScheduledAgentRunRow, 'started_at' | 'status' | 'output' | 'notify_message' | 'error'> | null;
  extra?: string | null;
  /** Set when the agent may pick its next run: the plain schedule and the default next run. */
  dynamic?: { schedule: string; defaultNext: string | null } | null;
  /** Set when messages reaching the agent on its map woke it: they are the reason for this run. */
  wake?: string | null;
}): string {
  const previous = input.previous
    ? [
        `## Your previous run (${input.previous.started_at}, ${input.previous.status})`,
        input.previous.status === 'succeeded'
          ? (input.previous.output ?? '').slice(0, PREVIOUS_RESULT_CHARS) || '(empty report)'
          : `It did not finish: ${(input.previous.error ?? 'unknown error').slice(0, 400)}`,
      ].join('\n')
    : '## Your previous run\nThis is your first run.';
  return [
    `You are "${input.name}", a scheduled agent in AI Space. This is an unattended run ` +
      `(${input.wake ? 'woken by new messages' : input.trigger === 'manual' ? 'started by the user' : 'started by the schedule'} at ${input.now.toString()}).`,
    'Nobody can answer questions during this run, so never ask; make reasonable choices and say what you assumed.',
    `Your working folder (${input.workFolder}) is kept between runs. You may keep state there, for example in NOTES.md.`,
    '',
    '## Your instructions',
    input.instructions.trim(),
    '',
    previous,
    '',
    ...(input.extra ? [input.extra.trim(), ''] : []),
    ...(input.wake ? ['## Why you are running now', input.wake.trim(), ''] : []),
    ...(input.dynamic ? [nextRunSection(input.dynamic), ''] : []),
    '## How to finish',
    'Write a short, clear Markdown report for the user. Put links to anything they should open.',
    ...(input.dynamic ? ['Just before the last line, write your NEXT RUN line.'] : []),
    'The very last line must be exactly one of these:',
    'NOTIFY: <one short sentence>   (when the user should know about something or act)',
    'NOTIFY: none                   (when nothing needs their attention)',
  ].join('\n');
}

function nextRunSection(dynamic: { schedule: string; defaultNext: string | null }): string {
  const defaultNext = dynamic.defaultNext ? new Date(dynamic.defaultNext).toString() : 'not planned';
  return [
    '## When to run next',
    `You decide when your next run should be. Your default schedule is: ${dynamic.schedule} (next default run: ${defaultNext}).`,
    'Based on what you found, pick a sooner or later time when it helps, for example check again soon while something is about to change, or wait longer when nothing will happen for days.',
    'Write one line in this form:',
    'NEXT RUN: <when> - <short reason>',
    '<when> is "in 30 minutes", "in 4 hours", "in 2 days", or a local date and time like 2026-12-05 14:00.',
    'Write "NEXT RUN: default" when you have no new information that should change the schedule.',
    `The time must be between ${MIN_INTERVAL} minutes and 30 days from now.`,
  ].join('\n');
}

/** Prompt for a run that continues an earlier run's conversation. */
export function buildFollowUpPrompt(input: { name: string; request: string; now: Date; workFolder: string; extra?: string | null }): string {
  return [
    `You are "${input.name}", a scheduled agent in AI Space. The user read your last report and asks you to continue ` +
      `(${input.now.toString()}). This is still an unattended run.`,
    'Nobody can answer questions during this run, so never ask; make reasonable choices and say what you assumed.',
    `Your working folder is still ${input.workFolder}.`,
    '',
    "## The user's request",
    input.request.trim(),
    '',
    ...(input.extra ? [input.extra.trim(), ''] : []),
    '## How to finish',
    'Write a short, clear Markdown report for the user. Put links to anything they should open.',
    'The very last line must be exactly one of these:',
    'NOTIFY: <one short sentence>   (when the user should know about something or act)',
    'NOTIFY: none                   (when nothing needs their attention)',
  ].join('\n');
}

export interface ParsedReport {
  report: string;
  notify: string | null;
  hasMarker: boolean;
  /** The raw value of the agent's last "NEXT RUN:" line, if it wrote one. */
  nextRun?: string | null;
}

const NEXT_RUN_LINE = /^\s*\**\s*NEXT[ _-]?RUN\s*:\s*\**\s*(.*?)\s*\**\s*$/i;

export function parseReport(answer: string): ParsedReport {
  let lines = answer.replace(/\s+$/, '').split('\n');
  let nextRun: string | null = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = NEXT_RUN_LINE.exec(lines[i]);
    if (!match) continue;
    nextRun = match[1].trim().slice(0, 500);
    lines = [...lines.slice(0, i), ...lines.slice(i + 1)];
    break;
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = /^\s*\**\s*NOTIFY\s*:\s*\**\s*(.*?)\s*\**\s*$/i.exec(lines[i]);
    if (!match) continue;
    const report = [...lines.slice(0, i), ...lines.slice(i + 1)].join('\n').trim();
    const value = match[1].trim();
    return { report, notify: /^(none|no|nothing)\.?$/i.test(value) || !value ? null : value.slice(0, 500), hasMarker: true, nextRun };
  }
  return { report: lines.join('\n').trim(), notify: null, hasMarker: false, nextRun };
}

const UNIT_MINUTES: Record<string, number> = { m: 1, h: 60, d: 60 * 24, w: 60 * 24 * 7 };

/** Read a "NEXT RUN:" value. Returns the time asked for (unclamped), "default", or null when it cannot be read. */
export function parseNextRunValue(value: string, now: Date): { when: Date | 'default' | null; reason: string | null } {
  const text = value.replace(/[`*]/g, '').trim();
  const split = /\s+[—–-]+\s+|\s*;\s*|\s+because\s+|\s*\(/i.exec(text);
  const whenText = (split ? text.slice(0, split.index) : text).trim().replace(/[.,]$/, '');
  const reasonText = split ? text.slice(split.index + split[0].length).replace(/\)\s*$/, '').trim() : '';
  const reason = reasonText ? reasonText.slice(0, 300) : null;
  if (!whenText || /^(default|none|no change|same|keep|unchanged|normal|as usual)$/i.test(whenText)) return { when: 'default', reason };
  const relative = /^(?:in\s+)?(\d+(?:\.\d+)?|an?|one)\s*(m|mins?|minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?)$/i.exec(whenText);
  if (relative) {
    const amount = /^(an?|one)$/i.test(relative[1]) ? 1 : Number(relative[1]);
    const unit = relative[2].toLowerCase();
    const minutes = amount * UNIT_MINUTES[unit.startsWith('mi') || unit === 'm' ? 'm' : unit[0]];
    return { when: new Date(now.getTime() + minutes * 60_000), reason };
  }
  if (/^tomorrow$/i.test(whenText)) return { when: new Date(now.getTime() + 24 * 60 * 60_000), reason };
  const absolute = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(whenText);
  if (absolute) {
    const [, y, mo, d, h, mi, zone] = absolute;
    const date = zone
      ? new Date(`${y}-${mo}-${d}T${h.padStart(2, '0')}:${mi}:00${zone.toUpperCase() === 'Z' ? 'Z' : zone.replace(/^([+-]\d{2})(\d{2})$/, '$1:$2')}`)
      : new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi));
    return { when: Number.isNaN(date.getTime()) ? null : date, reason };
  }
  return { when: null, reason };
}

export interface NextRunDecision {
  /** The time to use instead of the default schedule, or null to keep the default. */
  pick: string | null;
  note: string | null;
}

/** Turn the agent's NEXT RUN line into the time to use, kept between 15 minutes and 30 days from now. */
export function decideNextRun(nextRun: string | null | undefined, now: Date): NextRunDecision {
  if (nextRun === null || nextRun === undefined) return { pick: null, note: 'The agent did not pick a time, so the default schedule is kept.' };
  const { when, reason } = parseNextRunValue(nextRun, now);
  if (when === 'default') return { pick: null, note: reason ? `Kept the default schedule: ${reason}` : 'The agent kept the default schedule.' };
  if (!when) return { pick: null, note: `Could not read "${nextRun.slice(0, 80)}", so the default schedule is kept.` };
  const min = now.getTime() + MIN_INTERVAL * 60_000;
  const max = now.getTime() + MAX_INTERVAL * 60_000;
  const clamped = Math.min(max, Math.max(min, when.getTime()));
  const limit = clamped === min && when.getTime() < min ? ` (moved to the ${MIN_INTERVAL}-minute minimum)`
    : clamped === max && when.getTime() > max ? ' (moved to the 30-day maximum)' : '';
  return { pick: new Date(clamped).toISOString(), note: `${reason ?? 'The agent picked this time.'}${limit}` };
}

function firstLine(text: string): string {
  const line = text.split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').trim()).find(Boolean) ?? '';
  return line.slice(0, 300);
}

/** Decide whether a finished run should notify the user, and with which message. */
export function decideNotification(
  mode: NotifyMode,
  outcome: { status: RunStatus; parsed: ParsedReport | null; error: string | null }
): string | null {
  if (outcome.status === 'cancelled') return null;
  if (outcome.status === 'failed') return `Run failed: ${firstLine(outcome.error ?? 'unknown error')}`;
  const parsed = outcome.parsed!;
  if (mode === 'never') return null;
  if (parsed.notify) return parsed.notify;
  if (mode === 'always') return firstLine(parsed.report) || 'Run finished.';
  return parsed.hasMarker ? null : firstLine(parsed.report) || 'Run finished.';
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

export interface ScheduledAgentInput {
  name: string;
  description: string;
  instructions: string;
  schedule: Schedule;
  enabled: boolean;
  permissionMode: PermissionMode;
  model: string | null;
  cwd: string | null;
  pluginKeys: string[];
  notifyMode: NotifyMode;
  channels: DeliveryChannel[];
  avatar: string | null;
  tags: string[];
  /** Let the agent pick its next run time. Undefined keeps the current setting on update (off on create). */
  dynamicSchedule?: boolean;
  /** The space (project tab) it belongs to; null is general. Undefined keeps the current space on update (general on create). */
  tabId?: string | null;
}

const MAX_TAGS = 8;
const MAX_TAG_LENGTH = 24;
const MAX_AVATAR_IMAGE = 60_000;
const AVATAR_ICON = /^icon:[a-z][a-z0-9-]{0,30}:[a-z]{1,12}$/;
const AVATAR_IMAGE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;

/** Avatar is a built-in icon ("icon:<name>:<color>"), a small uploaded raster image, or null for the automatic one. */
export function validateAvatar(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new ScheduledAgentError('The agent picture is not valid.');
  if (AVATAR_ICON.test(value)) return value;
  if (value.length > MAX_AVATAR_IMAGE) throw new ScheduledAgentError('The agent picture is too big. Use a smaller image.');
  if (AVATAR_IMAGE.test(value)) return value;
  throw new ScheduledAgentError('The agent picture must be a PNG, JPEG, WebP or GIF image.');
}

/** Trimmed, single-spaced, de-duplicated (case-insensitive) tags. */
export function normalizeTags(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ScheduledAgentError('Tags must be a list.');
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') throw new ScheduledAgentError('Each tag must be text.');
    const tag = raw.replace(/\s+/g, ' ').trim();
    if (!tag) continue;
    if (tag.length > MAX_TAG_LENGTH) throw new ScheduledAgentError(`Tags can be at most ${MAX_TAG_LENGTH} characters.`);
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  if (tags.length > MAX_TAGS) throw new ScheduledAgentError(`An agent can have at most ${MAX_TAGS} tags.`);
  return tags;
}

function text(value: unknown, field: string, max: number, required = false): string {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw new ScheduledAgentError(`${field} must be text.`);
  const trimmed = value.trim();
  if (required && !trimmed) throw new ScheduledAgentError(`${field} is required.`);
  if (trimmed.length > max) throw new ScheduledAgentError(`${field} is too long (max ${max} characters).`);
  return trimmed;
}

export function validateAgentInput(body: any): ScheduledAgentInput {
  if (!body || typeof body !== 'object') throw new ScheduledAgentError('Send the agent as JSON.');
  const name = text(body.name, 'Name', 80, true);
  const description = text(body.description, 'Description', 300);
  const instructions = text(body.instructions, 'Instructions', MAX_INSTRUCTIONS, true);
  const raw = body.schedule ?? {};
  const kind = raw.kind as ScheduleKind;
  if (!['manual', 'interval', 'daily', 'weekly'].includes(kind)) throw new ScheduledAgentError('Choose how often the agent runs.');
  let intervalMinutes: number | null = null;
  let time: string | null = null;
  let days = ALL_DAYS;
  if (kind === 'interval') {
    intervalMinutes = Number(raw.intervalMinutes);
    if (!Number.isInteger(intervalMinutes) || intervalMinutes < MIN_INTERVAL || intervalMinutes > MAX_INTERVAL) {
      throw new ScheduledAgentError(`The interval must be between ${MIN_INTERVAL} minutes and 30 days.`);
    }
  }
  if (kind === 'daily' || kind === 'weekly') {
    time = String(raw.time ?? '');
    const match = /^(\d{2}):(\d{2})$/.exec(time);
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new ScheduledAgentError('Pick a time like 09:00.');
    const list = Array.isArray(raw.days) ? raw.days : ALL_DAYS;
    days = [...new Set<number>(list.map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
    if (kind === 'weekly' && days.length !== 1) throw new ScheduledAgentError('Pick one day for a weekly agent.');
    if (!days.length) throw new ScheduledAgentError('Pick at least one day.');
  }
  const permissionMode = (body.permissionMode ?? 'workspace_tools_network') as PermissionMode;
  if (!ALLOWED_PERMISSIONS.includes(permissionMode)) {
    throw new ScheduledAgentError('Scheduled agents run unattended, so they need a permission level that does not ask questions.');
  }
  const model = text(body.model, 'Model', 100) || null;
  if (model && !/^[\w.\-:]+$/.test(model)) throw new ScheduledAgentError('That model name is not valid.');
  const cwdText = text(body.cwd, 'Working folder', 1000) || null;
  let cwd: string | null = null;
  if (cwdText) {
    const expanded = cwdText.startsWith('~') ? path.join(os.homedir(), cwdText.slice(1)) : cwdText;
    if (!path.isAbsolute(expanded)) throw new ScheduledAgentError('The working folder must be a full path.');
    if (!fs.existsSync(expanded) || !fs.statSync(expanded).isDirectory()) throw new ScheduledAgentError('The working folder does not exist.');
    cwd = path.resolve(expanded);
  }
  const pluginKeys = Array.isArray(body.pluginKeys) ? [...new Set<string>(body.pluginKeys.filter((k: unknown) => typeof k === 'string'))] : [];
  const notifyMode = (body.notifyMode ?? 'when_needed') as NotifyMode;
  if (!['when_needed', 'always', 'never'].includes(notifyMode)) throw new ScheduledAgentError('Choose when to notify you.');
  const channels = Array.isArray(body.channels)
    ? [...new Set<DeliveryChannel>(body.channels.filter((c: unknown) => CHANNELS.includes(c as DeliveryChannel)))]
    : [];
  return {
    name, description, instructions,
    schedule: { kind, intervalMinutes, time, days },
    enabled: body.enabled !== false,
    permissionMode, model, cwd, pluginKeys, notifyMode, channels,
    avatar: validateAvatar(body.avatar),
    tags: normalizeTags(body.tags),
    dynamicSchedule: body.dynamicSchedule === undefined ? undefined : body.dynamicSchedule === true,
    tabId: body.tabId === undefined ? undefined : validateTabId(body.tabId),
  };
}

function validateTabId(value: unknown): string | null {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !getDb().prepare('SELECT 1 FROM tabs WHERE id = ?').get(value)) {
    throw new ScheduledAgentError('That space does not exist.', 404);
  }
  return value;
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null;
}

/** Put an agent in a space (it shows on that map) or make it general again (tabId null). */
export function setAgentSpace(id: string, tabId: unknown, posX?: unknown, posY?: unknown, now = new Date()): ScheduledAgentRow {
  const current = requireAgent(id);
  const tab = validateTabId(tabId);
  const x = tab ? finite(posX) : null;
  const y = tab ? finite(posY) : null;
  const keep = tab && tab === current.tab_id && (x === null || y === null);
  getDb().prepare('UPDATE scheduled_agents SET tab_id = ?, position_x = ?, position_y = ?, updated_at = ? WHERE id = ?').run(
    tab, keep ? current.position_x ?? null : x, keep ? current.position_y ?? null : y, now.toISOString(), id
  );
  return requireAgent(id);
}

/** Move a space agent's card on its map. */
export function moveAgentNode(id: string, posX: unknown, posY: unknown): ScheduledAgentRow {
  const current = requireAgent(id);
  if (!current.tab_id) throw new ScheduledAgentError('This agent is not in a space.', 409);
  const x = finite(posX);
  const y = finite(posY);
  if (x === null || y === null) throw new ScheduledAgentError('Send the new position as numbers.');
  getDb().prepare('UPDATE scheduled_agents SET position_x = ?, position_y = ? WHERE id = ?').run(x, y, id);
  return requireAgent(id);
}

/** A short prompt section telling a space agent which project it belongs to. */
export function spacePromptForAgent(agentId: string): string | null {
  const agent = getAgentRow(agentId);
  if (!agent?.tab_id) return null;
  const db = getDb();
  const tab = db.prepare('SELECT name FROM tabs WHERE id = ?').get(agent.tab_id) as { name: string } | undefined;
  if (!tab) return null;
  const sessions = db.prepare(
    "SELECT name FROM sessions WHERE tab_id = ? AND kind != 'document' AND scheduled_agent_id IS NULL AND id NOT IN (SELECT session_id FROM tab_captains) ORDER BY name COLLATE NOCASE LIMIT 30"
  ).all(agent.tab_id) as { name: string }[];
  const lines = [
    '## Your space',
    `You belong to the AI Space project "${tab.name}". Your work is for that project.`,
    sessions.length ? `Sessions in it: ${sessions.map((s) => `"${s.name}"`).join(', ')}.` : 'It has no sessions yet.',
  ];
  const identity = db.prepare('SELECT id, cli FROM sessions WHERE scheduled_agent_id = ?').get(agent.id) as { id: string; cli: SessionCli } | undefined;
  if (identity) lines.push('', ...agentAccessPrompt(identity.id, identity.cli, agent.permission_mode));
  return lines.join('\n');
}

/** Where a session's workspace keeps its skills; the folder is laid out for that session's CLI. */
const SKILL_FOLDERS: Record<SessionCli, string> = { copilot: '.github/skills', claude: '.claude/skills' };

/** Tells a space agent how to reach the nodes the user connected to its card on the map. */
function agentAccessPrompt(identityId: string, identityCli: SessionCli, permissionMode: string): string[] {
  const db = getDb();
  const names = (sql: string): string[] => (db.prepare(sql).all({ id: identityId }) as { label: string }[]).map((row) => row.label);
  const connected = [
    ...names(`SELECT 'database "' || d.name || '" (' || l.access || ')' AS label FROM database_links l JOIN database_nodes d ON d.id = l.database_id WHERE l.session_id = @id`),
    ...names(`SELECT 'function "' || f.name || '"' AS label FROM function_links l JOIN function_nodes f ON f.id = l.function_id WHERE l.session_id = @id`),
    ...names(`SELECT 'queue "' || q.name || '" (' || l.role || ')' AS label FROM queue_links l JOIN work_queues q ON q.id = l.queue_id WHERE l.session_id = @id`),
    ...names(`SELECT 'group chat "' || h.name || '"' AS label FROM hub_members m JOIN message_hubs h ON h.id = m.hub_id WHERE m.session_id = @id`),
    ...names(`SELECT DISTINCT CASE WHEN s.kind = 'document' THEN 'document "' ELSE 'session "' END || s.name || '"' AS label FROM context_links l JOIN sessions s ON s.id = CASE WHEN l.source_session_id = @id THEN l.target_session_id ELSE l.source_session_id END WHERE (l.source_session_id = @id OR l.target_session_id = @id) AND l.link_type != 'boundary'`),
    ...names(`SELECT DISTINCT 'messages with "' || s.name || '"' AS label FROM message_channels c JOIN sessions s ON s.id = CASE WHEN c.source_session_id = @id THEN c.target_session_id ELSE c.source_session_id END WHERE c.source_session_id = @id OR c.target_session_id = @id`),
    ...names(`SELECT 'trigger "' || t.name || '" wakes you' AS label FROM trigger_targets x JOIN triggers t ON t.id = x.trigger_id WHERE x.target_id = @id`),
  ];
  const lines = [
    '## AI Space access',
    'You have your own AI Space identity for this run. Your environment has $AI_SPACE_API (the server URL) and $AI_SPACE_TOKEN (your token).',
    'Call the agent API with the token header, for example:',
    'curl -s -H "X-CLI-Manager-Token: $AI_SPACE_TOKEN" "$AI_SPACE_API/api/agent/cognition"',
    `Your folder (added to this run) has AGENTS.md and the skills under ${SKILL_FOLDERS[identityCli]} that describe each API: databases, documents, functions, queues, group chats, messages and triggers.`,
    connected.length
      ? `Connected to you on the map: ${connected.join('; ')}.`
      : 'Nothing is connected to you on the map yet. The user can draw a line from your card to a node to give you access.',
  ];
  if (permissionMode === 'assisted') {
    lines.push('Your permission mode may refuse some of these calls; if one is refused, say so in your report.');
  }
  return lines;
}

export function getAgentRow(id: string): ScheduledAgentRow | null {
  return (getDb().prepare('SELECT * FROM scheduled_agents WHERE id = ?').get(id) as ScheduledAgentRow | undefined) ?? null;
}

function requireAgent(id: string): ScheduledAgentRow {
  const row = getAgentRow(id);
  if (!row) throw new ScheduledAgentError('Scheduled agent not found.', 404);
  return row;
}

function nextRunFor(input: Pick<ScheduledAgentInput, 'schedule' | 'enabled'>, now: Date): string | null {
  if (!input.enabled) return null;
  return computeNextRun(input.schedule, now)?.toISOString() ?? null;
}

export function createAgent(input: ScheduledAgentInput, now = new Date()): ScheduledAgentRow {
  const id = uuid();
  getDb().prepare(`
    INSERT INTO scheduled_agents (id, name, description, instructions, schedule_kind, interval_minutes, time_of_day, days,
      enabled, permission_mode, model, cwd, plugin_keys, notify_mode, channels, avatar, tags, dynamic_schedule, next_run_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, input.name, input.description, input.instructions, input.schedule.kind, input.schedule.intervalMinutes,
    input.schedule.time, JSON.stringify(input.schedule.days), input.enabled ? 1 : 0, input.permissionMode, input.model,
    input.cwd, JSON.stringify(input.pluginKeys), input.notifyMode, JSON.stringify(input.channels),
    input.avatar ?? null, JSON.stringify(input.tags ?? []), input.dynamicSchedule ? 1 : 0, nextRunFor(input, now),
    now.toISOString(), now.toISOString()
  );
  if (input.tabId) setAgentSpace(id, input.tabId, undefined, undefined, now);
  return requireAgent(id);
}

export function updateAgent(id: string, input: ScheduledAgentInput, now = new Date()): ScheduledAgentRow {
  const current = requireAgent(id);
  const old = scheduleOf(current);
  const scheduleChanged = JSON.stringify(old) !== JSON.stringify(input.schedule) || (current.enabled === 1) !== input.enabled;
  getDb().prepare(`
    UPDATE scheduled_agents SET name = ?, description = ?, instructions = ?, schedule_kind = ?, interval_minutes = ?,
      time_of_day = ?, days = ?, enabled = ?, permission_mode = ?, model = ?, cwd = ?, plugin_keys = ?, notify_mode = ?,
      channels = ?, avatar = ?, tags = ?, dynamic_schedule = ?, next_run_at = ?, updated_at = ?
    WHERE id = ?
  `).run(
    input.name, input.description, input.instructions, input.schedule.kind, input.schedule.intervalMinutes,
    input.schedule.time, JSON.stringify(input.schedule.days), input.enabled ? 1 : 0, input.permissionMode, input.model,
    input.cwd, JSON.stringify(input.pluginKeys), input.notifyMode, JSON.stringify(input.channels),
    input.avatar ?? null, JSON.stringify(input.tags ?? []),
    input.dynamicSchedule === undefined ? current.dynamic_schedule : input.dynamicSchedule ? 1 : 0,
    scheduleChanged ? nextRunFor(input, now) : current.next_run_at, now.toISOString(), id
  );
  if (input.tabId !== undefined && input.tabId !== (current.tab_id ?? null)) setAgentSpace(id, input.tabId, undefined, undefined, now);
  return requireAgent(id);
}

export function setAgentEnabled(id: string, enabled: boolean, now = new Date()): ScheduledAgentRow {
  const current = requireAgent(id);
  const next = enabled ? computeNextRun(scheduleOf(current), now)?.toISOString() ?? null : null;
  getDb().prepare('UPDATE scheduled_agents SET enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ?')
    .run(enabled ? 1 : 0, next, now.toISOString(), id);
  return requireAgent(id);
}

function getRun(id: string): ScheduledAgentRunRow | null {
  return (getDb().prepare('SELECT * FROM scheduled_agent_runs WHERE id = ?').get(id) as ScheduledAgentRunRow | undefined) ?? null;
}

/** The agent's last own run; follow-ups answer one-off requests, so they are not a baseline. */
function lastFinishedRun(agentId: string): ScheduledAgentRunRow | null {
  return (getDb().prepare(
    "SELECT * FROM scheduled_agent_runs WHERE agent_id = ? AND status != 'running' AND parent_run_id IS NULL ORDER BY started_at DESC LIMIT 1"
  ).get(agentId) as ScheduledAgentRunRow | undefined) ?? null;
}

export function agentWorkFolder(agent: Pick<ScheduledAgentRow, 'id' | 'cwd'>): string {
  return agent.cwd || path.join(SCHEDULED_AGENTS_DIR, agent.id);
}

function parseJsonArray<T>(value: string | null | undefined): T[] {
  try {
    const parsed = JSON.parse(value ?? '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

export function resolvePluginDirs(keys: readonly string[]): string[] {
  const dirs: string[] = [];
  for (const key of keys) {
    const slash = key.indexOf('/');
    if (slash <= 0) continue;
    const source = getPluginSource(key.slice(0, slash));
    if (!source) continue;
    const plugin = discoverPlugins(source.id, source.checkout_path).find((p) => p.name === key.slice(slash + 1));
    if (plugin) dirs.push(plugin.path);
  }
  return dirs;
}

export function buildScheduledCopilotArgs(
  agent: Pick<ScheduledAgentRow, 'permission_mode' | 'model'>,
  prompt: string,
  pluginDirs: readonly string[],
  /** Extra folders and URLs the run may use, for example its AI Space identity's guide and API. */
  access: { dirs?: readonly string[]; urls?: readonly string[] } = {},
): string[] {
  return [
    '-p', prompt,
    '--output-format', 'json', '--stream', 'off', '--no-color', '--no-ask-user',
    ...buildCopilotPermissionArgs(
      { mode: agent.permission_mode, noAskUser: true, allowedPaths: access.dirs, allowedUrls: access.urls },
      { nonInteractive: true },
    ),
    ...buildCopilotPluginArgs(pluginDirs),
    ...(agent.model ? ['--model', agent.model] : []),
  ];
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

export interface AgentExecution {
  /** Which CLI `args` are for; Copilot when missing. */
  cli?: SessionCli;
  /** Session whose machine runs this; omitted runs on this computer. */
  sessionId?: string;
  args: string[];
  cwd: string;
  /** Extra environment for the CLI process (for example the agent's AI Space token). */
  env?: Record<string, string>;
  signal: AbortSignal;
  onActivity: (text: string) => void;
  onSession: (copilotSessionId: string) => void;
}

export type AgentExecutor = (execution: AgentExecution) => Promise<string>;

/** Reads Copilot's JSONL events and keeps the final top-level answer. */
export function createAgentOutputReader(onActivity: (text: string) => void, onSession: (id: string) => void) {
  let pending = '';
  let answer = '';
  let exitCode: number | null = null;
  const handle = (line: string) => {
    if (!line.trim()) return;
    let event: any;
    try { event = JSON.parse(line); } catch { return; }
    if (!event || typeof event !== 'object') return;
    const data = event.data && typeof event.data === 'object' ? event.data : {};
    const nested = !!(data.parentToolCallId || event.parentToolCallId);
    switch (event.type) {
      case 'session.start':
        if (typeof data.sessionId === 'string') onSession(data.sessionId);
        break;
      case 'tool.execution_start':
        if (!nested) {
          const name = typeof data.toolName === 'string' ? data.toolName : 'tool';
          const detail = typeof data.arguments?.command === 'string'
            ? `: ${data.arguments.command}`
            : typeof data.arguments?.description === 'string' ? `: ${data.arguments.description}`
            : typeof data.arguments?.query === 'string' ? `: ${data.arguments.query}`
            : typeof data.arguments?.session === 'string' ? `: ${data.arguments.session}` : '';
          onActivity(`${name}${detail}`.slice(0, 200));
        }
        break;
      case 'session.error':
        onActivity(`Copilot error: ${String(data.message ?? 'unknown').slice(0, 200)}`);
        break;
      case 'assistant.message':
        if (!nested && data.phase !== 'analysis' && typeof data.content === 'string' && data.content.trim()) {
          answer = data.content.slice(0, MAX_OUTPUT);
        }
        break;
      case 'result':
        exitCode = typeof event.exitCode === 'number' ? event.exitCode : 1;
        break;
    }
  };
  return {
    push(chunk: string) {
      pending += chunk;
      let index: number;
      while ((index = pending.indexOf('\n')) >= 0) {
        handle(pending.slice(0, index));
        pending = pending.slice(index + 1);
      }
      if (pending.length > MAX_EVENT_LINE) throw new Error('A single Copilot event exceeded 4 MB.');
    },
    end(): string {
      handle(pending);
      pending = '';
      if (exitCode !== 0) throw new Error(exitCode === null ? 'Copilot stopped before finishing.' : `Copilot finished with exit code ${exitCode}.`);
      if (!answer.trim()) throw new Error('Copilot finished without a report.');
      return answer;
    },
  };
}

export const executeWithCopilot: AgentExecutor = ({ cli, sessionId, args, cwd, env: extraEnv, signal, onActivity, onSession }) =>
  new Promise<string>((resolve, reject) => {
    const { CLI_MANAGER_CAPABILITY_TOKEN: _capability, ...env } = process.env;
    const child = launchCopilot({ cli, sessionId: sessionId ?? null, args, cwd, env: { ...env, ...extraEnv } });
    const reader = (cli === 'claude' ? createClaudeOutputReader : createAgentOutputReader)(onActivity, onSession);
    let errors = '';
    let reason: string | null = null;
    let forceKill: ReturnType<typeof setTimeout> | undefined;
    const stop = (message: string) => {
      if (reason) return;
      reason = message;
      child.kill('SIGTERM');
      forceKill = setTimeout(() => child.kill('SIGKILL'), 3000);
      forceKill.unref();
    };
    const abort = () => stop('Run stopped.');
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    const timeout = setTimeout(() => stop(`Run timed out after ${RUN_TIMEOUT_MS / 60000} minutes.`), RUN_TIMEOUT_MS);
    timeout.unref();
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (reason) return;
      try { reader.push(chunk); } catch (error) { stop(error instanceof Error ? error.message : String(error)); }
    });
    child.stderr.on('data', (chunk: string) => { errors = (errors + chunk).slice(-2000); });
    let spawnError: Error | undefined;
    child.once('error', (error) => { spawnError = error; });
    child.once('close', (code) => {
      clearTimeout(timeout);
      clearTimeout(forceKill);
      signal.removeEventListener('abort', abort);
      if (reason) return reject(new Error(reason));
      if (spawnError) return reject(new Error(`Could not start ${cliName(cli)}: ${spawnError.message}`));
      try { resolve(reader.end()); }
      catch (error) {
        const detail = errors.trim() ? ` ${errors.trim().slice(-600)}` : '';
        reject(new Error(`${error instanceof Error ? error.message : String(error)}${code ? ` (exit ${code})` : ''}${detail}`));
      }
    });
  });

// ---------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------

export interface DeliveryMessage { agentName: string; message: string; report: string; status: RunStatus; runId: string; agentId: string }
export type DesktopNotifier = (title: string, body: string) => Promise<void>;
export type WebhookPoster = (url: string, payload: unknown) => Promise<void>;

export const notifyDesktop: DesktopNotifier = (title, body) => new Promise((resolve, reject) => {
  if (process.platform !== 'darwin') return reject(new Error('Desktop notifications work on macOS only.'));
  execOsascript([
    '-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run',
    title.slice(0, 120), body.slice(0, 300),
  ], (error) => error ? reject(error) : resolve());
});

export const postWebhook: WebhookPoster = async (url, payload) => {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Webhook answered ${response.status} ${response.statusText}`.trim());
};

/**
 * One payload for Teams Workflows (Adaptive Card) and Power Automate email flows
 * (plain `title`, `message` and `report` fields).
 */
export function buildWebhookPayload(message: DeliveryMessage, link: string) {
  const title = `${message.agentName}${message.status === 'failed' ? ' failed' : ''}`;
  return {
    type: 'message',
    title,
    message: message.message,
    report: message.report.slice(0, 20_000),
    agent: message.agentName,
    status: message.status,
    link,
    attachments: [{
      contentType: 'application/vnd.microsoft.card.adaptive',
      contentUrl: null,
      content: {
        $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
        type: 'AdaptiveCard',
        version: '1.4',
        body: [
          { type: 'TextBlock', text: `⏰ ${title}`, weight: 'Bolder', size: 'Medium', wrap: true },
          { type: 'TextBlock', text: message.message, wrap: true },
          ...(message.report ? [{ type: 'TextBlock', text: message.report.slice(0, 4000), wrap: true, isSubtle: true, separator: true }] : []),
        ],
      },
    }],
  };
}

export interface DeliverySettings { teamsWebhookUrl: string | null; emailWebhookUrl: string | null; appUrl: string }

export function getSettings(): Omit<DeliverySettings, 'appUrl'> {
  const rows = getDb().prepare('SELECT key, value FROM scheduled_agent_settings').all() as { key: string; value: string }[];
  const map = new Map(rows.map((row) => [row.key, row.value]));
  return { teamsWebhookUrl: map.get('teams_webhook_url') || null, emailWebhookUrl: map.get('email_webhook_url') || null };
}

export function maskUrl(url: string | null): string | null {
  if (!url) return null;
  try { return `${new URL(url).host}/…${url.slice(-4)}`; } catch { return 'configured'; }
}

function validateWebhook(value: unknown, field: string): string | null {
  if (value === null || value === '') return null;
  if (typeof value !== 'string') throw new ScheduledAgentError(`${field} must be text.`);
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new ScheduledAgentError(`${field} is not a valid URL.`); }
  if (url.protocol !== 'https:') throw new ScheduledAgentError(`${field} must start with https://`);
  return url.toString();
}

export function saveSettings(body: any): void {
  const db = getDb();
  const upsert = db.prepare(`INSERT INTO scheduled_agent_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  if (body && 'teamsWebhookUrl' in body) upsert.run('teams_webhook_url', validateWebhook(body.teamsWebhookUrl, 'Teams webhook') ?? '');
  if (body && 'emailWebhookUrl' in body) upsert.run('email_webhook_url', validateWebhook(body.emailWebhookUrl, 'Email webhook') ?? '');
}

export async function deliver(
  channels: readonly DeliveryChannel[],
  message: DeliveryMessage,
  settings: DeliverySettings,
  senders: { desktop: DesktopNotifier; webhook: WebhookPoster }
): Promise<Record<string, string>> {
  const results: Record<string, string> = {};
  const link = `${settings.appUrl}/?scheduledRun=${encodeURIComponent(message.runId)}`;
  await Promise.all(channels.map(async (channel) => {
    try {
      if (channel === 'desktop') {
        await senders.desktop(`${message.agentName}${message.status === 'failed' ? ' failed' : ''}`, message.message);
      } else {
        // Failures stay local so a broken agent cannot flood Teams or email.
        if (message.status === 'failed') { results[channel] = 'skipped (failed run)'; return; }
        const url = channel === 'teams' ? settings.teamsWebhookUrl : settings.emailWebhookUrl;
        if (!url) { results[channel] = 'not configured'; return; }
        await senders.webhook(url, buildWebhookPayload(message, link));
      }
      results[channel] = 'sent';
    } catch (error) {
      results[channel] = `error: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300);
    }
  }));
  return results;
}

// ---------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------

export interface FollowUp {
  parent: ScheduledAgentRunRow;
  request: string;
}

export interface SchedulerOptions {
  executor?: AgentExecutor;
  desktop?: DesktopNotifier;
  webhook?: WebhookPoster;
  appUrl?: string;
  onChange?: (agentId: string) => void;
  onNotification?: (notice: { runId: string; agentId: string; agentName: string; message: string; status: RunStatus }) => void;
  /** Why this conversation cannot take a follow-up right now (for example its session terminal is open), or null. */
  conversationBusy?: (copilotSessionId: string) => string | null;
  /** Extra prompt section for an agent (for example the release it follows), or null. */
  promptExtra?: (agentId: string) => string | null;
  /** A space agent's AI Space identity for a run: env for the CLI process and folders it may read. */
  identity?: (agentId: string) => { env: Record<string, string>; dirs: string[] } | null;
  /** Sees every finished run and may return a cleaned report to store instead. */
  onRunFinished?: (run: { agentId: string; runId: string; status: RunStatus; report: string | null; error: string | null; finishedAt: string }) => string | null;
  now?: () => Date;
}

const active = new Map<string, { agentId: string; controller: AbortController; done: Promise<void> }>();
type OptionalHooks = 'onChange' | 'onNotification' | 'conversationBusy' | 'promptExtra' | 'identity' | 'onRunFinished';
let options: Required<Omit<SchedulerOptions, OptionalHooks>> & Pick<SchedulerOptions, OptionalHooks> = {
  executor: executeWithCopilot,
  desktop: notifyDesktop,
  webhook: postWebhook,
  appUrl: 'http://localhost:5173',
  now: () => new Date(),
};
let timer: ReturnType<typeof setInterval> | null = null;

export function configureScheduledAgents(next: SchedulerOptions): void {
  options = { ...options, ...Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)) } as typeof options;
}

function changed(agentId: string) {
  try { options.onChange?.(agentId); } catch { /* broadcast is best effort */ }
}

export function isAgentRunning(agentId: string): boolean {
  return [...active.values()].some((run) => run.agentId === agentId);
}

/** Mark runs left "running" by a previous server process as failed. */
export function recoverScheduledRuns(now = new Date()): number {
  return getDb().prepare(`
    UPDATE scheduled_agent_runs SET status = 'failed', finished_at = ?, error = 'AI Space restarted while this run was in progress.'
    WHERE status = 'running'
  `).run(now.toISOString()).changes;
}

/** Agents with a timed schedule and the dynamic option may pick their next run. */
function picksNextRun(agent: Pick<ScheduledAgentRow, 'dynamic_schedule' | 'schedule_kind'>): boolean {
  return agent.dynamic_schedule === 1 && agent.schedule_kind !== 'manual';
}

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Plain schedule text for the prompt, e.g. "every 12 hours" or "Mon, Tue at 09:00". */
function scheduleText(schedule: Schedule): string {
  if (schedule.kind === 'interval') {
    const minutes = schedule.intervalMinutes ?? 60;
    if (minutes % 1440 === 0) return `every ${minutes / 1440} day(s)`;
    if (minutes % 60 === 0) return `every ${minutes / 60} hour(s)`;
    return `every ${minutes} minutes`;
  }
  const days = schedule.days.length === 7 ? 'every day' : schedule.days.map((d) => DAY_SHORT[d]).join(', ');
  return `${days} at ${schedule.time ?? '09:00'}`;
}

export function startRun(agentId: string, trigger: RunTrigger, followUp?: FollowUp, wake?: { prompt: string; note: string }): ScheduledAgentRunRow {
  const agent = requireAgent(agentId);
  if (isAgentRunning(agentId)) throw new ScheduledAgentError('This agent is already running.', 409);
  const now = options.now();
  const runId = uuid();
  const workFolder = followUp?.parent.cwd || agentWorkFolder(agent);
  const conversation = followUp?.parent.copilot_session_id ?? null;
  const cli = followUp?.parent.cli ?? cliDefaults().cli;
  const db = getDb();
  db.prepare(`
    INSERT INTO scheduled_agent_runs (id, agent_id, trigger, status, started_at, cwd, copilot_session_id, prompt, parent_run_id, cli)
    VALUES (?, ?, ?, 'running', ?, ?, ?, ?, ?, ?)
  `).run(runId, agentId, trigger, now.toISOString(), workFolder, conversation, followUp?.request ?? null, followUp?.parent.id ?? null, cli);
  if (wake) db.prepare('UPDATE scheduled_agent_runs SET woken_by = ? WHERE id = ?').run(wake.note, runId);
  const controller = new AbortController();
  const activity: string[] = [];
  let lastActivityWrite = 0;
  const saveActivity = (force = false) => {
    const stamp = Date.now();
    if (!force && stamp - lastActivityWrite < 2000) return;
    lastActivityWrite = stamp;
    db.prepare('UPDATE scheduled_agent_runs SET activity = ? WHERE id = ?').run(JSON.stringify(activity), runId);
    changed(agentId);
  };

  const done = (async () => {
    // Yield first so the run is registered in `active` before any failure path removes it.
    await Promise.resolve();
    let status: RunStatus = 'succeeded';
    let parsed: ParsedReport | null = null;
    let error: string | null = null;
    try {
      fs.mkdirSync(workFolder, { recursive: true });
      let extra: string | null = null;
      try { extra = options.promptExtra?.(agentId) ?? null; } catch (caught) { console.error('[scheduled-agents] prompt hook failed:', caught); }
      const prompt = followUp
        ? buildFollowUpPrompt({ name: agent.name, request: followUp.request, now, workFolder, extra })
        : buildScheduledPrompt({
          name: agent.name, instructions: agent.instructions, trigger, now, workFolder, previous: lastFinishedRun(agentId), extra,
          dynamic: picksNextRun(agent) ? { schedule: scheduleText(scheduleOf(agent)), defaultNext: agent.next_run_at } : null,
          wake: wake?.prompt ?? null,
        });
      let identity: { env: Record<string, string>; dirs: string[] } | null = null;
      try { identity = options.identity?.(agentId) ?? null; } catch (caught) { console.error('[scheduled-agents] identity hook failed:', caught); }
      const pluginDirs = resolvePluginDirs(parseJsonArray<string>(agent.plugin_keys));
      let args: string[];
      if (cli === 'claude') {
        args = buildClaudeBackgroundArgs({
          prompt, conversationId: conversation, pluginDirs, modelArgs: claudeModelArgs({ model: agent.model }),
          permissions: { mode: agent.permission_mode, noAskUser: true, allowedPaths: identity?.dirs },
        });
      } else {
        args = buildScheduledCopilotArgs(agent, prompt, pluginDirs, {
          dirs: identity?.dirs, urls: identity?.env.AI_SPACE_API ? [identity.env.AI_SPACE_API] : undefined,
        });
        if (conversation) args.push(`--session-id=${conversation}`);
      }
      const answer = await options.executor({
        cli,
        args,
        cwd: workFolder,
        ...(identity ? { env: identity.env } : {}),
        signal: controller.signal,
        onActivity: (line) => {
          if (activity.length < MAX_ACTIVITY) activity.push(line);
          saveActivity();
        },
        onSession: (id) => {
          if (!conversation) db.prepare('UPDATE scheduled_agent_runs SET copilot_session_id = ? WHERE id = ?').run(id, runId);
        },
      });
      parsed = parseReport(answer);
    } catch (caught) {
      status = controller.signal.aborted ? 'cancelled' : 'failed';
      error = (caught instanceof Error ? caught.message : String(caught)).slice(0, 4000);
    }
    active.delete(runId);
    if (options.onRunFinished) {
      try {
        const report = options.onRunFinished({
          agentId, runId, status, report: parsed?.report ?? null, error, finishedAt: options.now().toISOString(),
        });
        if (parsed && typeof report === 'string') parsed = { ...parsed, report };
      } catch (caught) { console.error('[scheduled-agents] run hook failed:', caught); }
    }
    const latest = getAgentRow(agentId);
    const message = decideNotification(latest?.notify_mode ?? agent.notify_mode, { status, parsed, error });
    let nextRun: NextRunDecision = { pick: null, note: null };
    if (!followUp && status === 'succeeded' && latest && picksNextRun(agent) && picksNextRun(latest)) {
      nextRun = decideNextRun(parsed?.nextRun, options.now());
      // The user may have changed the schedule or paused the agent while it ran; their change wins.
      const untouched = latest.enabled === 1 && latest.next_run_at === agent.next_run_at
        && JSON.stringify(scheduleOf(latest)) === JSON.stringify(scheduleOf(agent));
      if (nextRun.pick && untouched) {
        db.prepare('UPDATE scheduled_agents SET next_run_at = ? WHERE id = ?').run(nextRun.pick, agentId);
      } else if (nextRun.pick) {
        nextRun = { pick: null, note: 'The schedule changed while the agent ran, so its pick was not used.' };
      }
    }
    db.prepare(`
      UPDATE scheduled_agent_runs SET status = ?, finished_at = ?, output = ?, error = ?, activity = ?, notify = ?, notify_message = ?,
        next_run_pick = ?, next_run_note = ?
      WHERE id = ?
    `).run(status, options.now().toISOString(), parsed?.report ?? null, error, JSON.stringify(activity), message ? 1 : 0, message,
      nextRun.pick, nextRun.note, runId);
    changed(agentId);
    if (message && latest) {
      try { options.onNotification?.({ runId, agentId, agentName: latest.name, message, status }); } catch { /* best effort */ }
      const settings = { ...getSettings(), appUrl: options.appUrl };
      const delivery = await deliver(
        parseJsonArray<DeliveryChannel>(latest.channels),
        { agentName: latest.name, message, report: parsed?.report ?? error ?? '', status, runId, agentId },
        settings,
        { desktop: options.desktop, webhook: options.webhook }
      );
      if (getRun(runId)) {
        db.prepare('UPDATE scheduled_agent_runs SET delivery = ? WHERE id = ?').run(JSON.stringify(delivery), runId);
        changed(agentId);
      }
    }
  })().catch((caught) => {
    active.delete(runId);
    console.error('[scheduled-agents] run bookkeeping failed:', caught);
  }).finally(() => active.delete(runId));
  active.set(runId, { agentId, controller, done });
  changed(agentId);
  return getRun(runId)!;
}

const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ask the agent to continue a finished run: a new run in the same conversation. */
export function continueRun(runId: string, request: unknown): ScheduledAgentRunRow {
  const parent = getRun(runId);
  if (!parent) throw new ScheduledAgentError('Run not found.', 404);
  if (typeof request !== 'string' || !request.trim()) throw new ScheduledAgentError('Write what the agent should do next.');
  if (request.length > MAX_FOLLOW_UP) throw new ScheduledAgentError(`That request is too long (at most ${MAX_FOLLOW_UP} characters).`);
  if (!parent.copilot_session_id || !CONVERSATION_ID.test(parent.copilot_session_id)) {
    throw new ScheduledAgentError(`This run stopped before ${cliName(parent.cli)} started, so there is no conversation to continue. Use Run now instead.`, 409);
  }
  if (parent.status === 'running') throw new ScheduledAgentError('This run is still working. Wait for it to finish first.', 409);
  const busy = options.conversationBusy?.(parent.copilot_session_id);
  if (busy) throw new ScheduledAgentError(busy, 409);
  return startRun(parent.agent_id, 'manual', { parent, request: request.trim() });
}

/** True while a scheduled run is working in this conversation. */
export function isConversationRunning(copilotSessionId: string): boolean {
  return !!getDb().prepare("SELECT 1 FROM scheduled_agent_runs WHERE status = 'running' AND copilot_session_id = ? LIMIT 1")
    .get(copilotSessionId);
}

export function getRunWithAgent(runId: string): { run: ScheduledAgentRunRow; agent: ScheduledAgentRow } | null {
  const run = getRun(runId);
  const agent = run ? getAgentRow(run.agent_id) : null;
  return run && agent ? { run, agent } : null;
}

export function stopAgentRun(agentId: string): boolean {
  let stopped = false;
  for (const run of active.values()) {
    if (run.agentId === agentId) { run.controller.abort(); stopped = true; }
  }
  return stopped;
}

/**
 * Wake a space agent for messages that reached it on the map: start a run with
 * them as its reason and resolve with the report when it finishes (reject on
 * failure). Aborting the signal stops the run.
 */
export async function runAgentForMessages(agentId: string, prompt: string, note: string, signal: AbortSignal): Promise<string> {
  const run = startRun(agentId, 'manual', undefined, { prompt, note });
  const entry = active.get(run.id);
  const abort = () => entry?.controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  try { await entry?.done; } finally { signal.removeEventListener('abort', abort); }
  const finished = getRun(run.id);
  if (finished?.status === 'succeeded') return finished.output ?? '';
  throw new Error(finished?.error || `The agent run ${finished?.status ?? 'stopped'}.`);
}

/** Start every due agent, up to MAX_PARALLEL_RUNS at once. Returns the started run ids. */
export function tickScheduler(): string[] {
  const now = options.now();
  const due = getDb().prepare(`
    SELECT * FROM scheduled_agents
    WHERE enabled = 1 AND schedule_kind != 'manual' AND next_run_at IS NOT NULL AND next_run_at <= ?
    ORDER BY next_run_at
  `).all(now.toISOString()) as ScheduledAgentRow[];
  const started: string[] = [];
  for (const agent of due) {
    if (isAgentRunning(agent.id)) continue;
    if (active.size >= MAX_PARALLEL_RUNS) break;
    const next = computeNextRun(scheduleOf(agent), now)?.toISOString() ?? null;
    getDb().prepare('UPDATE scheduled_agents SET next_run_at = ? WHERE id = ?').run(next, agent.id);
    try { started.push(startRun(agent.id, 'schedule').id); }
    catch (error) { console.error('[scheduled-agents] Could not start', agent.name, error); }
  }
  return started;
}

export function startScheduler(): void {
  if (timer) return;
  recoverScheduledRuns();
  timer = setInterval(() => {
    try { tickScheduler(); } catch (error) { console.error('[scheduled-agents] tick failed', error); }
  }, TICK_MS);
  timer.unref?.();
  setTimeout(() => { try { tickScheduler(); } catch { /* next tick retries */ } }, 5_000).unref?.();
  process.once('exit', () => { for (const run of active.values()) run.controller.abort(); });
}

export async function waitForScheduledRuns(): Promise<void> {
  await Promise.all([...active.values()].map((run) => run.done));
}

// ---------------------------------------------------------------------------
// API shapes
// ---------------------------------------------------------------------------

function publicAgent(row: ScheduledAgentRow, upcomingCount = 3) {
  const schedule = scheduleOf(row);
  const last = getDb().prepare(
    'SELECT id, status, started_at, finished_at, notify_message FROM scheduled_agent_runs WHERE agent_id = ? ORDER BY started_at DESC LIMIT 1'
  ).get(row.id) ?? null;
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    schedule,
    enabled: row.enabled === 1,
    permissionMode: row.permission_mode,
    model: row.model,
    cwd: row.cwd,
    workFolder: agentWorkFolder(row),
    pluginKeys: parseJsonArray<string>(row.plugin_keys),
    notifyMode: row.notify_mode,
    channels: parseJsonArray<DeliveryChannel>(row.channels),
    avatar: row.avatar ?? null,
    tags: parseJsonArray<string>(row.tags),
    dynamicSchedule: row.dynamic_schedule === 1,
    tabId: row.tab_id ?? null,
    tabName: row.tab_id
      ? (getDb().prepare('SELECT name FROM tabs WHERE id = ?').get(row.tab_id) as { name: string } | undefined)?.name ?? null
      : null,
    position: row.tab_id && row.position_x != null && row.position_y != null ? { x: row.position_x, y: row.position_y } : null,
    /** The hidden session that holds this space agent's links on the map; null for a general agent. */
    identitySessionId: row.tab_id ? identitySessionId(row.id) : null,
    nextRunAt: row.next_run_at,
    nextRunPick: agentPickedNextRun(row),
    upcoming: upcomingRuns(schedule, row.next_run_at, upcomingCount),
    running: isAgentRunning(row.id),
    lastRun: last,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** When the planned next run is the one the agent's last run picked: that run and its reason. */
function agentPickedNextRun(row: ScheduledAgentRow): { runId: string; reason: string | null } | null {
  if (!row.next_run_at || !picksNextRun(row)) return null;
  const run = getDb().prepare(
    'SELECT id, next_run_note FROM scheduled_agent_runs WHERE agent_id = ? AND next_run_pick = ? ORDER BY started_at DESC LIMIT 1'
  ).get(row.id, row.next_run_at) as { id: string; next_run_note: string | null } | undefined;
  return run ? { runId: run.id, reason: run.next_run_note } : null;
}

function publicRun(row: ScheduledAgentRunRow & { agent_name?: string; agent_avatar?: string | null }, full = false) {
  return {
    id: row.id,
    agentId: row.agent_id,
    agentName: row.agent_name,
    agentAvatar: row.agent_avatar ?? null,
    trigger: row.trigger,
    status: row.status,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    notify: row.notify === 1,
    message: row.notify_message,
    read: !!row.read_at,
    error: row.error,
    followUp: row.prompt ?? null,
    wokenBy: row.woken_by ?? null,
    parentRunId: row.parent_run_id ?? null,
    nextRunPick: row.next_run_pick ?? null,
    nextRunNote: row.next_run_note ?? null,
    ...(full ? {
      output: row.output,
      activity: parseJsonArray<string>(row.activity),
      delivery: (() => { try { return JSON.parse(row.delivery || '{}'); } catch { return {}; } })(),
      cli: row.cli,
      copilotSessionId: row.copilot_session_id,
      cwd: row.cwd,
    } : {}),
  };
}

function unreadCount(): number {
  return (getDb().prepare('SELECT COUNT(*) AS c FROM scheduled_agent_runs WHERE notify = 1 AND read_at IS NULL').get() as { c: number }).c;
}

function publicSettings() {
  const settings = getSettings();
  return {
    teamsWebhook: maskUrl(settings.teamsWebhookUrl),
    emailWebhook: maskUrl(settings.emailWebhookUrl),
    desktopSupported: process.platform === 'darwin',
  };
}

export function scheduledAgentsRouter(): Router {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  const handle = (fn: (req: any, res: any) => unknown) => async (req: any, res: any, next: any) => {
    try { await fn(req, res); }
    catch (error) {
      if (error instanceof ScheduledAgentError) res.status(error.status).json({ error: error.message });
      else next(error);
    }
  };

  router.get('/', handle((_req, res) => {
    const rows = getDb().prepare('SELECT * FROM scheduled_agents ORDER BY name COLLATE NOCASE').all() as ScheduledAgentRow[];
    res.json({ agents: rows.map((row) => publicAgent(row)), unread: unreadCount(), settings: publicSettings() });
  }));
  router.get('/unread', handle((_req, res) => res.json({ unread: unreadCount() })));
  router.get('/inbox', handle((req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const rows = getDb().prepare(`
      SELECT r.*, a.name AS agent_name, a.avatar AS agent_avatar FROM scheduled_agent_runs r JOIN scheduled_agents a ON a.id = r.agent_id
      WHERE r.notify = 1 ORDER BY COALESCE(r.finished_at, r.started_at) DESC LIMIT ?
    `).all(limit) as (ScheduledAgentRunRow & { agent_name: string })[];
    res.json({ items: rows.map((row) => publicRun(row)), unread: unreadCount() });
  }));
  router.post('/inbox/read', handle((req, res) => {
    const now = new Date().toISOString();
    const ids = Array.isArray(req.body?.runIds) ? req.body.runIds.filter((id: unknown) => typeof id === 'string') : [];
    if (req.body?.all === true) {
      getDb().prepare('UPDATE scheduled_agent_runs SET read_at = ? WHERE notify = 1 AND read_at IS NULL').run(now);
    } else {
      const mark = getDb().prepare('UPDATE scheduled_agent_runs SET read_at = ? WHERE id = ? AND read_at IS NULL');
      for (const id of ids) mark.run(now, id);
    }
    changed('');
    res.json({ unread: unreadCount() });
  }));
  router.get('/settings', handle((_req, res) => res.json(publicSettings())));
  router.put('/settings', handle((req, res) => {
    saveSettings(req.body);
    res.json(publicSettings());
  }));
  router.post('/settings/test', handle(async (req, res) => {
    const channel = req.body?.channel as DeliveryChannel;
    if (!CHANNELS.includes(channel)) throw new ScheduledAgentError('Unknown channel.');
    const results = await deliver([channel], {
      agentName: 'AI Space test',
      message: 'Scheduled agent notifications are working.',
      report: 'This is a test message from AI Space scheduled agents.',
      status: 'succeeded', runId: 'test', agentId: 'test',
    }, { ...getSettings(), appUrl: options.appUrl }, { desktop: options.desktop, webhook: options.webhook });
    const result = results[channel];
    if (result !== 'sent') throw new ScheduledAgentError(`Test failed: ${result}`, 502);
    res.json({ result });
  }));
  router.get('/runs/:runId', handle((req, res) => {
    const row = getDb().prepare(`
      SELECT r.*, a.name AS agent_name, a.avatar AS agent_avatar FROM scheduled_agent_runs r JOIN scheduled_agents a ON a.id = r.agent_id WHERE r.id = ?
    `).get(String(req.params.runId)) as (ScheduledAgentRunRow & { agent_name: string }) | undefined;
    if (!row) throw new ScheduledAgentError('Run not found.', 404);
    res.json(publicRun(row, true));
  }));
  router.post('/runs/:runId/continue', handle((req, res) => {
    const run = continueRun(String(req.params.runId), req.body?.prompt);
    res.status(202).json(publicRun(run));
  }));
  router.delete('/runs/:runId', handle((req, res) => {
    const row = getRun(String(req.params.runId));
    if (!row) throw new ScheduledAgentError('Run not found.', 404);
    if (row.status === 'running') throw new ScheduledAgentError('Stop the run before deleting it.', 409);
    getDb().prepare('DELETE FROM scheduled_agent_runs WHERE id = ?').run(row.id);
    changed(row.agent_id);
    res.status(204).end();
  }));
  router.post('/', handle((req, res) => {
    const row = createAgent(validateAgentInput(req.body), options.now());
    changed(row.id);
    res.status(201).json(publicAgent(row, 5));
  }));
  router.get('/:id', handle((req, res) => {
    const row = requireAgent(String(req.params.id));
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 30));
    const runs = getDb().prepare('SELECT * FROM scheduled_agent_runs WHERE agent_id = ? ORDER BY started_at DESC LIMIT ?')
      .all(row.id, limit) as ScheduledAgentRunRow[];
    res.json({ ...publicAgent(row, 5), runs: runs.map((run) => publicRun(run)) });
  }));
  router.put('/:id', handle((req, res) => {
    const row = updateAgent(String(req.params.id), validateAgentInput(req.body), options.now());
    changed(row.id);
    res.json(publicAgent(row, 5));
  }));
  router.post('/:id/enabled', handle((req, res) => {
    const row = setAgentEnabled(String(req.params.id), req.body?.enabled === true, options.now());
    changed(row.id);
    res.json(publicAgent(row, 5));
  }));
  router.put('/:id/space', handle((req, res) => {
    const row = setAgentSpace(String(req.params.id), req.body?.tabId ?? null, req.body?.posX, req.body?.posY);
    changed(row.id);
    res.json(publicAgent(row));
  }));
  router.put('/:id/position', handle((req, res) => {
    const row = moveAgentNode(String(req.params.id), req.body?.posX, req.body?.posY);
    changed(row.id);
    res.json(publicAgent(row));
  }));
  router.post('/:id/run', handle((req, res) => {
    const run = startRun(String(req.params.id), 'manual');
    res.status(202).json(publicRun(run));
  }));
  router.post('/:id/stop', handle((req, res) => {
    if (!stopAgentRun(String(req.params.id))) throw new ScheduledAgentError('This agent is not running.', 409);
    res.status(202).json({ stopped: true });
  }));
  router.delete('/:id', handle((req, res) => {
    deleteAgent(String(req.params.id));
    res.status(204).end();
  }));
  return router;
}

export function deleteAgent(id: string): void {
  const row = requireAgent(id);
  stopAgentRun(row.id);
  getDb().prepare('DELETE FROM scheduled_agents WHERE id = ?').run(row.id);
  changed(row.id);
}
