import type { PermissionMode, SessionCli } from '../../types';
import { SESSION_CLI_INFO } from '../sessions/sessionCli';

export type ScheduleKind = 'manual' | 'interval' | 'daily' | 'weekly';
export type NotifyMode = 'when_needed' | 'always' | 'never';
export type DeliveryChannel = 'desktop' | 'teams' | 'email';
export type ScheduledRunStatus = 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface AgentSchedule {
  kind: ScheduleKind;
  intervalMinutes: number | null;
  time: string | null;
  days: number[];
}

export interface ScheduledRunSummary {
  id: string;
  agentId: string;
  agentName?: string;
  agentAvatar?: string | null;
  trigger: 'schedule' | 'manual';
  status: ScheduledRunStatus;
  startedAt: string;
  finishedAt: string | null;
  notify: boolean;
  message: string | null;
  read: boolean;
  error: string | null;
  /** The user's request when this run continues an earlier run. */
  followUp?: string | null;
  /** Set when messages that reached the agent on the map started this run, e.g. "2 messages". */
  wokenBy?: string | null;
  parentRunId?: string | null;
  /** The next run time this run's agent picked, when AI Space used it. */
  nextRunPick?: string | null;
  /** The agent's reason, or why the default schedule was kept. */
  nextRunNote?: string | null;
}

export interface ScheduledRunDetail extends ScheduledRunSummary {
  output: string | null;
  activity: string[];
  delivery: Record<string, string>;
  copilotSessionId: string | null;
  /** The CLI the run used; missing on older runs, which ran Copilot. */
  cli?: SessionCli;
  cwd: string | null;
}

/** The terminal command that continues a run's conversation; null when it has none. */
export function resumeCommand(run: Pick<ScheduledRunDetail, 'copilotSessionId' | 'cli' | 'cwd'>): string | null {
  if (!run.copilotSessionId) return null;
  return `cd ${JSON.stringify(run.cwd ?? '.')} && ${SESSION_CLI_INFO[run.cli ?? 'copilot'].command} --resume ${run.copilotSessionId}`;
}

export interface ScheduledAgent {
  id: string;
  name: string;
  description: string;
  instructions: string;
  schedule: AgentSchedule;
  enabled: boolean;
  permissionMode: PermissionMode;
  model: string | null;
  cwd: string | null;
  workFolder: string;
  pluginKeys: string[];
  notifyMode: NotifyMode;
  channels: DeliveryChannel[];
  avatar: string | null;
  tags: string[];
  /** The agent may pick the time of its next run. */
  dynamicSchedule?: boolean;
  /** The space (project tab) it belongs to; null for a general agent. */
  tabId?: string | null;
  tabName?: string | null;
  /** Where its card sits on the space map, once placed. */
  position?: { x: number; y: number } | null;
  /** The hidden session that holds the links drawn from its card; null for a general agent. */
  identitySessionId?: string | null;
  nextRunAt: string | null;
  /** Set when the planned next run was picked by the agent's last run. */
  nextRunPick?: { runId: string; reason: string | null } | null;
  upcoming: string[];
  running: boolean;
  lastRun: { id: string; status: ScheduledRunStatus; started_at: string; finished_at: string | null; notify_message: string | null } | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledAgentDetail extends ScheduledAgent {
  runs: ScheduledRunSummary[];
}

export interface DeliverySettingsView {
  teamsWebhook: string | null;
  emailWebhook: string | null;
  desktopSupported: boolean;
}

export interface ScheduledAgentsOverview {
  agents: ScheduledAgent[];
  unread: number;
  settings: DeliverySettingsView;
}

export interface ScheduledAgentDraft {
  name: string;
  description: string;
  instructions: string;
  schedule: AgentSchedule;
  enabled: boolean;
  permissionMode: PermissionMode;
  model: string | null;
  cwd: string | null;
  pluginKeys: string[];
  notifyMode: NotifyMode;
  channels: DeliveryChannel[];
  avatar: string | null;
  tags: string[];
  dynamicSchedule: boolean;
  /** Space (project tab) id, or null for a general agent. */
  tabId?: string | null;
}

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
export const WORK_DAYS = [1, 2, 3, 4, 5];

export const UNATTENDED_PERMISSIONS: PermissionMode[] = ['workspace_tools_network', 'workspace_tools', 'assisted', 'full_access'];

export const NOTIFY_OPTIONS: { value: NotifyMode; label: string; hint: string }[] = [
  { value: 'when_needed', label: 'Only when it needs me', hint: 'The agent decides. Quiet runs stay in history.' },
  { value: 'always', label: 'After every run', hint: 'Every finished run lands in the inbox.' },
  { value: 'never', label: 'Never', hint: 'Only failures notify you.' },
];

export const CHANNEL_OPTIONS: { value: DeliveryChannel; label: string }[] = [
  { value: 'desktop', label: 'Mac notification' },
  { value: 'teams', label: 'Teams' },
  { value: 'email', label: 'Email' },
];

export function emptyDraft(): ScheduledAgentDraft {
  return {
    name: '',
    description: '',
    instructions: '',
    schedule: { kind: 'daily', intervalMinutes: null, time: '09:00', days: WORK_DAYS },
    enabled: true,
    permissionMode: 'workspace_tools_network',
    model: null,
    cwd: null,
    pluginKeys: [],
    notifyMode: 'when_needed',
    channels: ['desktop'],
    avatar: null,
    tags: [],
    dynamicSchedule: false,
  };
}

export function draftFromAgent(agent: ScheduledAgent): ScheduledAgentDraft {
  return {
    name: agent.name,
    description: agent.description,
    instructions: agent.instructions,
    schedule: { ...agent.schedule, days: [...agent.schedule.days] },
    enabled: agent.enabled,
    permissionMode: agent.permissionMode,
    model: agent.model,
    cwd: agent.cwd,
    pluginKeys: [...agent.pluginKeys],
    notifyMode: agent.notifyMode,
    channels: [...agent.channels],
    avatar: agent.avatar ?? null,
    tags: [...(agent.tags ?? [])],
    dynamicSchedule: agent.dynamicSchedule ?? false,
    tabId: agent.tabId ?? null,
  };
}

function formatTime(time: string | null): string {
  const [h, m] = (time ?? '09:00').split(':').map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function formatInterval(minutes: number | null): string {
  const value = minutes ?? 60;
  if (value % (60 * 24) === 0) return value === 1440 ? 'day' : `${value / 1440} days`;
  if (value % 60 === 0) return value === 60 ? 'hour' : `${value / 60} hours`;
  return `${value} minutes`;
}

/** Plain-language schedule, e.g. "Every 12 hours" or "Weekdays at 9:00 AM". */
export function scheduleLabel(schedule: AgentSchedule): string {
  switch (schedule.kind) {
    case 'manual':
      return 'Manual only';
    case 'interval':
      return `Every ${formatInterval(schedule.intervalMinutes)}`;
    case 'weekly':
      return `Every ${DAY_NAMES[schedule.days[0] ?? 1]} at ${formatTime(schedule.time)}`;
    case 'daily': {
      const days = [...schedule.days].sort().join(',');
      const prefix = days === ALL_DAYS.join(',')
        ? 'Every day'
        : days === WORK_DAYS.join(',')
          ? 'Weekdays'
          : schedule.days.map((d) => DAY_NAMES[d].slice(0, 3)).join(', ');
      return `${prefix} at ${formatTime(schedule.time)}`;
    }
  }
}

/** "in 3 h", "5 min ago", "just now". */
export function relativeTime(iso: string | null, now = Date.now()): string {
  if (!iso) return '—';
  const diff = new Date(iso).getTime() - now;
  const abs = Math.abs(diff);
  const minutes = Math.round(abs / 60000);
  let amount: string;
  if (minutes < 1) return diff >= 0 ? 'now' : 'just now';
  if (minutes < 60) amount = `${minutes} min`;
  else if (minutes < 60 * 36) amount = `${Math.round(minutes / 60)} h`;
  else amount = `${Math.round(minutes / 1440)} days`;
  return diff >= 0 ? `in ${amount}` : `${amount} ago`;
}

export function dateTimeLabel(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function durationLabel(start: string, end: string | null, now = Date.now()): string {
  const ms = (end ? new Date(end).getTime() : now) - new Date(start).getTime();
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

export interface AgentTemplate {
  id: string;
  title: string;
  summary: string;
  draft: Partial<ScheduledAgentDraft>;
}

export const AGENT_TEMPLATES: AgentTemplate[] = [
  {
    id: 'stale-prs',
    title: 'My stale PRs',
    summary: 'Every weekday morning: PRs I opened that are still waiting.',
    draft: {
      name: 'My stale PRs',
      avatar: 'icon:git-pull-request:violet',
      tags: ['PRs'],
      description: 'Reminds me about pull requests I opened that are still waiting for review.',
      schedule: { kind: 'daily', intervalMinutes: null, time: '09:00', days: WORK_DAYS },
      notifyMode: 'when_needed',
      instructions: [
        'Find the pull requests I created that are still open.',
        '',
        '- Azure DevOps: use the azure-devops tools to list active PRs created by me in my organization (all repos I use).',
        '- GitHub: run `gh search prs --author @me --state open --json url,title,repository,updatedAt,reviewDecision`.',
        '',
        'A PR is **stale** when nobody approved it and it had no new votes, comments or pushes for 2 working days.',
        '',
        'For each stale PR list: title with link, repo, age in days, reviewers who have not voted yet.',
        'Compare with your previous run and mark PRs that are newly stale.',
        'Notify me only when at least one PR is stale.',
      ].join('\n'),
    },
  },
  {
    id: 'team-prs',
    title: 'Team PRs waiting for me',
    summary: 'Daily: PRs from my team that need my review.',
    draft: {
      name: 'Team PRs waiting for me',
      avatar: 'icon:users:emerald',
      tags: ['PRs', 'Team'],
      description: 'PRs across our repos where I am a reviewer and have not voted.',
      schedule: { kind: 'daily', intervalMinutes: null, time: '10:00', days: WORK_DAYS },
      notifyMode: 'when_needed',
      instructions: [
        'List open pull requests where I am a required or optional reviewer and I have not voted yet.',
        '',
        'Repos to check (edit this list):',
        '- GitHub `my-org/my-repo`',
        '- Azure DevOps `my-org` / `My Project` / `my-repo`',
        '',
        'Group them by repo. For each PR show title with link, author, age, and how many approvals it still needs.',
        'Put the oldest first. Notify me when at least one PR waits for me more than 1 day.',
      ].join('\n'),
    },
  },
  {
    id: 'flight-check',
    title: 'Flight release check',
    summary: 'Every 12 hours: is it time to move the feature to the next ring?',
    draft: {
      name: 'Flight release check',
      avatar: 'icon:plane:sky',
      tags: ['Release'],
      description: 'Keeps a flight on its release plan and tells me when to move it to the next environment.',
      schedule: { kind: 'interval', intervalMinutes: 720, time: null, days: ALL_DAYS },
      dynamicSchedule: true,
      notifyMode: 'when_needed',
      instructions: [
        'Flight tracker task: <paste the work item or issue link here>',
        '',
        '1. Read the tracker task: description, release plan, dates, comments and linked items.',
        '2. Work out which environment (ring) the flight should be in now and which one comes next, with the planned date.',
        '3. Work out where the flight is today (from the task state, latest comments, or linked rollout requests).',
        '4. Decide if I need to move the flight to the next environment within the next 24 hours to stay on plan, or if it is already late.',
        '',
        'Report: flight name, current environment, next environment, planned date, and a clear yes/no on "move to the next ring now".',
        'If yes, include exactly what to change or request.',
        'Notify me only when I need to act or the plan is at risk.',
      ].join('\n'),
    },
  },
];

export function applyTemplate(template: AgentTemplate): ScheduledAgentDraft {
  const base = emptyDraft();
  return { ...base, ...template.draft, schedule: { ...base.schedule, ...template.draft.schedule } };
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

export const MAX_TAGS = 8;
export const MAX_TAG_LENGTH = 24;
export const NO_TAG = 'No tag';

/** Same rules as the server: trimmed, single-spaced, de-duplicated ignoring case. */
export function normalizeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of tags) {
    const tag = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_TAG_LENGTH);
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    result.push(tag);
  }
  return result.slice(0, MAX_TAGS);
}

/** Every tag in use, with how many agents carry it, sorted by name. */
export function tagCounts(agents: readonly Pick<ScheduledAgent, 'tags'>[]): { tag: string; count: number }[] {
  const counts = new Map<string, { tag: string; count: number }>();
  for (const agent of agents) {
    for (const tag of agent.tags ?? []) {
      const key = tag.toLowerCase();
      const entry = counts.get(key) ?? { tag, count: 0 };
      entry.count += 1;
      counts.set(key, entry);
    }
  }
  return [...counts.values()].sort((a, b) => a.tag.localeCompare(b.tag, undefined, { sensitivity: 'base' }));
}

/** Agents that carry at least one of the selected tags (all agents when nothing is selected). */
export function filterByTags<T extends Pick<ScheduledAgent, 'tags'>>(agents: readonly T[], selected: readonly string[]): T[] {
  if (!selected.length) return [...agents];
  const wanted = new Set(selected.map((tag) => tag.toLowerCase()));
  return agents.filter((agent) => (agent.tags ?? []).some((tag) => wanted.has(tag.toLowerCase())));
}

/** One group per tag (an agent with two tags shows in both), plus "No tag" last. */
export function groupByTag<T extends Pick<ScheduledAgent, 'tags'>>(agents: readonly T[]): { tag: string; agents: T[] }[] {
  const groups = tagCounts(agents).map(({ tag }) => ({
    tag,
    agents: agents.filter((agent) => (agent.tags ?? []).some((t) => t.toLowerCase() === tag.toLowerCase())),
  }));
  const untagged = agents.filter((agent) => !(agent.tags ?? []).length);
  if (untagged.length) groups.push({ tag: NO_TAG, agents: untagged });
  return groups;
}
