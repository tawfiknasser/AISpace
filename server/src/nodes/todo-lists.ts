import { Router, type Request, type Response, type NextFunction } from 'express';
import { randomUUID } from 'crypto';
import { getDb } from '../db/db';
import { getSession, getSessionByToken, type SessionWithAgents } from './sessions/sessions';
import { canSessionsRelate } from '../relationships/context';
import { recordGraphEvent, type GraphEvent } from '../agents/graph-events';
import { cardStyleValue } from './node-style';
import { messagingChanged, setTodoListProvider } from '../teamwork/messaging';

/**
 * TODO nodes: a shared checklist on the map for sessions. Linked sessions add
 * items, claim them, and mark them done. The user can edit it too.
 * This is separate from the user's own to-do list (automation/todos.ts), which
 * sessions cannot reach. A TODO node never wakes anyone; use a work queue for that.
 */

export class TodoListError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export const TODO_ITEM_STATUSES = ['open', 'in_progress', 'done'] as const;
export type TodoItemStatus = typeof TODO_ITEM_STATUSES[number];

export interface TodoListRow {
  id: string;
  tab_id: string | null;
  name: string;
  description: string;
  position_x: number;
  position_y: number;
  card_size: string | null;
  card_color: string | null;
  created_by_session_id: string | null;
  created_at: string;
  updated_at: string;
}

interface LinkRow { list_id: string; session_id: string; created_at: string }

interface ItemRow {
  id: string;
  list_id: string;
  title: string;
  notes: string;
  status: TodoItemStatus;
  owner_session_id: string | null;
  added_by: string;
  created_at: string;
  updated_at: string;
  done_at: string | null;
}

export interface TodoListView extends TodoListRow {
  links: (LinkRow & { session_name: string })[];
  items: (ItemRow & { owner_name: string | null })[];
}

interface TodoListHooks {
  positionBeside(anchor: SessionWithAgents): { posX: number; posY: number };
  /** Called with the sessions whose instructions name a list that changed. */
  onSessionsChanged(sessionIds: string[]): void;
}

const MAX_LISTS_PER_TAB = 100;
const MAX_ITEMS = 300;
const MAX_NEW_ITEMS = 50;
const MAX_TITLE = 300;
const MAX_NOTES = 4_000;

let hooks: TodoListHooks | null = null;
const db = () => getDb();
const now = () => new Date().toISOString();
const nameOf = (id: string) => getSession(id)?.name ?? 'Deleted session';

function changed(sessionIds: string[] = []): void {
  messagingChanged();
  if (sessionIds.length === 0) return;
  try { hooks?.onSessionsChanged(sessionIds); } catch (error) {
    console.error('[todo-lists] Could not refresh session instructions:', error);
  }
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

function requireList(id: string): TodoListRow {
  const row = db().prepare('SELECT * FROM todo_nodes WHERE id = ?').get(id) as TodoListRow | undefined;
  if (!row) throw new TodoListError('TODO list not found.', 404);
  return row;
}

const linksOf = (id: string) =>
  db().prepare('SELECT * FROM todo_node_links WHERE list_id = ? ORDER BY created_at').all(id) as LinkRow[];
const itemsOf = (id: string) =>
  db().prepare('SELECT * FROM todo_node_items WHERE list_id = ? ORDER BY rowid').all(id) as ItemRow[];

function requireItem(listId: string, itemId: string): ItemRow {
  const row = db().prepare('SELECT * FROM todo_node_items WHERE id = ? AND list_id = ?').get(itemId, listId) as ItemRow | undefined;
  if (!row) throw new TodoListError('Item not found.', 404);
  return row;
}

export function getTodoList(id: string): TodoListView {
  return {
    ...requireList(id),
    links: linksOf(id).map((link) => ({ ...link, session_name: nameOf(link.session_id) })),
    items: itemsOf(id).map((item) => ({ ...item, owner_name: item.owner_session_id ? nameOf(item.owner_session_id) : null })),
  };
}

export function listTodoLists(): TodoListView[] {
  return (db().prepare('SELECT id FROM todo_nodes ORDER BY created_at').all() as { id: string }[]).map((row) => getTodoList(row.id));
}

export function todoListsForSession(sessionId: string): TodoListRow[] {
  return db().prepare(
    'SELECT t.* FROM todo_nodes t JOIN todo_node_links l ON l.list_id = t.id WHERE l.session_id = ? ORDER BY t.created_at'
  ).all(sessionId) as TodoListRow[];
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

function text(value: unknown, label: string, max: number, required = true): string {
  if (value === undefined || value === null) {
    if (required) throw new TodoListError(`${label} is required.`);
    return '';
  }
  if (typeof value !== 'string') throw new TodoListError(`${label} must be text.`);
  const trimmed = value.trim();
  if (required && !trimmed) throw new TodoListError(`${label} is required.`);
  if (trimmed.length > max) throw new TodoListError(`${label} can be at most ${max} characters.`, 413);
  return trimmed;
}

function statusOf(value: unknown): TodoItemStatus {
  if (!(TODO_ITEM_STATUSES as readonly unknown[]).includes(value)) {
    throw new TodoListError(`status must be one of: ${TODO_ITEM_STATUSES.join(', ')}.`);
  }
  return value as TodoItemStatus;
}

const position = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/** `{title, notes}`, or `{items: [{title, notes} | "title"]}` to add several at once. */
function newItems(body: Record<string, unknown>): { title: string; notes: string }[] {
  const raw = body.items === undefined ? [body] : body.items;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_NEW_ITEMS) {
    throw new TodoListError(`items must be a list of 1 to ${MAX_NEW_ITEMS} items.`);
  }
  return raw.map((item) => {
    const value = typeof item === 'string' ? { title: item } : (item ?? {}) as Record<string, unknown>;
    return { title: text(value.title, 'Title', MAX_TITLE), notes: text((value as Record<string, unknown>).notes, 'Notes', MAX_NOTES, false) };
  });
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

export function createTodoList(input: {
  name?: unknown; description?: unknown; tabId?: unknown; posX?: unknown; posY?: unknown; createdBySessionId?: string | null;
}): TodoListRow {
  const name = text(input.name ?? '', 'Name', 120, false) || 'TODO';
  const description = text(input.description, 'Description', MAX_NOTES, false);
  const tabId = input.tabId ?? null;
  if (tabId !== null && (typeof tabId !== 'string' || !db().prepare('SELECT 1 FROM tabs WHERE id = ?').get(tabId))) {
    throw new TodoListError('Choose an existing project.');
  }
  const count = (db().prepare('SELECT COUNT(*) AS n FROM todo_nodes WHERE tab_id IS ?').get(tabId) as { n: number }).n;
  if (count >= MAX_LISTS_PER_TAB) throw new TodoListError(`A project can have at most ${MAX_LISTS_PER_TAB} TODO lists.`, 409);
  const id = randomUUID();
  const timestamp = now();
  db().prepare(`
    INSERT INTO todo_nodes (id, tab_id, name, description, position_x, position_y, created_by_session_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, tabId, name, description, position(input.posX), position(input.posY), input.createdBySessionId ?? null, timestamp, timestamp);
  changed();
  return requireList(id);
}

export function updateTodoList(id: string, patch: Record<string, unknown>): TodoListView {
  const row = requireList(id);
  const sets: string[] = [];
  const values: unknown[] = [];
  const set = (column: string, value: unknown) => { sets.push(`${column} = ?`); values.push(value); };
  let content = false;
  if (patch.name !== undefined) {
    const name = text(patch.name, 'Name', 120);
    if (name !== row.name) { set('name', name); content = true; }
  }
  if (patch.description !== undefined) {
    const description = text(patch.description, 'Description', MAX_NOTES, false);
    if (description !== row.description) { set('description', description); content = true; }
  }
  for (const [key, column] of [['posX', 'position_x'], ['posY', 'position_y']] as const) {
    if (patch[key] === undefined) continue;
    if (typeof patch[key] !== 'number' || !Number.isFinite(patch[key])) throw new TodoListError('Position must be a number.');
    set(column, patch[key]);
  }
  for (const field of ['card_size', 'card_color'] as const) {
    if (patch[field] === undefined) continue;
    const result = cardStyleValue(field, patch[field]);
    if ('error' in result) throw new TodoListError(result.error);
    set(field, result.value);
  }
  if (sets.length > 0) {
    if (content) set('updated_at', now());
    db().prepare(`UPDATE todo_nodes SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
    changed(content ? linksOf(id).map((link) => link.session_id) : []);
  }
  return getTodoList(id);
}

export function deleteTodoList(id: string): void {
  requireList(id);
  const sessions = linksOf(id).map((link) => link.session_id);
  db().prepare('DELETE FROM todo_nodes WHERE id = ?').run(id);
  changed(sessions);
}

export function linkTodoList(id: string, sessionId: unknown): void {
  const row = requireList(id);
  if (typeof sessionId !== 'string') throw new TodoListError('sessionId is required.');
  const session = getSession(sessionId);
  if (!session) throw new TodoListError('Session not found.', 404);
  if (session.kind === 'document') throw new TodoListError('Connect a TODO list to a session, not a document.', 409);
  if (row.tab_id && session.tab_id !== row.tab_id) throw new TodoListError('The session must be in the same project as the TODO list.');
  const result = db().prepare('INSERT OR IGNORE INTO todo_node_links (list_id, session_id, created_at) VALUES (?, ?, ?)').run(id, sessionId, now());
  if (result.changes > 0) changed([sessionId]);
}

export function unlinkTodoList(id: string, sessionId: string): void {
  requireList(id);
  const result = db().prepare('DELETE FROM todo_node_links WHERE list_id = ? AND session_id = ?').run(id, sessionId);
  if (result.changes === 0) throw new TodoListError('Link not found.', 404);
  // What it was working on goes back to the list, so someone else can take it.
  db().prepare(`
    UPDATE todo_node_items SET status = 'open', owner_session_id = NULL, updated_at = ?
    WHERE list_id = ? AND owner_session_id = ? AND status = 'in_progress'
  `).run(now(), id, sessionId);
  changed([sessionId]);
}

export function addTodoItems(listId: string, items: { title: string; notes: string }[], addedBy: string): string[] {
  requireList(listId);
  const count = (db().prepare('SELECT COUNT(*) AS n FROM todo_node_items WHERE list_id = ?').get(listId) as { n: number }).n;
  if (count + items.length > MAX_ITEMS) throw new TodoListError(`A TODO list can hold at most ${MAX_ITEMS} items. Remove done ones first.`, 409);
  const insert = db().prepare(`
    INSERT INTO todo_node_items (id, list_id, title, notes, status, added_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'open', ?, ?, ?)
  `);
  const ids = db().transaction(() => items.map((item) => {
    const id = randomUUID();
    const timestamp = now();
    insert.run(id, listId, item.title, item.notes, addedBy, timestamp, timestamp);
    return id;
  }))();
  changed();
  return ids;
}

/**
 * Change an item. `actor` is the session making the change, or null for the user.
 * A session that starts an item owns it, and cannot change one another session is working on.
 */
export function updateTodoItem(listId: string, itemId: string, patch: Record<string, unknown>, actor: string | null): void {
  const item = requireItem(listId, itemId);
  if (actor && item.status === 'in_progress' && item.owner_session_id && item.owner_session_id !== actor) {
    throw new TodoListError(`${nameOf(item.owner_session_id)} is working on this item.`, 409);
  }
  const title = patch.title === undefined ? item.title : text(patch.title, 'Title', MAX_TITLE);
  const notes = patch.notes === undefined ? item.notes : text(patch.notes, 'Notes', MAX_NOTES, false);
  const status = patch.status === undefined ? item.status : statusOf(patch.status);
  let owner = item.owner_session_id;
  let doneAt = item.done_at;
  if (patch.status !== undefined && status !== item.status) {
    if (status === 'open') owner = null;
    else owner = actor ?? owner;
    doneAt = status === 'done' ? now() : null;
  }
  db().prepare(`
    UPDATE todo_node_items SET title = ?, notes = ?, status = ?, owner_session_id = ?, done_at = ?, updated_at = ? WHERE id = ?
  `).run(title, notes, status, owner, doneAt, now(), itemId);
  changed();
}

export function deleteTodoItem(listId: string, itemId: string, actor: string | null): void {
  const item = requireItem(listId, itemId);
  if (actor && item.status === 'in_progress' && item.owner_session_id && item.owner_session_id !== actor) {
    throw new TodoListError(`${nameOf(item.owner_session_id)} is working on this item.`, 409);
  }
  db().prepare('DELETE FROM todo_node_items WHERE id = ?').run(itemId);
  changed();
}

// ---------------------------------------------------------------------------
// Export and import
// ---------------------------------------------------------------------------

export interface TodoListSnapshot {
  name: string;
  description: string;
  position_x: number;
  position_y: number;
  card_size: string | null;
  card_color: string | null;
  session_keys: string[];
  items: { title: string; notes: string; done: boolean }[];
}

/** The space's TODO lists, with session ids swapped for the caller's keys. Who works on what is not kept. */
export function snapshotTodoLists(tabId: string, keyOf: (sessionId: string) => string | undefined): TodoListSnapshot[] {
  const rows = db().prepare('SELECT * FROM todo_nodes WHERE tab_id = ? ORDER BY created_at').all(tabId) as TodoListRow[];
  return rows.map((row) => ({
    name: row.name,
    description: row.description,
    position_x: row.position_x,
    position_y: row.position_y,
    card_size: row.card_size,
    card_color: row.card_color,
    session_keys: linksOf(row.id).map((link) => keyOf(link.session_id)).filter((key): key is string => !!key),
    items: itemsOf(row.id).map((item) => ({ title: item.title, notes: item.notes, done: item.status === 'done' })),
  }));
}

/** Check TODO lists read from a file; anything malformed is dropped or shortened. */
export function parseTodoListSnapshots(value: unknown): TodoListSnapshot[] {
  if (!Array.isArray(value)) return [];
  const short = (raw: unknown, max: number) => (typeof raw === 'string' ? raw.trim().slice(0, max) : '');
  return value.slice(0, MAX_LISTS_PER_TAB).filter((raw) => raw && typeof raw === 'object').map((raw: Record<string, unknown>) => {
    const style = (field: 'card_size' | 'card_color') => {
      const result = cardStyleValue(field, raw[field] ?? null);
      return 'error' in result ? null : result.value;
    };
    return {
      name: short(raw.name, 120) || 'TODO',
      description: short(raw.description, MAX_NOTES),
      position_x: position(raw.position_x),
      position_y: position(raw.position_y),
      card_size: style('card_size'),
      card_color: style('card_color'),
      session_keys: Array.isArray(raw.session_keys)
        ? raw.session_keys.filter((key): key is string => typeof key === 'string').slice(0, 500) : [],
      items: (Array.isArray(raw.items) ? raw.items.slice(0, MAX_ITEMS) : [])
        .filter((item) => item && typeof item === 'object')
        .map((item: Record<string, unknown>) => ({ title: short(item.title, MAX_TITLE), notes: short(item.notes, MAX_NOTES), done: item.done === true }))
        .filter((item) => item.title),
    };
  });
}

/** Add TODO lists to a space; session keys are turned back into ids with idOf. */
export function restoreTodoLists(tabId: string, lists: TodoListSnapshot[], idOf: (key: string) => string | undefined): void {
  if (lists.length === 0) return;
  const insert = db().prepare(`
    INSERT INTO todo_nodes (id, tab_id, name, description, position_x, position_y, card_size, card_color, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const link = db().prepare('INSERT OR IGNORE INTO todo_node_links (list_id, session_id, created_at) VALUES (?, ?, ?)');
  const addItem = db().prepare(`
    INSERT INTO todo_node_items (id, list_id, title, notes, status, added_by, created_at, updated_at, done_at) VALUES (?, ?, ?, ?, ?, 'Import', ?, ?, ?)
  `);
  const sessions = new Set<string>();
  for (const list of lists) {
    const id = randomUUID();
    const timestamp = now();
    insert.run(id, tabId, list.name, list.description, list.position_x, list.position_y, list.card_size, list.card_color, timestamp, timestamp);
    for (const item of list.items) {
      addItem.run(randomUUID(), id, item.title, item.notes, item.done ? 'done' : 'open', timestamp, timestamp, item.done ? timestamp : null);
    }
    for (const key of list.session_keys) {
      const session = getSession(idOf(key) ?? '');
      if (!session || session.kind === 'document') continue;
      link.run(id, session.id, timestamp);
      sessions.add(session.id);
    }
  }
  changed([...sessions]);
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

function handle(fn: (req: Request, res: Response) => unknown) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof TodoListError) res.status(error.status).json({ error: error.message });
      else next(error);
    }
  };
}

function param(req: Request, name: string): string {
  const raw = (req.params as Record<string, string | string[]>)[name];
  return Array.isArray(raw) ? raw[0] : raw;
}

export function todoListsRouter() {
  const router = Router();
  router.get('/', handle((_req, res) => res.json(listTodoLists())));
  router.post('/', handle((req, res) => {
    const { name, description, tabId, posX, posY } = req.body ?? {};
    res.status(201).json(getTodoList(createTodoList({ name, description, tabId, posX, posY }).id));
  }));
  router.get('/:id', handle((req, res) => res.json(getTodoList(param(req, 'id')))));
  router.patch('/:id', handle((req, res) => res.json(updateTodoList(param(req, 'id'), req.body ?? {}))));
  router.delete('/:id', handle((req, res) => { deleteTodoList(param(req, 'id')); res.json({ ok: true }); }));
  router.post('/:id/links', handle((req, res) => {
    linkTodoList(param(req, 'id'), req.body?.sessionId);
    res.status(201).json(getTodoList(param(req, 'id')));
  }));
  router.delete('/:id/links/:sessionId', handle((req, res) => {
    unlinkTodoList(param(req, 'id'), param(req, 'sessionId'));
    res.json(getTodoList(param(req, 'id')));
  }));
  router.post('/:id/items', handle((req, res) => {
    addTodoItems(param(req, 'id'), newItems(req.body ?? {}), 'You');
    res.status(201).json(getTodoList(param(req, 'id')));
  }));
  router.patch('/:id/items/:itemId', handle((req, res) => {
    updateTodoItem(param(req, 'id'), param(req, 'itemId'), req.body ?? {}, null);
    res.json(getTodoList(param(req, 'id')));
  }));
  router.delete('/:id/items/:itemId', handle((req, res) => {
    deleteTodoItem(param(req, 'id'), param(req, 'itemId'), null);
    res.json(getTodoList(param(req, 'id')));
  }));
  return router;
}

export function initTodoLists(value: TodoListHooks): void {
  hooks = value;
  setTodoListProvider(listTodoLists);
}

function agentView(id: string, sessionId: string) {
  const list = getTodoList(id);
  return {
    id: list.id,
    name: list.name,
    description: list.description,
    sessions: list.links.map((link) => ({ id: link.session_id, name: link.session_name })),
    items: list.items.map((item) => ({
      id: item.id, title: item.title, notes: item.notes, status: item.status,
      owner: item.owner_name, mine: item.owner_session_id === sessionId, added_by: item.added_by,
    })),
  };
}

/** Agent routes (session token): the TODO lists connected to you. */
export function agentTodoListsRouter(
  canManage: (ownerId: string, nodeId: string) => boolean,
  onGraphEvent: (event: GraphEvent) => void = () => {},
) {
  const router = Router();
  router.use((req, res, next) => {
    const token = req.get('X-CLI-Manager-Token')?.trim();
    const session = token ? getSessionByToken(token) : null;
    if (!session || session.kind === 'document') return res.status(401).json({ error: 'A valid AI Space session token is required.' });
    res.locals.todoSessionId = session.id;
    next();
  });
  const me = (res: Response): string => res.locals.todoSessionId;
  const mine = (req: Request, res: Response): string => {
    const id = param(req, 'id');
    if (!todoListsForSession(me(res)).some((list) => list.id === id)) {
      throw new TodoListError('TODO list not found, or it is not connected to you.', 404);
    }
    return id;
  };
  const checkLinkable = (self: string, id: string) => {
    if (id === self) return;
    if (!canManage(self, id)) throw new TodoListError(`You can only connect yourself and nodes you created. Ask the user to connect "${nameOf(id)}".`, 403);
    if (!canSessionsRelate(self, id)) throw new TodoListError('A boundary separates you from that session.', 403);
  };

  router.get('/', handle((_req, res) => {
    res.json({ lists: todoListsForSession(me(res)).map((list) => agentView(list.id, me(res))) });
  }));
  router.post('/', handle((req, res) => {
    const self = getSession(me(res))!;
    const { name, description, sessions, items } = req.body ?? {};
    if (sessions !== undefined && (!Array.isArray(sessions) || sessions.length > 20 || !sessions.every((id) => typeof id === 'string'))) {
      throw new TodoListError('sessions must be a list of up to 20 session ids.');
    }
    const others = [...new Set((sessions ?? []) as string[])].filter((id) => id !== self.id);
    for (const id of others) checkLinkable(self.id, id);
    const parsed = items === undefined ? [] : newItems({ items });
    const list = createTodoList({ name, description, tabId: self.tab_id ?? undefined, createdBySessionId: self.id, ...(hooks?.positionBeside(self) ?? {}) });
    try {
      for (const id of [self.id, ...others]) linkTodoList(list.id, id);
      if (parsed.length > 0) addTodoItems(list.id, parsed, self.name);
    } catch (error) {
      deleteTodoList(list.id);
      throw error;
    }
    try {
      onGraphEvent(recordGraphEvent({
        tab_id: self.tab_id ?? null, actor_session_id: self.id, actor_name: self.name,
        action: 'create_todo_list', target_id: list.id, target_name: list.name,
        summary: `created TODO list "${list.name}"`,
      }));
    } catch (error) {
      console.warn('[todo-lists] Could not record graph event:', error);
    }
    res.status(201).json(agentView(list.id, self.id));
  }));
  router.get('/:id', handle((req, res) => res.json(agentView(mine(req, res), me(res)))));
  router.post('/:id/links', handle((req, res) => {
    const id = mine(req, res);
    if (typeof req.body?.sessionId !== 'string') throw new TodoListError('sessionId is required.');
    checkLinkable(me(res), req.body.sessionId);
    linkTodoList(id, req.body.sessionId);
    res.status(201).json(agentView(id, me(res)));
  }));
  router.post('/:id/items', handle((req, res) => {
    const id = mine(req, res);
    addTodoItems(id, newItems(req.body ?? {}), getSession(me(res))!.name);
    res.status(201).json(agentView(id, me(res)));
  }));
  router.patch('/:id/items/:itemId', handle((req, res) => {
    const id = mine(req, res);
    updateTodoItem(id, param(req, 'itemId'), req.body ?? {}, me(res));
    res.json(agentView(id, me(res)));
  }));
  router.delete('/:id/items/:itemId', handle((req, res) => {
    const id = mine(req, res);
    deleteTodoItem(id, param(req, 'itemId'), me(res));
    res.json(agentView(id, me(res)));
  }));
  return router;
}
