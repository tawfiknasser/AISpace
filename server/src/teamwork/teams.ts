import { Router, type Request, type Response, type NextFunction } from 'express';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { createSession, getAllSessions, getSession, modelSettingsError, setSessionAllowedDirs, updateSession, type PermissionMode, type SessionWithAgents } from '../nodes/sessions/sessions';
import { createTab, getTab, type TabWithCounts } from '../projects/tabs';
import { getAllContainers } from '../relationships/containers';
import { getWorkspaceDir } from '../nodes/sessions/session-workspace';
import { getMachine, setSessionMachine } from '../machines/machines';
import { HubError, MAX_INSTRUCTIONS, MAX_ROLE, MAX_TEAMMATES, addMember, createHub, getHub, listHubs, postToHub, updateHub, type HubView } from './hubs';
import { findFreeSpot } from '../projects/map-space';
import { sessionCli, type SessionCli } from '../cli/session-cli';

/**
 * Agent teams, modeled on Claude Code agent teams: one lead session and a few
 * teammate sessions on the current project tab (or a new one), sharing a task board and a
 * team chat (a message hub with team rules). The lead splits the goal into
 * tasks and assigns them; teammates may need plan approval, a quality check
 * runs before a task counts as done, and the lead shuts teammates down
 * before it ends the team.
 */

export interface TeamHooks {
  /** Make the session's workspace and tell browsers about it. */
  sessionCreated: (session: SessionWithAgents) => void;
  tabCreated: (tab: TabWithCounts) => void;
}

const TEAM_MODES: PermissionMode[] = ['assisted', 'workspace_tools', 'workspace_tools_network', 'full_access'];
export const TEAM_DEFAULT_MODE: PermissionMode = 'workspace_tools_network';
const CHECK_TIMEOUT_MS = 10 * 60_000;
const CHECK_OUTPUT_CHARS = 4000;

let hooks: TeamHooks | null = null;

export function configureTeams(config: TeamHooks): void { hooks = config; }

function text(value: unknown, label: string, max: number, required = true): string {
  if (value === undefined || value === null || value === '') {
    if (required) throw new HubError(`${label} is required.`);
    return '';
  }
  if (typeof value !== 'string') throw new HubError(`${label} must be text.`);
  const trimmed = value.trim();
  if (required && !trimmed) throw new HubError(`${label} is required.`);
  if (trimmed.length > max) throw new HubError(`${label} can be at most ${max} characters.`, 413);
  return trimmed;
}

function projectFolder(value: unknown, remote = false): string | null {
  const folder = text(value, 'Project folder', 1000, false);
  if (!folder) return null;
  // A folder on another machine can't be checked from here.
  if (remote) {
    if (!folder.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(folder)) throw new HubError('The project folder on that machine must be a full path, like /workspaces/my-repo.');
    return folder;
  }
  const resolved = path.resolve(folder.replace(/^~(?=$|\/)/, process.env.HOME ?? '~'));
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) throw new HubError(`The folder "${folder}" does not exist.`);
  return resolved;
}

interface ModelChoice { model: string | null; effort: string | null }

/** A model and reasoning effort from the form; empty means the CLI's default. */
function modelChoice(model: unknown, effort: unknown, label: string): ModelChoice {
  const error = modelSettingsError(model, effort);
  if (error) throw new HubError(`${label}: ${error}`);
  return { model: typeof model === 'string' && model.trim() ? model.trim() : null, effort: typeof effort === 'string' && effort ? effort : null };
}

function newSession(
  name: string, tabId: string, posX: number, posY: number, mode: PermissionMode, folder: string | null,
  choice?: ModelChoice, machineId: string | null = null, cli?: SessionCli,
): SessionWithAgents {
  const session = createSession({
    name, posX, posY, tabId, permissionMode: mode, noAskUser: true,
    // Claude Code runs on this computer only, so a member on another machine runs Copilot.
    cli: machineId ? 'copilot' : cli,
  });
  // On another machine the folder is that machine's; each run there is given access to it.
  if (machineId) setSessionMachine(session.id, machineId, mode);
  else if (folder) setSessionAllowedDirs(session.id, [folder]);
  if (choice?.model || choice?.effort) updateSession(session.id, { model: choice.model, reasoning_effort: choice.effort });
  const current = getSession(session.id) ?? session;
  hooks?.sessionCreated(current);
  return current;
}

export interface TeamInput {
  name?: unknown; goal?: unknown; projectDir?: unknown;
  lead?: { name?: unknown; role?: unknown; instructions?: unknown; model?: unknown };
  /** Each: { name, role, instructions?, model? }. Instructions are read only by that member. */
  teammates?: unknown;
  /** Model and reasoning effort for every member; a member's own model wins. Empty means the CLI's default. */
  model?: unknown; reasoningEffort?: unknown;
  requirePlanApproval?: unknown; checkCommand?: unknown; permissionMode?: unknown; start?: unknown;
  /** Put the team on this tab; without it the team gets a new tab. */
  tabId?: unknown;
  /** Run every member on this machine (for example a GitHub codespace); empty means this computer. */
  machineId?: unknown;
}

const SESSION_W = 220;
const SESSION_H = 120;
const HUB_W = 230;
const HUB_H = 80;
const GAP = 160;

/** Where the team's hub goes: right of everything already on the tab, so nothing overlaps. */
function freeSpot(tabId: string, teammates: number): { x: number; y: number } {
  const boxes = [
    ...getAllSessions().filter((s) => s.tab_id === tabId)
      .map((s) => ({ left: s.position_x, top: s.position_y, right: s.position_x + SESSION_W, bottom: s.position_y + SESSION_H })),
    ...listHubs().filter((h) => h.tab_id === tabId)
      .map((h) => ({ left: h.position_x, top: h.position_y, right: h.position_x + HUB_W, bottom: h.position_y + HUB_H })),
    ...getAllContainers().filter((c) => c.tab_id === tabId)
      .map((c) => ({ left: c.position_x, top: c.position_y, right: c.position_x + c.width, bottom: c.position_y + c.height })),
  ];
  if (boxes.length === 0) return { x: 0, y: 0 };
  const right = Math.max(...boxes.map((b) => b.right));
  const middle = (Math.min(...boxes.map((b) => b.top)) + Math.max(...boxes.map((b) => b.bottom))) / 2;
  const halfRow = ((teammates - 1) * 340) / 2;
  const snap = (value: number) => Math.round(value / 20) * 20;
  return { x: snap(right + GAP + 140 + halfRow), y: snap(middle) };
}

/** A name nobody on the tab uses yet ("Lead", then "Lead 2", ...). */
function uniqueNames(tabId: string, wanted: string[]): string[] {
  const taken = new Set(getAllSessions().filter((s) => s.tab_id === tabId).map((s) => s.name.toLowerCase()));
  return wanted.map((name) => {
    let candidate = name;
    for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${name} ${n}`;
    taken.add(candidate.toLowerCase());
    return candidate;
  });
}

/** The user makes a team: the lead, the teammates and the team hub, on the given tab or a new one. */
export function createTeam(input: TeamInput): { tab: TabWithCounts; hub: HubView; lead: string; teammates: string[] } {
  const name = text(input.name, 'Team name', 120);
  const goal = text(input.goal, 'Goal', 4000);
  if (input.machineId !== undefined && input.machineId !== null && input.machineId !== '' && typeof input.machineId !== 'string') {
    throw new HubError('machineId must be a machine id.');
  }
  const machine = typeof input.machineId === 'string' && input.machineId ? getMachine(input.machineId) : null;
  if (typeof input.machineId === 'string' && input.machineId && !machine) throw new HubError('That machine does not exist.', 404);
  const machineId = machine?.id ?? null;
  // A codespace team works in the codespace's checkout unless told otherwise.
  const folder = projectFolder(input.projectDir, !!machine) ?? machine?.codespace?.repoPath ?? null;
  const leadName = text(input.lead?.name, 'Lead name', 120, false) || 'Lead';
  const leadRole = text(input.lead?.role, 'Lead role', MAX_ROLE, false) || 'Team lead: splits the goal into tasks, assigns them, reviews and wraps up.';
  const leadInstructions = text(input.lead?.instructions, 'Lead instructions', MAX_INSTRUCTIONS, false);
  if (input.teammates !== undefined && !Array.isArray(input.teammates)) throw new HubError('teammates must be a list.');
  const raw = (input.teammates ?? []) as Array<{ name?: unknown; role?: unknown; instructions?: unknown; model?: unknown }>;
  if (raw.length < 1 || raw.length > MAX_TEAMMATES) throw new HubError(`A team needs 1 to ${MAX_TEAMMATES} teammates.`);
  const teammates = raw.map((t, i) => ({
    name: text(t?.name, `Teammate ${i + 1} name`, 120),
    role: text(t?.role, `Teammate ${i + 1} role`, MAX_ROLE),
    instructions: text(t?.instructions, `Teammate ${i + 1} instructions`, MAX_INSTRUCTIONS, false),
    model: modelChoice(t?.model, undefined, `Teammate ${i + 1} model`).model,
  }));
  const team = modelChoice(input.model, input.reasoningEffort, 'Team model');
  const leadModel = modelChoice(input.lead?.model, undefined, 'Lead model').model;
  const choiceFor = (own: string | null): ModelChoice => ({ model: own ?? team.model, effort: team.effort });
  const names = [leadName, ...teammates.map((t) => t.name)].map((n) => n.toLowerCase());
  if (new Set(names).size !== names.length) throw new HubError('Every team member needs a different name.');
  const mode = (input.permissionMode ?? TEAM_DEFAULT_MODE) as PermissionMode;
  if (!TEAM_MODES.includes(mode)) {
    throw new HubError('Team sessions must run without asking (assisted, workspace_tools, workspace_tools_network or full_access), so they can be woken.');
  }
  if (input.requirePlanApproval !== undefined && typeof input.requirePlanApproval !== 'boolean') throw new HubError('requirePlanApproval must be true or false.');
  const checkCommand = text(input.checkCommand, 'Check command', 1000, false) || null;
  if (checkCommand && machine && !machine.codespace) {
    throw new HubError('The quality check runs on this computer or in a codespace, not on another machine. Leave it empty for this team.');
  }
  const start = input.start === undefined ? true : input.start === true;

  let tab: TabWithCounts;
  if (input.tabId !== undefined && input.tabId !== null) {
    const existing = typeof input.tabId === 'string' ? getTab(input.tabId) : null;
    if (!existing) throw new HubError('That project tab does not exist.', 404);
    tab = existing;
  } else {
    tab = createTab(name);
    hooks?.tabCreated(tab);
  }
  const [leadLabel, ...mateLabels] = uniqueNames(tab.id, [leadName, ...teammates.map((t) => t.name)]);
  const at = freeSpot(tab.id, teammates.length);
  const spacing = 340;
  const rowWidth = (teammates.length - 1) * spacing;
  const lead = newSession(leadLabel, tab.id, at.x - 140, at.y - 360, mode, folder, choiceFor(leadModel), machineId);
  const hub = createHub({
    name, goal, tabId: tab.id, posX: at.x - 110, posY: at.y - 60,
    team: { requirePlan: input.requirePlanApproval === true, checkCommand, projectDir: folder },
  });
  addMember(hub.id, lead.id, leadRole, leadInstructions);
  updateHub(hub.id, { leadSessionId: lead.id });
  const teammateIds = teammates.map((t, i) => {
    const session = newSession(mateLabels[i], tab.id, at.x - 140 - rowWidth / 2 + i * spacing, at.y + 240, mode, folder, choiceFor(t.model), machineId);
    addMember(hub.id, session.id, t.role, t.instructions);
    return session.id;
  });
  if (start) kickoff(hub.id, lead.id);
  return { tab: getTab(tab.id) ?? tab, hub: getHub(hub.id), lead: lead.id, teammates: teammateIds };
}

/** The user's first message, to the lead only. Teammates wake when the lead assigns them work. */
export function kickoff(hubId: string, leadId: string): void {
  const hub = getHub(hubId);
  const team = hub.members.filter((m) => m.session_id !== leadId);
  postToHub(hubId, null, {
    to: [leadId],
    body: [
      `You lead the agent team "${hub.name}".`,
      `Goal: ${hub.goal}`,
      hub.project_dir ? `Project folder: ${hub.project_dir}` : '',
      ...whereTheTeamRuns(leadId),
      `Teammates: ${team.map((m) => `"${m.name}" (${m.session_id}) — ${m.role}`).join('; ')}.`,
      'Start now: split the goal into a few clear tasks on the team board and assign each one to the teammate whose role fits ' +
        '(assigning wakes them). Use dependsOn for order and areas for the files each task touches, so nobody clashes. ' +
        'Then wait: you are told when teammates finish, submit plans, or all go idle. Coordinate; do not do their work yourself.',
    ].filter(Boolean).join('\n'),
  });
}

function whereTheTeamRuns(leadId: string): string[] {
  const machineId = getSession(leadId)?.machine_id;
  const machine = machineId ? getMachine(machineId) : null;
  if (!machine) return [];
  if (!machine.codespace) return [`The whole team runs on the machine "${machine.name}".`];
  const cs = machine.codespace;
  return [
    `The whole team runs in the GitHub codespace "${cs.name}"${cs.repository ? ` (${cs.repository})` : ''}, sharing one checkout at ${cs.repoPath}.`,
    'Give each teammate separate files (areas) so they do not edit the same file at once. ' +
      'When the goal is done, commit the work on a new branch, push it and tell the user the branch name; do not push to the main branch.',
  ];
}

/** A teammate added later: same project, permissions and folder as the lead; the user may pick its model. */
export function spawnTeammateSession(hub: { tabId: string | null; projectDir: string | null; posX: number; posY: number; leadSessionId: string }, name: string, model?: unknown): string {
  const lead = getSession(hub.leadSessionId);
  if (!lead || !hub.tabId) throw new HubError('The team has no project or lead.', 409);
  const mode = TEAM_MODES.includes(lead.permission_mode) ? lead.permission_mode : TEAM_DEFAULT_MODE;
  // A teammate the lead adds works like the lead: same CLI, permissions, model, effort and machine.
  const machineId = lead.machine_id && getMachine(lead.machine_id) ? lead.machine_id : null;
  const own = modelChoice(model, undefined, 'Model').model;
  // The suggested spot under the group chat may already hold a card; move to the nearest free one.
  const spot = findFreeSpot({ tabId: hub.tabId, near: { x: hub.posX, y: hub.posY } }) ?? { posX: hub.posX, posY: hub.posY };
  return newSession(name, hub.tabId, spot.posX, spot.posY, mode, hub.projectDir, { model: own ?? lead.model ?? null, effort: lead.reasoning_effort ?? null }, machineId, sessionCli(lead)).id;
}

/** Run the team's quality check. Output is trimmed to the end, where errors usually are. */
export function runCheckCommand(command: string, cwd: string | null, sessionId: string): Promise<{ ok: boolean; output: string }> {
  const dir = cwd && fs.existsSync(cwd) ? cwd : getWorkspaceDir(sessionId);
  return new Promise((resolve) => {
    let output = '';
    let settled = false;
    const { CLI_MANAGER_CAPABILITY_TOKEN: _capability, ...env } = process.env;
    const child = spawn('/bin/sh', ['-c', command], { cwd: dir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const keep = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-CHECK_OUTPUT_CHARS * 4); };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    const finish = (ok: boolean, note = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, output: `${output}${note}`.slice(-CHECK_OUTPUT_CHARS) });
    };
    const timer = setTimeout(() => {
      try { process.kill(-child.pid!, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      finish(false, `\n(The check took longer than ${CHECK_TIMEOUT_MS / 60_000} minutes and was stopped.)`);
    }, CHECK_TIMEOUT_MS);
    child.on('error', (error) => finish(false, `\n${error.message}`));
    child.on('close', (code) => finish(code === 0, code === 0 ? '' : `\n(exit code ${code})`));
  });
}

function handle(fn: (req: Request, res: Response) => unknown) {
  return (req: Request, res: Response, next: NextFunction) => {
    try { fn(req, res); } catch (error) {
      if (error instanceof HubError) res.status(error.status).json({ error: error.message });
      else next(error);
    }
  };
}

/** Browser route: the user makes teams. Agents cannot, so teams do not nest. */
export function teamsRouter() {
  const router = Router();
  router.get('/defaults', (_req, res) => res.json({ permissionMode: TEAM_DEFAULT_MODE, maxTeammates: MAX_TEAMMATES }));
  router.post('/', handle((req, res) => {
    res.status(201).json(createTeam(req.body ?? {}));
  }));
  return router;
}
