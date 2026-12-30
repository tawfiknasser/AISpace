import type { CodespaceView } from './codespaces';
import { CLAUDE_REMOTE_UNSUPPORTED } from '../cli/cli-support';
import express, { type Request, type Response, type NextFunction } from 'express';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import { EventEmitter } from 'events';
import { PassThrough, type Readable } from 'stream';
import { spawn, type ChildProcessByStdio } from 'child_process';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { getDb } from '../db/db';
import { getWorkspaceDir } from '../nodes/sessions/session-workspace';
import { isAgentAuthenticatedRoute, LOCAL_CAPABILITY_HEADER } from '../system/local-security';
import { parseRemoteHistoryUpload, saveRemoteHistory } from '../cli/remote-history';
import { getCopilotSession } from '../cli/copilot-store';
import type { SessionCli } from '../cli/session-cli';

/**
 * Remote machines run a session's background work (flows, cognition runs,
 * message wake-ups) through a small runner script. The runner dials in over
 * a private Dev Tunnel to a separate gateway port, so the main AI Space port
 * (which trusts loopback callers) is never exposed through the tunnel.
 */

export const RUNNER_VERSION = 4;
/** The first runner version that can open a Copilot terminal window. */
const TERMINAL_RUNNER_VERSION = 2;
const TERMINAL_OPEN_TIMEOUT_MS = 45_000;
export const WORKSPACE_PLACEHOLDER = '{{AI_SPACE_WORKSPACE}}';
export const API_PLACEHOLDER = '{{AI_SPACE_API}}';
const ONLINE_WINDOW_MS = 60_000;
const CLAIM_TIMEOUT_MS = 2 * 60_000;
const SILENCE_TIMEOUT_MS = 10 * 60_000;
const MAX_WAIT_SECONDS = 30;
const MAX_BUNDLE_BYTES = 20 * 1024 * 1024;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_NAME = 80;

export interface MachineInfo {
  hostname?: string;
  platform?: string;
  arch?: string;
  release?: string;
  node?: string;
  copilot?: string;
  workDir?: string;
  runnerVersion?: number;
  apiPort?: number;
}

interface MachineRow {
  id: string;
  name: string;
  token_hash: string;
  info: string;
  last_seen_at: string | null;
  created_at: string;
}

export interface PublicMachine {
  id: string;
  name: string;
  online: boolean;
  last_seen_at: string | null;
  created_at: string;
  info: MachineInfo;
  running: number;
  queued: number;
  sessions: number;
  /** Sessions with a Copilot terminal open on this machine right now. */
  terminals: string[];
  /** Set when the machine is a GitHub codespace that AI Space connects itself. */
  codespace: CodespaceView | null;
}

export class MachineError extends Error {
  constructor(message: string, readonly status = 400, readonly code?: string) { super(message); }
}

/** The runner marks errors meaning "this machine cannot show any window". */
const NO_DESKTOP = '[no-desktop]';

export type CopilotChild = ChildProcessByStdio<null, Readable, Readable>;

interface BundleFile { path: string; content: string }

interface RemoteJob {
  id: string;
  kind: 'run' | 'terminal';
  /** Window title for terminal jobs. */
  title?: string;
  /** Terminal jobs: the window is open on the machine. */
  opened: boolean;
  errorText: string;
  machineId: string;
  sessionId: string;
  args: string[];
  files: BundleFile[];
  createdAt: number;
  /** How long the run may wait for the machine to pick it up. */
  claimTimeoutMs: number;
  claimedAt: number | null;
  lastContactAt: number;
  cancelRequested: boolean;
  cancelSent: boolean;
  seq: number;
  child: RemoteChild;
  onOpened?: () => void;
}

interface Hooks {
  onChange: () => void;
  /** A run on a machine started a new Copilot conversation for this session. */
  bindCopilotSession: (sessionId: string, copilotSessionId: string) => void;
  connectToken: () => string | null;
  localApiPort: () => number;
  /** The codespace behind a machine, if it is one. */
  codespace: (machineId: string) => CodespaceView | null;
  /** Work arrived for an offline machine. True when the machine is being started and the work should wait. */
  wakeMachine: (machineId: string) => boolean;
  /** How long work for a machine that is being started may wait. */
  wakeClaimTimeoutMs: number;
  /** Folders on the machine a session's runs may use (for example its team's project folder). */
  sessionFolders: (sessionId: string) => string[];
}

const jobs = new Map<string, RemoteJob>();
const waiters = new Map<string, Set<() => void>>();
const lastContact = new Map<string, number>();
const lastSeenWrite = new Map<string, number>();
const tokenSent = new Map<string, string>();
/** Runs that ended here but may still run on the machine. */
const pendingCancels = new Map<string, Set<string>>();
let hooks: Hooks = {
  onChange: () => {},
  bindCopilotSession: (sessionId, copilotSessionId) => {
    getDb().prepare('UPDATE sessions SET copilot_session_id = ? WHERE id = ?').run(copilotSessionId, sessionId);
  },
  connectToken: () => null,
  localApiPort: () => Number(process.env.PORT) || 3001,
  codespace: () => null,
  wakeMachine: () => false,
  sessionFolders: () => [],
  wakeClaimTimeoutMs: CLAIM_TIMEOUT_MS,
};
let sweepTimer: ReturnType<typeof setInterval> | null = null;

export function configureMachines(config: Partial<Hooks>): void {
  hooks = { ...hooks, ...config };
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = setInterval(sweepJobs, 5_000);
  sweepTimer.unref?.();
}

function nowIso(): string {
  return new Date().toISOString();
}

function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

function parseInfo(value: string): MachineInfo {
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function machineName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new MachineError('name is required.');
  const name = value.trim().replace(/\s+/g, ' ');
  if (name.length > MAX_NAME) throw new MachineError(`name must be at most ${MAX_NAME} characters.`);
  return name;
}

export function isMachineOnline(machineId: string): boolean {
  if (waiters.get(machineId)?.size) return true;
  const seen = lastContact.get(machineId);
  return !!seen && Date.now() - seen < ONLINE_WINDOW_MS;
}

function toPublic(row: MachineRow): PublicMachine {
  let running = 0;
  let queued = 0;
  const terminals: string[] = [];
  for (const job of jobs.values()) {
    if (job.machineId !== row.id) continue;
    if (job.kind === 'terminal') {
      if (job.opened) terminals.push(job.sessionId);
      continue;
    }
    if (job.claimedAt) running++;
    else queued++;
  }
  const sessions = (getDb().prepare('SELECT COUNT(*) AS n FROM sessions WHERE machine_id = ?').get(row.id) as { n: number }).n;
  const seen = lastContact.get(row.id);
  return {
    id: row.id,
    name: row.name,
    online: isMachineOnline(row.id),
    last_seen_at: seen ? new Date(seen).toISOString() : row.last_seen_at,
    created_at: row.created_at,
    info: parseInfo(row.info),
    running,
    queued,
    sessions,
    terminals,
    codespace: hooks.codespace(row.id),
  };
}

export function listMachines(): PublicMachine[] {
  const rows = getDb().prepare('SELECT * FROM machines ORDER BY created_at').all() as MachineRow[];
  return rows.map(toPublic);
}

export function getMachine(id: string): PublicMachine | null {
  const row = getDb().prepare('SELECT * FROM machines WHERE id = ?').get(id) as MachineRow | undefined;
  return row ? toPublic(row) : null;
}

export function createMachine(name: unknown): { machine: PublicMachine; secret: string } {
  const id = randomUUID();
  const secret = randomBytes(32).toString('base64url');
  getDb().prepare('INSERT INTO machines (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)')
    .run(id, machineName(name), hashSecret(secret), nowIso());
  hooks.onChange();
  return { machine: getMachine(id)!, secret };
}

/** Issues a new secret; the old pairing command stops working. */
export function resetMachineSecret(id: string): { machine: PublicMachine; secret: string } {
  if (!getMachine(id)) throw new MachineError('Machine not found.', 404);
  const secret = randomBytes(32).toString('base64url');
  getDb().prepare('UPDATE machines SET token_hash = ? WHERE id = ?').run(hashSecret(secret), id);
  tokenSent.delete(id);
  wake(id);
  return { machine: getMachine(id)!, secret };
}

export function renameMachine(id: string, name: unknown): PublicMachine {
  const result = getDb().prepare('UPDATE machines SET name = ? WHERE id = ?').run(machineName(name), id);
  if (result.changes === 0) throw new MachineError('Machine not found.', 404);
  hooks.onChange();
  return getMachine(id)!;
}

/** Deletes a machine; its sessions go back to running on this computer. */
export function deleteMachine(id: string): string[] {
  const db = getDb();
  const sessionIds = (db.prepare('SELECT id FROM sessions WHERE machine_id = ?').all(id) as { id: string }[]).map((row) => row.id);
  const result = db.transaction(() => {
    db.prepare('UPDATE sessions SET machine_id = NULL WHERE machine_id = ?').run(id);
    return db.prepare('DELETE FROM machines WHERE id = ?').run(id);
  })();
  if (result.changes === 0) throw new MachineError('Machine not found.', 404);
  for (const job of [...jobs.values()]) {
    if (job.machineId === id) failJob(job, 'The machine was removed from AI Space.');
  }
  for (const resolve of waiters.get(id) ?? []) resolve();
  waiters.delete(id);
  pendingCancels.delete(id);
  lastContact.delete(id);
  tokenSent.delete(id);
  hooks.onChange();
  return sessionIds;
}

export const REMOTE_NEEDS_UNATTENDED =
  'A session on another machine runs unattended, so it cannot use "Confirm sensitive actions". ' +
  'Choose another permission level first.';

/** `permissionMode` overrides the saved one when both change together. */
export function setSessionMachine(sessionId: string, machineId: string | null, permissionMode?: string): void {
  if (machineId !== null && !getMachine(machineId)) throw new MachineError('Machine not found.', 404);
  if (machineId !== null) {
    const row = getDb().prepare('SELECT permission_mode, cli FROM sessions WHERE id = ?').get(sessionId) as { permission_mode: string; cli: string } | undefined;
    if (row?.cli === 'claude') throw new MachineError(CLAUDE_REMOTE_UNSUPPORTED, 400);
    if ((permissionMode ?? row?.permission_mode) === 'ask') throw new MachineError(REMOTE_NEEDS_UNATTENDED, 400);
  }
  const result = getDb().prepare('UPDATE sessions SET machine_id = ? WHERE id = ?').run(machineId, sessionId);
  if (result.changes === 0) throw new MachineError('Session not found.', 404);
  hooks.onChange();
}

export function sessionMachineId(sessionId: string | null | undefined): string | null {
  if (!sessionId) return null;
  const row = getDb().prepare('SELECT machine_id FROM sessions WHERE id = ?').get(sessionId) as { machine_id: string | null } | undefined;
  return row?.machine_id ?? null;
}

export function hasRemoteJob(sessionId: string): boolean {
  for (const job of jobs.values()) if (job.sessionId === sessionId) return true;
  return false;
}

/** A Copilot terminal for this session is open (or opening) on its machine. */
export function hasRemoteTerminal(sessionId: string): boolean {
  for (const job of jobs.values()) if (job.sessionId === sessionId && job.kind === 'terminal') return true;
  return false;
}

function authenticate(req: Request): MachineRow | null {
  const header = req.get('Authorization') ?? '';
  const match = /^Bearer\s+([A-Za-z0-9_-]{20,200})$/.exec(header.trim());
  if (!match) return null;
  const hash = hashSecret(match[1]);
  const row = getDb().prepare('SELECT * FROM machines WHERE token_hash = ?').get(hash) as MachineRow | undefined;
  if (!row) return null;
  const a = Buffer.from(row.token_hash);
  const b = Buffer.from(hash);
  return a.length === b.length && timingSafeEqual(a, b) ? row : null;
}

/** The connection to the machine was closed here, so it is offline now rather than in a minute. */
export function markMachineOffline(machineId: string): void {
  const wasOnline = isMachineOnline(machineId);
  lastContact.delete(machineId);
  for (const resolve of waiters.get(machineId) ?? []) resolve();
  waiters.delete(machineId);
  if (wasOnline) hooks.onChange();
}

function touch(machineId: string): void {
  const timestamp = Date.now();
  const wasOnline = isMachineOnline(machineId);
  lastContact.set(machineId, timestamp);
  if (timestamp - (lastSeenWrite.get(machineId) ?? 0) > 30_000) {
    lastSeenWrite.set(machineId, timestamp);
    getDb().prepare('UPDATE machines SET last_seen_at = ? WHERE id = ?').run(new Date(timestamp).toISOString(), machineId);
  }
  if (!wasOnline) hooks.onChange();
}

function wake(machineId: string): void {
  const set = waiters.get(machineId);
  if (!set) return;
  waiters.delete(machineId);
  for (const resolve of set) resolve();
}

// ---------------------------------------------------------------------------
// Remote child process
// ---------------------------------------------------------------------------

/** Looks enough like a spawned Copilot process for the existing callers. */
class RemoteChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin = null;
  readonly pid = undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  private done = false;

  constructor(private readonly onKill: (signal: NodeJS.Signals) => void) {
    super();
  }

  kill(signal: NodeJS.Signals | number = 'SIGTERM'): boolean {
    if (this.done) return false;
    this.onKill(typeof signal === 'number' ? 'SIGKILL' : signal);
    return true;
  }

  finish(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.done) return;
    this.done = true;
    this.exitCode = code;
    this.signalCode = signal;
    let pending = 2;
    let emitted = false;
    const emitClose = () => {
      if (emitted) return;
      emitted = true;
      this.emit('exit', code, signal);
      this.emit('close', code, signal);
    };
    const ended = () => { if (--pending === 0) setImmediate(emitClose); };
    this.stdout.once('end', ended);
    this.stderr.once('end', ended);
    this.stdout.end();
    this.stderr.end();
    setTimeout(emitClose, 1_000).unref?.();
  }
}

function finishJob(job: RemoteJob, code: number | null, signal: NodeJS.Signals | null): void {
  if (!jobs.delete(job.id)) return;
  if (job.claimedAt && job.cancelRequested && !job.cancelSent) {
    const set = pendingCancels.get(job.machineId) ?? new Set();
    set.add(job.id);
    pendingCancels.set(job.machineId, set);
    wake(job.machineId);
  }
  job.child.finish(code, signal);
  hooks.onChange();
}

function failJob(job: RemoteJob, message: string): void {
  if (!jobs.has(job.id)) return;
  job.errorText += `${message}\n`;
  job.child.stderr.write(`${message}\n`);
  if (job.claimedAt) job.cancelRequested = true;
  finishJob(job, 1, null);
}

const knownOnline = new Map<string, boolean>();

function sweepJobs(): void {
  const time = Date.now();
  let changed = false;
  for (const { id } of getDb().prepare('SELECT id FROM machines').all() as { id: string }[]) {
    const online = isMachineOnline(id);
    if (knownOnline.has(id) && knownOnline.get(id) !== online) changed = true;
    knownOnline.set(id, online);
  }
  if (changed) hooks.onChange();
  for (const job of [...jobs.values()]) {
    if (!job.claimedAt && time - job.createdAt > job.claimTimeoutMs) {
      const codespace = hooks.codespace(job.machineId);
      failJob(job, codespace
        ? `Codespace "${machineLabel(job.machineId)}" did not start in time${codespace.error ? ` (${codespace.error})` : ''}. Open Machines to see why.`
        : `Remote machine "${machineLabel(job.machineId)}" did not pick up the run. Is the runner still running there?`);
    } else if (job.claimedAt && time - job.lastContactAt > SILENCE_TIMEOUT_MS) {
      failJob(job, `Remote machine "${machineLabel(job.machineId)}" stopped responding during the run.`);
    }
  }
}

function machineLabel(machineId: string): string {
  const row = getDb().prepare('SELECT name FROM machines WHERE id = ?').get(machineId) as { name: string } | undefined;
  return row?.name ?? machineId;
}

// ---------------------------------------------------------------------------
// Launching Copilot locally or remotely
// ---------------------------------------------------------------------------

export interface CopilotLaunch {
  sessionId: string | null;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Which CLI `args` are for; Copilot when missing. Claude runs on this computer only. */
  cli?: SessionCli;
}

/**
 * Starts Copilot for a session. Sessions placed on a remote machine run there
 * through the runner; everything else runs on this computer as before.
 */
export function launchCopilot(launch: CopilotLaunch): CopilotChild {
  const machineId = sessionMachineId(launch.sessionId);
  if (!machineId) {
    // Tells the session's message listener not to start: this run must end.
    const env = { ...launch.env, AI_SPACE_BACKGROUND: '1' };
    return spawn(launch.cli ?? 'copilot', launch.args, { cwd: launch.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  }
  if (launch.cli === 'claude') throw new MachineError(CLAUDE_REMOTE_UNSUPPORTED, 400);
  return startRemoteJob(machineId, launch.sessionId!, launch.args, launch.cwd) as unknown as CopilotChild;
}

function localApiBases(): string[] {
  const port = hooks.localApiPort();
  return [`http://localhost:${port}`, `http://127.0.0.1:${port}`];
}

function rewrite(text: string, workspace: string): string {
  let result = text.split(workspace).join(WORKSPACE_PLACEHOLDER);
  if (path.sep === '\\') result = result.split(workspace.replace(/\\/g, '/')).join(WORKSPACE_PLACEHOLDER);
  for (const base of localApiBases()) result = result.split(base).join(API_PLACEHOLDER);
  return result;
}

/** Plugin folders live on this computer, so remote runs go without them. */
function stripLocalPluginArgs(args: string[], workspace: string): string[] {
  const result: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--plugin-dir' && index + 1 < args.length) {
      const dir = args[index + 1];
      index++;
      if (dir.startsWith(workspace + path.sep)) result.push(arg, dir);
      continue;
    }
    if (arg.startsWith('--plugin-dir=')) {
      if (arg.slice('--plugin-dir='.length).startsWith(workspace + path.sep)) result.push(arg);
      continue;
    }
    result.push(arg);
  }
  return result;
}

function isTextFile(buffer: Buffer): boolean {
  return !buffer.subarray(0, 8000).includes(0);
}

function whereYouRun(machineId: string): string {
  const machine = getMachine(machineId);
  const info = machine?.info ?? {};
  const os = [info.platform, info.release].filter(Boolean).join(' ');
  return [
    '',
    '## Where you run',
    '',
    `You run on the remote machine "${machine?.name ?? machineId}"${os ? ` (${os}${info.hostname ? `, host ${info.hostname}` : ''})` : ''}, not on the computer that runs AI Space.`,
    `- Your working folder is \`${WORKSPACE_PLACEHOLDER}\`. Paths from the AI Space computer do not exist here.`,
    `- The AI Space API is reachable at \`${API_PLACEHOLDER}\` through the runner; use it exactly as described above.`,
    info.platform === 'win32'
      ? '- This is Windows: use PowerShell syntax and Windows paths. `curl.exe` is available; plain `curl` may be a PowerShell alias.'
      : '',
    ...codespaceNotes(machineId),
    '',
  ].filter((line) => line !== '').join('\n') + '\n';
}

function codespaceNotes(machineId: string): string[] {
  const codespace = hooks.codespace(machineId);
  if (!codespace) return [];
  return [
    `- This machine is the GitHub codespace "${codespace.name}"${codespace.repository ? ` for ${codespace.repository}` : ''}.`,
    `- The repository is checked out at \`${codespace.repoPath}\`. Do the code work there (you may read and edit it), and use git there to commit and push.`,
    '- Teammates on this codespace share that one checkout: only touch the files of your own task, and do not switch branches or reset unless the lead says so.',
  ];
}

/** AGENTS.md, .github and any workspace paths the arguments mention. */
function collectBundle(workspace: string, args: string[], machineId: string): BundleFile[] {
  const files = new Map<string, Buffer>();
  let total = 0;
  const add = (absolute: string) => {
    const relative = path.relative(workspace, absolute);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return;
    const key = relative.split(path.sep).join('/');
    if (files.has(key) || key === '.git' || key.startsWith('.git/')) return;
    let stat: fs.Stats;
    try { stat = fs.lstatSync(absolute); } catch { return; }
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(absolute)) add(path.join(absolute, entry));
      return;
    }
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return;
    total += stat.size;
    if (total > MAX_BUNDLE_BYTES) throw new Error('The session files are too large to send to the remote machine.');
    files.set(key, fs.readFileSync(absolute));
  };
  add(path.join(workspace, 'AGENTS.md'));
  add(path.join(workspace, '.github'));
  const prefix = workspace + path.sep;
  for (const arg of args) {
    let start = arg.indexOf(prefix);
    while (start >= 0) {
      const match = /^[^\s`'"<>|]+/.exec(arg.slice(start));
      const mentioned = match ? match[0].replace(/[.,;:)\]]+$/, '') : '';
      if (mentioned) {
        const parent = fs.existsSync(mentioned) && fs.statSync(mentioned).isDirectory() ? mentioned : path.dirname(mentioned);
        if (parent !== workspace) add(parent);
        else add(mentioned);
      }
      start = arg.indexOf(prefix, start + prefix.length);
    }
  }
  const agents = files.get('AGENTS.md');
  if (agents) files.set('AGENTS.md', Buffer.concat([agents, Buffer.from(whereYouRun(machineId))]));
  return [...files.entries()].map(([file, buffer]) => ({
    path: file,
    content: isTextFile(buffer)
      ? 'text:' + rewrite(buffer.toString('utf8'), workspace)
      : 'base64:' + buffer.toString('base64'),
  }));
}

function startRemoteJob(machineId: string, sessionId: string, args: string[], cwd: string): RemoteChild {
  let job!: RemoteJob;
  const child = new RemoteChild((signal) => {
    if (!jobs.has(job.id)) return;
    job.cancelRequested = true;
    if (!job.claimedAt || signal === 'SIGKILL') {
      finishJob(job, null, signal);
      return;
    }
    wake(job.machineId);
  });
  const workspace = path.resolve(cwd || getWorkspaceDir(sessionId));
  const id = randomUUID();
  job = {
    id, kind: 'run', opened: false, errorText: '', machineId, sessionId, args: [], files: [],
    createdAt: Date.now(), claimTimeoutMs: CLAIM_TIMEOUT_MS, claimedAt: null, lastContactAt: Date.now(),
    cancelRequested: false, cancelSent: false, seq: 0, child,
  };
  setImmediate(() => {
    try {
      // A machine AI Space connects itself (a codespace) is connected now if it is not already.
      if (hooks.wakeMachine(machineId)) {
        job.claimTimeoutMs = Math.max(CLAIM_TIMEOUT_MS, hooks.wakeClaimTimeoutMs);
      } else if (!isMachineOnline(machineId)) {
        throw new Error(`Remote machine "${machineLabel(machineId)}" is offline. Start the AI Space runner there, then try again.`);
      }
      if (hasRemoteTerminal(sessionId)) {
        throw new Error(`This session is open in a Copilot terminal on "${machineLabel(machineId)}". Close that window first, then try again.`);
      }
      const codespace = hooks.codespace(machineId);
      job.args = stripLocalPluginArgs(args, workspace).map((arg) => rewrite(arg, workspace));
      const folders = new Set([...(codespace ? [codespace.repoPath] : []), ...hooks.sessionFolders(sessionId)]);
      for (const folder of folders) job.args.push('--add-dir', folder);
      job.files = collectBundle(workspace, args, machineId);
      jobs.set(id, job);
      hooks.onChange();
      wake(machineId);
    } catch (error) {
      child.emit('error', error instanceof Error ? error : new Error(String(error)));
      child.finish(1, null);
    }
  });
  return child;
}

/**
 * Asks the session's machine to open Copilot in a window there, so someone at
 * that machine can work in it. Resolves once the window is open.
 */
export function openRemoteTerminal(sessionId: string, title: string, args: string[], cwd: string): Promise<void> {
  const machineId = sessionMachineId(sessionId);
  if (!machineId) return Promise.reject(new MachineError('This session runs on this computer.', 409));
  const machine = getMachine(machineId);
  const label = machine?.name ?? machineId;
  if (machine?.codespace) {
    return Promise.reject(new MachineError(
      `"${label}" is a codespace, so it has no screen for a Copilot window. It still works through messages; open the codespace in the browser from Machines to watch it.`,
      409, 'no-desktop',
    ));
  }
  if (!machine?.online) {
    return Promise.reject(new MachineError(`"${label}" is offline. Start the AI Space runner there, then try again.`, 409));
  }
  if ((machine.info.runnerVersion ?? 1) < TERMINAL_RUNNER_VERSION) {
    return Promise.reject(new MachineError(
      `The AI Space runner on "${label}" is too old to open terminals. In Machines choose Connect again for "${label}" and run the new command there once; it keeps itself up to date after that.`,
      409,
    ));
  }
  for (const job of jobs.values()) {
    if (job.sessionId !== sessionId) continue;
    return Promise.reject(new MachineError(job.kind === 'terminal'
      ? `This session is already open in a Copilot terminal on "${label}". Look for its window there.`
      : `This session is working on "${label}" right now. Wait for it to finish, then open it.`, 409));
  }
  const workspace = path.resolve(cwd || getWorkspaceDir(sessionId));
  const id = randomUUID();
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const settle = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const child = new RemoteChild(() => {
      if (!jobs.has(id)) return;
      job.cancelRequested = true;
      if (!job.claimedAt) finishJob(job, null, 'SIGTERM');
      else wake(machineId);
    });
    const job: RemoteJob = {
      id, kind: 'terminal', title, opened: false, errorText: '', machineId, sessionId, args: [], files: [],
      createdAt: Date.now(), claimTimeoutMs: CLAIM_TIMEOUT_MS, claimedAt: null, lastContactAt: Date.now(),
      cancelRequested: false, cancelSent: false, seq: 0, child,
    };
    child.once('close', () => {
      const text = job.errorText.trim();
      settle(text.includes(NO_DESKTOP)
        ? new MachineError(text.replaceAll(NO_DESKTOP, '').trim(), 409, 'no-desktop')
        : new MachineError(text || `"${label}" could not open the terminal.`, 502));
    });
    const timer = setTimeout(() => {
      failJob(job, `"${label}" did not open the terminal in time. Is the runner still running there?`);
    }, TERMINAL_OPEN_TIMEOUT_MS);
    timer.unref?.();
    job.onOpened = () => settle();
    try {
      job.args = stripLocalPluginArgs(args, workspace).map((arg) => rewrite(arg, workspace));
      job.files = collectBundle(workspace, args, machineId);
    } catch (error) {
      settle(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    jobs.set(id, job);
    hooks.onChange();
    wake(machineId);
  });
}

/** Closes the session's Copilot window on its machine. False if none is open. */
export function closeRemoteTerminal(sessionId: string): boolean {
  for (const job of jobs.values()) {
    if (job.sessionId !== sessionId || job.kind !== 'terminal') continue;
    job.child.kill();
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Gateway: the only port behind the tunnel
// ---------------------------------------------------------------------------

type MachineRequest = Request & { machine?: MachineRow };

function requireMachine(req: MachineRequest, res: Response, next: NextFunction): void {
  const machine = authenticate(req);
  if (!machine) {
    res.status(401).json({ error: 'Unknown or revoked machine. Pair it again from AI Space.' });
    return;
  }
  req.machine = machine;
  next();
}

function pendingToken(machineId: string): string | undefined {
  const token = hooks.connectToken();
  if (!token || tokenSent.get(machineId) === token) return undefined;
  tokenSent.set(machineId, token);
  return token;
}

function sanitizeInfo(value: unknown): MachineInfo {
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const short = (key: string) => typeof input[key] === 'string' ? (input[key] as string).slice(0, 200) : undefined;
  const number = (key: string) => typeof input[key] === 'number' && Number.isFinite(input[key]) ? input[key] as number : undefined;
  return {
    hostname: short('hostname'), platform: short('platform'), arch: short('arch'), release: short('release'),
    node: short('node'), copilot: short('copilot'), workDir: short('workDir'),
    runnerVersion: number('runnerVersion'), apiPort: number('apiPort'),
  };
}

function runnerRouter(runnerScriptPath: string): express.Router {
  const router = express.Router();
  router.use(requireMachine as express.RequestHandler);
  router.use((req: MachineRequest, _res, next) => { touch(req.machine!.id); next(); });
  router.use(express.json({ limit: '4mb' }));

  router.get('/script', (_req, res) => {
    res.type('text/javascript').sendFile(runnerScriptPath);
  });

  router.post('/hello', (req: MachineRequest, res) => {
    const machine = req.machine!;
    const info = sanitizeInfo(req.body?.info);
    getDb().prepare('UPDATE machines SET info = ?, last_seen_at = ? WHERE id = ?').run(JSON.stringify(info), nowIso(), machine.id);
    tokenSent.delete(machine.id);
    hooks.onChange();
    const running = new Set(Array.isArray(req.body?.running) ? req.body.running.filter((id: unknown) => typeof id === 'string') : []);
    const stale = [...running].filter((id) => !jobs.has(id as string));
    // Runs this machine had claimed but no longer has were lost in a runner restart.
    for (const job of [...jobs.values()]) {
      if (job.machineId === machine.id && job.claimedAt && !running.has(job.id)) {
        failJob(job, `The runner on "${machine.name}" restarted during the run, so the run was lost.`);
      }
    }
    res.json({
      machine: { id: machine.id, name: machine.name },
      serverVersion: RUNNER_VERSION,
      tunnelToken: pendingToken(machine.id) ?? null,
      cancel: stale,
    });
  });

  router.get('/poll', (req: MachineRequest, res) => {
    const machine = req.machine!;
    const wait = Math.min(Math.max(Number(req.query.wait) || 0, 0), MAX_WAIT_SECONDS) * 1000;
    let answered = false;
    const respond = () => {
      if (answered) return;
      const current = getDb().prepare('SELECT token_hash FROM machines WHERE id = ?').get(machine.id) as { token_hash: string } | undefined;
      if (!current || current.token_hash !== machine.token_hash) {
        answered = true;
        clearTimeout(timer);
        waiters.get(machine.id)?.delete(listener);
        res.status(401).json({ error: 'This machine was removed or paired again. Pair it again from AI Space.' });
        return true;
      }
      const ready = [...jobs.values()].filter((job) => job.machineId === machine.id && !job.claimedAt);
      const cancel = [...jobs.values()].filter((job) => job.machineId === machine.id && job.claimedAt && job.cancelRequested && !job.cancelSent);
      const orphaned = [...(pendingCancels.get(machine.id) ?? [])];
      const tunnelToken = pendingToken(machine.id);
      if (ready.length === 0 && cancel.length === 0 && orphaned.length === 0 && !tunnelToken && wait > 0 && !timedOut) return false;
      pendingCancels.delete(machine.id);
      answered = true;
      clearTimeout(timer);
      waiters.get(machine.id)?.delete(listener);
      touch(machine.id);
      const time = Date.now();
      for (const job of ready) { job.claimedAt = time; job.lastContactAt = time; }
      for (const job of cancel) job.cancelSent = true;
      if (ready.length) hooks.onChange();
      res.json({
        jobs: ready.map((job) => ({ id: job.id, kind: job.kind, title: job.title, sessionId: job.sessionId, args: job.args, files: job.files })),
        cancel: [...cancel.map((job) => job.id), ...orphaned],
        tunnelToken: tunnelToken ?? null,
      });
      return true;
    };
    let timedOut = false;
    const listener = () => { respond(); };
    const timer = setTimeout(() => { timedOut = true; respond(); }, wait);
    if (respond()) return;
    const set = waiters.get(machine.id) ?? new Set();
    set.add(listener);
    waiters.set(machine.id, set);
    res.on('close', () => {
      clearTimeout(timer);
      waiters.get(machine.id)?.delete(listener);
      answered = true;
    });
  });

  const ownJob = (req: MachineRequest, res: Response): RemoteJob | null => {
    const job = jobs.get(String(req.params.jobId));
    if (!job || job.machineId !== req.machine!.id) {
      res.status(410).json({ error: 'AI Space no longer tracks this run. Stop it.' });
      return null;
    }
    job.lastContactAt = Date.now();
    return job;
  };

  /**
   * Runs started without a fixed conversation id (flows, cognition workers)
   * start a new Copilot conversation; the runner reports which one, the way
   * this computer finds local ones by their folder. Ids Copilot knows here or
   * that belong to another session are refused.
   */
  const bindReported = (job: RemoteJob, machineId: string, value: unknown) => {
    if (job.kind !== 'run' || typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) return;
    if (sessionMachineId(job.sessionId) !== machineId || getCopilotSession(value)) return;
    const row = getDb().prepare('SELECT id, copilot_session_id FROM sessions WHERE copilot_session_id = ? OR id = ?')
      .all(value, job.sessionId) as { id: string; copilot_session_id: string | null }[];
    // Like local runs, a reported conversation only links a session that has none yet.
    if (row.some((item) => item.id !== job.sessionId || item.copilot_session_id)) return;
    hooks.bindCopilotSession(job.sessionId, value);
  };

  router.post('/jobs/:jobId/events', (req: MachineRequest, res) => {
    const job = ownJob(req, res);
    if (!job) return;
    bindReported(job, req.machine!.id, req.body?.copilotSessionId);
    const seq = Number(req.body?.seq);
    if (Number.isInteger(seq) && seq > job.seq) {
      job.seq = seq;
      if (typeof req.body?.stdout === 'string' && req.body.stdout) job.child.stdout.write(req.body.stdout);
      if (typeof req.body?.stderr === 'string' && req.body.stderr) job.child.stderr.write(req.body.stderr);
    }
    if (req.body?.opened === true && job.kind === 'terminal' && !job.opened) {
      job.opened = true;
      job.onOpened?.();
      hooks.onChange();
    }
    res.json({ cancel: job.cancelRequested });
  });

  router.post('/jobs/:jobId/finish', (req: MachineRequest, res) => {
    const job = ownJob(req, res);
    if (!job) return;
    const seq = Number(req.body?.seq);
    if (Number.isInteger(seq) && seq > job.seq) {
      job.seq = seq;
      if (typeof req.body?.stdout === 'string' && req.body.stdout) job.child.stdout.write(req.body.stdout);
      if (typeof req.body?.stderr === 'string' && req.body.stderr) job.child.stderr.write(req.body.stderr);
    }
    if (typeof req.body?.error === 'string' && req.body.error) {
      job.errorText += `${req.body.error.slice(0, 2000)}\n`;
      job.child.stderr.write(`${req.body.error.slice(0, 2000)}\n`);
    }
    if (req.body?.opened === true && job.kind === 'terminal' && !job.opened) {
      job.opened = true;
      job.onOpened?.();
    }
    const code = typeof req.body?.code === 'number' ? req.body.code : null;
    const signal = typeof req.body?.signal === 'string' ? req.body.signal as NodeJS.Signals : null;
    finishJob(job, code === null && signal === null ? 1 : code, signal);
    res.json({ ok: true });
  });

  // Conversations of this machine's sessions, sent back so relationships and forks can read them.
  router.get('/history', (req: MachineRequest, res) => {
    const rows = getDb().prepare(
      'SELECT copilot_session_id FROM sessions WHERE machine_id = ? AND copilot_session_id IS NOT NULL'
    ).all(req.machine!.id) as { copilot_session_id: string }[];
    res.json({ sessions: rows.map((row) => row.copilot_session_id) });
  });

  router.post('/history/:copilotSessionId', (req: MachineRequest, res) => {
    const copilotSessionId = String(req.params.copilotSessionId);
    const owner = getDb().prepare(
      'SELECT id FROM sessions WHERE copilot_session_id = ? AND machine_id = ?'
    ).get(copilotSessionId, req.machine!.id) as { id: string } | undefined;
    if (!owner) {
      res.status(403).json({ error: 'That conversation does not belong to a session assigned to this machine.' });
      return;
    }
    let upload;
    try {
      upload = parseRemoteHistoryUpload(req.body);
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
      return;
    }
    saveRemoteHistory(copilotSessionId, { machineId: req.machine!.id, sessionId: owner.id }, upload);
    res.json({ ok: true });
  });

  return router;
}

const STRIPPED_HEADERS = new Set([
  'authorization', 'cookie', LOCAL_CAPABILITY_HEADER.toLowerCase(), 'x-tunnel-authorization',
  'host', 'origin', 'referer', 'connection', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest',
  'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port',
]);

/** Forwards a remote session's agent API calls to the main port. */
function agentProxy(req: MachineRequest, res: Response): void {
  const token = req.get('X-CLI-Manager-Token')?.trim();
  const rawPath = req.originalUrl.split('?')[0];
  if (!token || /\.\.|%2e|%2f|%5c|\\|\/\//i.test(rawPath) || !isAgentAuthenticatedRoute(req)) {
    res.status(403).json({ error: 'Only session agent API calls are allowed through a remote machine.' });
    return;
  }
  const owner = getDb().prepare('SELECT machine_id FROM sessions WHERE token = ?').get(token) as { machine_id: string | null } | undefined;
  if (!owner || owner.machine_id !== req.machine!.id) {
    res.status(403).json({ error: 'This access token does not belong to a session on this machine.' });
    return;
  }
  const headers: http.OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (!STRIPPED_HEADERS.has(key.toLowerCase()) && value !== undefined) headers[key] = value;
  }
  const port = hooks.localApiPort();
  headers.host = `localhost:${port}`;
  const upstream = http.request({ host: '127.0.0.1', port, method: req.method, path: req.originalUrl, headers }, (answer) => {
    res.status(answer.statusCode ?? 502);
    for (const [key, value] of Object.entries(answer.headers)) {
      if (value !== undefined && key.toLowerCase() !== 'set-cookie' && key.toLowerCase() !== 'connection') res.setHeader(key, value);
    }
    answer.pipe(res);
  });
  upstream.on('error', (error) => {
    if (!res.headersSent) res.status(502).json({ error: `AI Space is not reachable: ${error.message}` });
    else res.end();
  });
  req.pipe(upstream);
}

export function createGatewayApp(runnerScriptPath: string): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    // Lets the runner tell AI Space's own answers apart from the tunnel's.
    res.setHeader('X-AI-Space-Gateway', '1');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.get('/health', (_req, res) => { res.json({ ok: true, service: 'ai-space-gateway' }); });
  app.use('/runner', runnerRouter(runnerScriptPath));
  app.use((req, res, next) => {
    const requestPath = req.path.toLowerCase();
    if (requestPath === '/api' || requestPath.startsWith('/api/')) {
      requireMachine(req as MachineRequest, res, () => agentProxy(req as MachineRequest, res));
      return;
    }
    next();
  });
  app.use((_req, res) => { res.status(404).json({ error: 'Not found' }); });
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (!res.headersSent) res.status(err?.status === 413 ? 413 : 400).json({ error: err?.message ?? 'Bad request' });
  });
  return app;
}

/** Fails every in-flight remote run, for shutdown and tests. */
export function resetRemoteJobsForTests(): void {
  for (const job of [...jobs.values()]) failJob(job, 'Reset.');
  for (const machineId of [...waiters.keys()]) wake(machineId);
  lastContact.clear();
  tokenSent.clear();
  pendingCancels.clear();
}

export interface Pairing {
  code: string;
  url: string;
  local: boolean;
  commands: { unix: string; windows: string };
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function powershellQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** The one-line command the user runs on the remote machine. */
export function buildPairing(
  name: string, secret: string, url: string, tunnelToken: string | null, local: boolean, tunnelId: string | null = null,
): Pairing {
  const code = Buffer.from(JSON.stringify({ v: 1, url, secret, tunnelToken, tunnelId, name })).toString('base64url');
  const script = `${url}/runner/script`;
  const tunnelHeader = tunnelToken ? `tunnel ${tunnelToken}` : null;
  const unix = [
    'mkdir -p ~/.ai-space-runner &&',
    'curl -fsSL',
    ...(tunnelHeader ? ['-H', shellQuote(`X-Tunnel-Authorization: ${tunnelHeader}`)] : []),
    '-H', shellQuote(`Authorization: Bearer ${secret}`),
    shellQuote(script), '-o ~/.ai-space-runner/ai-space-runner.mjs &&',
    'node ~/.ai-space-runner/ai-space-runner.mjs pair', code,
  ].join(' ');
  const headers = [
    ...(tunnelHeader ? [`'X-Tunnel-Authorization'=${powershellQuote(tunnelHeader)}`] : []),
    `'Authorization'=${powershellQuote(`Bearer ${secret}`)}`,
  ].join('; ');
  const windows = [
    'New-Item -ItemType Directory -Force "$HOME\\.ai-space-runner" | Out-Null;',
    `Invoke-WebRequest -UseBasicParsing -Headers @{${headers}} -Uri ${powershellQuote(script)} -OutFile "$HOME\\.ai-space-runner\\ai-space-runner.mjs";`,
    `node "$HOME\\.ai-space-runner\\ai-space-runner.mjs" pair ${code}`,
  ].join(' ');
  return { code, url, local, commands: { unix, windows } };
}
