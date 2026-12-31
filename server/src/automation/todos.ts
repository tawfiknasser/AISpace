import { Router } from 'express';
import { v4 as uuid } from 'uuid';
import { getDb } from '../db/db';
import { cleanTypedText } from '../nodes/sessions/terminal-status';
import { notifyDesktop, type DesktopNotifier } from './scheduled-agents';
import type { PermissionMode } from '../nodes/sessions/sessions';

/**
 * The user's to-do list. A to-do can just remind the user, or when its time
 * comes start a new session with a prompt, or follow up in an existing session.
 * It belongs to the user: sessions share TODO nodes instead (nodes/todo-lists.ts).
 */

export type TodoAction = 'remind' | 'prompt' | 'follow_up';
export type TodoOutcome = 'firing' | 'reminded' | 'opened' | 'queued' | 'failed';

export const TODO_ACTIONS: readonly TodoAction[] = ['remind', 'prompt', 'follow_up'];
const PERMISSION_MODES: readonly PermissionMode[] = ['ask', 'assisted', 'workspace_tools', 'workspace_tools_network', 'full_access'];
const MAX_TITLE = 300;
const MAX_NOTES = 4_000;
export const MAX_TODO_PROMPT = 16_000;
const TICK_MS = 30_000;

export interface TodoRow {
  id: string;
  title: string;
  notes: string;
  action: TodoAction;
  prompt: string | null;
  due_at: string | null;
  tab_id: string | null;
  session_id: string | null;
  machine_id: string | null;
  permission_mode: PermissionMode | null;
  status: TodoStatus;
  fired_at: string | null;
  outcome: TodoOutcome | null;
  outcome_detail: string | null;
  result_session_id: string | null;
  created_by_session_id: string | null;
  created_at: string;
  updated_at: string;
  done_at: string | null;
}

export type TodoStatus = 'open' | 'in_progress' | 'done';
export const TODO_STATUSES: readonly TodoStatus[] = ['open', 'in_progress', 'done'];

export interface TodoFireResult {
  outcome: Exclude<TodoOutcome, 'firing'>;
  detail?: string | null;
  sessionId?: string | null;
}

export interface TodoHooks {
  /** Checks the referenced tab, session and machine; returns an error message or null. */
  checkTargets: (input: { action: TodoAction; tabId: string | null; sessionId: string | null; machineId: string | null }) => string | null;
  /** Does the to-do's work (start or follow up a session). Reminders never reach it. */
  run: (todo: TodoRow) => Promise<TodoFireResult>;
  onChange?: () => void;
  onNotification?: (notice: TodoNotice) => void;
  desktop?: DesktopNotifier;
  now?: () => Date;
}

export interface TodoNotice {
  todoId: string;
  title: string;
  message: string;
  outcome: Exclude<TodoOutcome, 'firing'>;
  sessionId: string | null;
}

export class TodoError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

let hooks: TodoHooks | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
const firing = new Set<string>();
const now = () => hooks?.now?.() ?? new Date();

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export interface TodoInput {
  title: string;
  notes: string;
  action: TodoAction;
  prompt: string | null;
  dueAt: string | null;
  tabId: string | null;
  sessionId: string | null;
  machineId: string | null;
  permissionMode: PermissionMode | null;
}

function optionalText(value: unknown, field: string, max: number, singleLine = false): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new TodoError(`${field} must be text.`);
  // Prompts are typed into a terminal, where control characters act as keys.
  const cleaned = cleanTypedText(value);
  const text = (singleLine ? cleaned.replace(/\s+/g, ' ') : cleaned).trim();
  if (text.length > max) throw new TodoError(`${field} is too long (at most ${max} characters).`);
  return text || null;
}

function optionalId(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new TodoError(`${field} must be an id.`);
  return value;
}

export function parseDueAt(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new TodoError('dueAt must be a date and time.');
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) throw new TodoError('dueAt is not a valid date and time.');
  return time.toISOString();
}

/** Short title from the first line of a prompt. */
export function titleFromPrompt(prompt: string): string {
  const line = prompt.split(/\r?\n/).find((part) => part.trim())?.trim() ?? '';
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** Validates a full to-do; `base` supplies current values when editing. */
export function validateTodoInput(body: any, base?: TodoRow): TodoInput {
  if (!body || typeof body !== 'object') throw new TodoError('Send the to-do as JSON.');
  const has = (key: string) => Object.prototype.hasOwnProperty.call(body, key);
  const action = has('action') ? body.action : base?.action ?? 'remind';
  if (!TODO_ACTIONS.includes(action)) throw new TodoError('action must be remind, prompt or follow_up.');
  const prompt = has('prompt') ? optionalText(body.prompt, 'prompt', MAX_TODO_PROMPT) : base?.prompt ?? null;
  if (action !== 'remind' && !prompt) {
    throw new TodoError(action === 'prompt' ? 'Write the prompt the new session should start with.' : 'Write what the session should do.');
  }
  let title = has('title') ? optionalText(body.title, 'title', MAX_TITLE, true) : base?.title ?? null;
  if (!title && prompt) title = titleFromPrompt(prompt);
  if (!title) throw new TodoError('Write what the to-do is.');
  const notes = (has('notes') ? optionalText(body.notes, 'notes', MAX_NOTES) : base?.notes) ?? '';
  const dueAt = has('dueAt') ? parseDueAt(body.dueAt) : base?.due_at ?? null;
  const tabId = has('tabId') ? optionalId(body.tabId, 'tabId') : base?.tab_id ?? null;
  const sessionId = has('sessionId') ? optionalId(body.sessionId, 'sessionId') : base?.session_id ?? null;
  const machineId = has('machineId') ? optionalId(body.machineId, 'machineId') : base?.machine_id ?? null;
  const rawMode = has('permissionMode') ? body.permissionMode : base?.permission_mode ?? null;
  if (rawMode !== null && rawMode !== undefined && !PERMISSION_MODES.includes(rawMode)) {
    throw new TodoError('Unknown permission mode.');
  }
  const permissionMode = (rawMode ?? null) as PermissionMode | null;
  if (action === 'prompt' && !tabId) throw new TodoError('Choose the project tab the new session goes in.');
  if (action === 'follow_up' && !sessionId) throw new TodoError('Choose the session to follow up in.');
  if (action === 'prompt' && machineId && (permissionMode ?? 'ask') === 'ask') {
    throw new TodoError('A session on another computer runs unattended, so pick a permission level other than "Confirm sensitive actions".');
  }
  return {
    title, notes, action, prompt: action === 'remind' ? null : prompt, dueAt,
    tabId: action === 'prompt' ? tabId : null,
    sessionId: action === 'follow_up' ? sessionId : null,
    machineId: action === 'prompt' ? machineId : null,
    permissionMode: action === 'prompt' ? permissionMode : null,
  };
}

function checkTargets(input: TodoInput): void {
  const problem = hooks?.checkTargets({ action: input.action, tabId: input.tabId, sessionId: input.sessionId, machineId: input.machineId });
  if (problem) throw new TodoError(problem, 404);
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

export function getTodo(id: string): TodoRow | null {
  return (getDb().prepare('SELECT * FROM todo_items WHERE id = ?').get(id) as TodoRow | undefined) ?? null;
}

function requireTodo(id: string): TodoRow {
  const row = getTodo(id);
  if (!row) throw new TodoError('To-do not found.', 404);
  return row;
}

export function listTodos(): TodoRow[] {
  return getDb().prepare(`
    SELECT * FROM todo_items
    ORDER BY status = 'done', CASE WHEN status = 'done' THEN done_at END DESC, due_at IS NULL, due_at, created_at
  `).all() as TodoRow[];
}

export function createTodo(input: TodoInput, createdBy: string | null = null): TodoRow {
  checkTargets(input);
  const id = uuid();
  const timestamp = now().toISOString();
  getDb().prepare(`
    INSERT INTO todo_items (id, title, notes, action, prompt, due_at, tab_id, session_id, machine_id, permission_mode,
      created_by_session_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, input.title, input.notes, input.action, input.prompt, input.dueAt, input.tabId, input.sessionId,
    input.machineId, input.permissionMode, createdBy, timestamp, timestamp);
  changed();
  return getTodo(id)!;
}

export function updateTodo(id: string, body: any): TodoRow {
  const row = requireTodo(id);
  if (firing.has(id)) throw new TodoError('This to-do is starting right now. Try again in a moment.', 409);
  const timestamp = now().toISOString();
  const db = getDb();
  const hasField = ['title', 'notes', 'action', 'prompt', 'dueAt', 'tabId', 'sessionId', 'machineId', 'permissionMode']
    .some((key) => Object.prototype.hasOwnProperty.call(body ?? {}, key));
  if (hasField) {
    const input = validateTodoInput(body, row);
    checkTargets(input);
    // A new time, or new work, means it should happen again at that time.
    const rearm = input.dueAt !== row.due_at || input.action !== row.action || input.prompt !== row.prompt;
    db.prepare(`
      UPDATE todo_items SET title = ?, notes = ?, action = ?, prompt = ?, due_at = ?, tab_id = ?, session_id = ?,
        machine_id = ?, permission_mode = ?, updated_at = ?
        ${rearm ? ', fired_at = NULL, outcome = NULL, outcome_detail = NULL' : ''}
      WHERE id = ?
    `).run(input.title, input.notes, input.action, input.prompt, input.dueAt, input.tabId, input.sessionId,
      input.machineId, input.permissionMode, timestamp, id);
  }
  let status: TodoStatus | null = null;
  if (body && Object.prototype.hasOwnProperty.call(body, 'status')) {
    if (!TODO_STATUSES.includes(body.status)) throw new TodoError('status must be open, in_progress or done.');
    status = body.status;
  } else if (body && Object.prototype.hasOwnProperty.call(body, 'done')) {
    if (typeof body.done !== 'boolean') throw new TodoError('done must be true or false.');
    // "Not done" keeps an in-progress to-do in progress.
    status = body.done ? 'done' : row.status === 'done' ? 'open' : row.status;
  }
  if (status && status !== row.status) {
    db.prepare(`UPDATE todo_items SET status = ?, done_at = ?, updated_at = ? WHERE id = ?`)
      .run(status, status === 'done' ? timestamp : null, timestamp, id);
  }
  changed();
  return getTodo(id)!;
}

export function deleteTodo(id: string): void {
  requireTodo(id);
  if (firing.has(id)) throw new TodoError('This to-do is starting right now. Try again in a moment.', 409);
  getDb().prepare('DELETE FROM todo_items WHERE id = ?').run(id);
  changed();
}

/** Remove every done to-do. Returns how many were removed. */
export function clearDoneTodos(): number {
  const removed = getDb().prepare(`DELETE FROM todo_items WHERE status = 'done'`).run().changes;
  if (removed) changed();
  return removed;
}

function changed(): void {
  try { hooks?.onChange?.(); } catch (error) { console.error('[todos] change hook failed', error); }
}

// ---------------------------------------------------------------------------
// Firing
// ---------------------------------------------------------------------------

export function outcomeMessage(todo: Pick<TodoRow, 'action'>, result: TodoFireResult): string {
  if (result.outcome === 'failed') return `Could not start: ${result.detail ?? 'unknown error'}`;
  if (result.outcome === 'reminded') return 'Reminder';
  if (result.outcome === 'queued') return `Sent to the session as a message. ${result.detail ?? ''}`.trim();
  return todo.action === 'prompt' ? 'Started a new session with your prompt.' : 'Opened the session with your follow-up.';
}

/**
 * Does a to-do's work now. `scheduled` fires only an open, unfired, due to-do,
 * so two ticks (or a tick and a click) can never start it twice.
 */
export async function fireTodo(id: string, scheduled = false): Promise<TodoRow> {
  const row = requireTodo(id);
  if (row.status === 'done') throw new TodoError('This to-do is done. Reopen it first.', 409);
  if (firing.has(id)) throw new TodoError('This to-do is already starting.', 409);
  const timestamp = now().toISOString();
  const claim = getDb().prepare(`
    UPDATE todo_items SET fired_at = ?, outcome = 'firing', outcome_detail = NULL, updated_at = ?
    WHERE id = ? AND status != 'done' ${scheduled ? 'AND fired_at IS NULL AND due_at IS NOT NULL AND due_at <= ?' : ''}
  `).run(...[timestamp, timestamp, id, ...(scheduled ? [timestamp] : [])]);
  if (claim.changes === 0) return getTodo(id)!;
  firing.add(id);
  changed();

  let result: TodoFireResult;
  try {
    result = row.action === 'remind'
      ? { outcome: 'reminded' }
      : await (hooks ? hooks.run(row) : Promise.reject(new Error('To-dos are not ready yet.')));
  } catch (error) {
    result = { outcome: 'failed', detail: error instanceof Error ? error.message : String(error) };
  } finally {
    firing.delete(id);
  }
  const detail = result.detail ? String(result.detail).slice(0, 1_000) : null;
  getDb().prepare(`
    UPDATE todo_items SET outcome = ?, outcome_detail = ?, result_session_id = COALESCE(?, result_session_id), updated_at = ?
    WHERE id = ?
  `).run(result.outcome, detail, result.sessionId ?? null, now().toISOString(), id);
  const updated = getTodo(id) ?? row;
  const message = outcomeMessage(row, { ...result, detail });
  const sessionId = result.sessionId ?? (row.action === 'follow_up' ? row.session_id : null);
  try { hooks?.onNotification?.({ todoId: id, title: row.title, message, outcome: result.outcome, sessionId }); }
  catch (error) { console.error('[todos] notification hook failed', error); }
  const desktop = hooks?.desktop ?? notifyDesktop;
  desktop(`To-do: ${row.title}`, message).catch(() => { /* desktop alerts are best effort */ });
  changed();
  return updated;
}

/** Starts every to-do whose time has come. Returns the ids it fired. */
export async function tickTodos(): Promise<string[]> {
  const due = getDb().prepare(`
    SELECT id FROM todo_items WHERE status != 'done' AND fired_at IS NULL AND due_at IS NOT NULL AND due_at <= ?
    ORDER BY due_at
  `).all(now().toISOString()) as { id: string }[];
  const fired: string[] = [];
  for (const { id } of due) {
    if (firing.has(id)) continue;
    try { await fireTodo(id, true); fired.push(id); }
    catch (error) { console.error('[todos] could not start', id, error); }
  }
  return fired;
}

/** A to-do left "starting" by a restart did not finish; mark it so the user can retry. */
export function recoverTodos(): number {
  return getDb().prepare(`
    UPDATE todo_items SET outcome = 'failed', outcome_detail = 'AI Space restarted while this was starting. Run it again.'
    WHERE outcome = 'firing'
  `).run().changes;
}

export function configureTodos(next: TodoHooks): void {
  hooks = next;
}

export function startTodos(): void {
  if (timer) return;
  recoverTodos();
  const tick = () => { tickTodos().catch((error) => console.error('[todos] tick failed', error)); };
  timer = setInterval(tick, TICK_MS);
  timer.unref?.();
  setTimeout(tick, 5_000).unref?.();
}

export function stopTodos(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

export function publicTodo(row: TodoRow) {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    action: row.action,
    prompt: row.prompt,
    dueAt: row.due_at,
    tabId: row.tab_id,
    sessionId: row.session_id,
    machineId: row.machine_id,
    permissionMode: row.permission_mode,
    status: row.status,
    done: row.status === 'done',
    doneAt: row.done_at,
    firedAt: row.fired_at,
    outcome: row.outcome,
    outcomeDetail: row.outcome_detail,
    resultSessionId: row.result_session_id,
    createdBySessionId: row.created_by_session_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function handler(fn: (req: any, res: any) => unknown) {
  return async (req: any, res: any, next: any) => {
    try { await fn(req, res); }
    catch (error) {
      if (error instanceof TodoError) res.status(error.status).json({ error: error.message });
      else next(error);
    }
  };
}

export function todosRouter(): Router {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  router.get('/', handler((_req, res) => res.json({ todos: listTodos().map(publicTodo) })));
  router.post('/', handler((req, res) => res.status(201).json(publicTodo(createTodo(validateTodoInput(req.body))))));
  router.post('/clear-done', handler((_req, res) => res.json({ removed: clearDoneTodos() })));
  router.patch('/:id', handler((req, res) => res.json(publicTodo(updateTodo(String(req.params.id), req.body)))));
  router.delete('/:id', handler((req, res) => { deleteTodo(String(req.params.id)); res.status(204).end(); }));
  router.post('/:id/run', handler(async (req, res) => res.json(publicTodo(await fireTodo(String(req.params.id))))));
  return router;
}
