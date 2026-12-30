import { randomUUID } from 'crypto';
import { getDb } from '../db/db';

/**
 * Injectors: short, named instructions the user writes once and injects into
 * sessions. A session can carry several, in order, each switched on or off.
 * A space (tab) can carry them too; those reach every session on the space.
 *
 * They are written into the session's instruction files, so the CLI reads them
 * whenever the session starts or wakes. Space injectors come first and the
 * session's own come last, so on a clash the session's rule wins.
 */

export const MAX_INJECTOR_NAME = 80;
export const MAX_INJECTOR_BODY = 8_000;
export const MAX_ATTACHED_INJECTORS = 20;

export interface Injector {
  id: string;
  name: string;
  body: string;
  created_at: string;
  updated_at: string;
  /** Sessions and spaces it is attached to. */
  session_count: number;
  space_count: number;
}

export interface InjectorRef {
  id: string;
  name: string;
  enabled: boolean;
}

export interface WorkspaceInjector {
  name: string;
  body: string;
  from: 'space' | 'session';
}

export class InjectorError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

function cleanName(value: unknown): string {
  if (typeof value !== 'string') throw new InjectorError('Give the injector a name.');
  const name = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name) throw new InjectorError('Give the injector a name.');
  if (name.length > MAX_INJECTOR_NAME) throw new InjectorError(`Keep the name under ${MAX_INJECTOR_NAME} characters.`);
  return name;
}

function cleanBody(value: unknown): string {
  if (typeof value !== 'string') throw new InjectorError('The injector needs some instructions.');
  const body = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  if (!body) throw new InjectorError('The injector needs some instructions.');
  if (body.length > MAX_INJECTOR_BODY) throw new InjectorError(`Keep the instructions under ${MAX_INJECTOR_BODY} characters.`);
  return body;
}

function assertNameFree(name: string, exceptId = ''): void {
  const clash = getDb().prepare('SELECT 1 FROM injectors WHERE name = ? COLLATE NOCASE AND id != ?').get(name, exceptId);
  if (clash) throw new InjectorError(`An injector named "${name}" already exists.`, 409);
}

const LIST_SQL = `
  SELECT i.*,
    (SELECT COUNT(*) FROM session_injectors si WHERE si.injector_id = i.id) AS session_count,
    (SELECT COUNT(*) FROM tab_injectors ti WHERE ti.injector_id = i.id) AS space_count
  FROM injectors i`;

export function listInjectors(): Injector[] {
  return getDb().prepare(`${LIST_SQL} ORDER BY i.name COLLATE NOCASE`).all() as Injector[];
}

export function getInjector(id: string): Injector | null {
  return (getDb().prepare(`${LIST_SQL} WHERE i.id = ?`).get(id) as Injector | undefined) ?? null;
}

function requireInjector(id: string): Injector {
  const injector = getInjector(id);
  if (!injector) throw new InjectorError('Injector not found.', 404);
  return injector;
}

export function createInjector(input: { name?: unknown; body?: unknown }): Injector {
  const name = cleanName(input?.name);
  const body = cleanBody(input?.body);
  assertNameFree(name);
  const id = randomUUID();
  const now = new Date().toISOString();
  getDb().prepare('INSERT INTO injectors (id, name, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, name, body, now, now);
  return requireInjector(id);
}

export function updateInjector(id: string, input: { name?: unknown; body?: unknown }): Injector {
  const current = requireInjector(id);
  const name = input?.name === undefined ? current.name : cleanName(input.name);
  const body = input?.body === undefined ? current.body : cleanBody(input.body);
  if (name !== current.name) assertNameFree(name, id);
  getDb().prepare('UPDATE injectors SET name = ?, body = ?, updated_at = ? WHERE id = ?')
    .run(name, body, new Date().toISOString(), id);
  return requireInjector(id);
}

/** Delete an injector everywhere. Returns the sessions whose instructions change. */
export function deleteInjector(id: string): string[] {
  requireInjector(id);
  const affected = sessionIdsUsingInjector(id);
  getDb().prepare('DELETE FROM injectors WHERE id = ?').run(id);
  return affected;
}

/** Sessions that get this injector, directly or through their space. */
export function sessionIdsUsingInjector(id: string): string[] {
  return (getDb().prepare(`
    SELECT session_id AS id FROM session_injectors WHERE injector_id = ?
    UNION
    SELECT s.id FROM sessions s JOIN tab_injectors ti ON ti.tab_id = s.tab_id WHERE ti.injector_id = ?
  `).all(id, id) as { id: string }[]).map((row) => row.id);
}

type Owner = 'session' | 'tab';
const TABLE: Record<Owner, { table: string; column: string }> = {
  session: { table: 'session_injectors', column: 'session_id' },
  tab: { table: 'tab_injectors', column: 'tab_id' },
};

function attached(owner: Owner, ownerId: string): InjectorRef[] {
  const { table, column } = TABLE[owner];
  return (getDb().prepare(`
    SELECT i.id, i.name, a.enabled FROM ${table} a JOIN injectors i ON i.id = a.injector_id
    WHERE a.${column} = ? ORDER BY a.position, i.name COLLATE NOCASE
  `).all(ownerId) as { id: string; name: string; enabled: number }[])
    .map((row) => ({ id: row.id, name: row.name, enabled: row.enabled === 1 }));
}

/** Validate a full ordered list like [{ id, enabled }] from the app. */
function readList(value: unknown): { id: string; enabled: boolean }[] {
  if (!Array.isArray(value)) throw new InjectorError('injectors must be a list of { id, enabled }.');
  const seen = new Set<string>();
  const items: { id: string; enabled: boolean }[] = [];
  for (const item of value) {
    const id = typeof item === 'string' ? item : item && typeof item === 'object' ? (item as any).id : null;
    if (typeof id !== 'string' || !id) throw new InjectorError('Each injector needs an id.');
    if (seen.has(id)) continue;
    seen.add(id);
    const enabled = typeof item === 'object' && item !== null && (item as any).enabled === false ? false : true;
    if (!getDb().prepare('SELECT 1 FROM injectors WHERE id = ?').get(id)) throw new InjectorError('Injector not found.', 404);
    items.push({ id, enabled });
  }
  if (items.length > MAX_ATTACHED_INJECTORS) throw new InjectorError(`Attach at most ${MAX_ATTACHED_INJECTORS} injectors.`);
  return items;
}

function replace(owner: Owner, ownerId: string, value: unknown): InjectorRef[] {
  const items = readList(value);
  const { table, column } = TABLE[owner];
  const db = getDb();
  db.transaction(() => {
    db.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(ownerId);
    const insert = db.prepare(`INSERT INTO ${table} (${column}, injector_id, position, enabled) VALUES (?, ?, ?, ?)`);
    items.forEach((item, index) => insert.run(ownerId, item.id, index, item.enabled ? 1 : 0));
  })();
  return attached(owner, ownerId);
}

export const getSessionInjectors = (sessionId: string) => attached('session', sessionId);
export const getTabInjectors = (tabId: string) => attached('tab', tabId);
export const setSessionInjectors = (sessionId: string, value: unknown) => replace('session', sessionId, value);
export const setTabInjectors = (tabId: string, value: unknown) => replace('tab', tabId, value);

/** Drop choices whose injector no longer exists (a saved template can outlive one). */
export function existingInjectorChoices(value: unknown): { id: string; enabled: boolean }[] {
  if (!Array.isArray(value)) return [];
  const exists = getDb().prepare('SELECT 1 FROM injectors WHERE id = ?');
  return value.flatMap((item) => (item && typeof item === 'object' && typeof item.id === 'string' && exists.get(item.id)
    ? [{ id: item.id as string, enabled: item.enabled !== false }] : [])).slice(0, MAX_ATTACHED_INJECTORS);
}

export function copySessionInjectors(fromSessionId: string, toSessionId: string): void {
  getDb().prepare(`
    INSERT OR IGNORE INTO session_injectors (session_id, injector_id, position, enabled)
    SELECT ?, injector_id, position, enabled FROM session_injectors WHERE session_id = ?
  `).run(toSessionId, fromSessionId);
}

/**
 * The switched-on injectors a session gets, in the order they are written:
 * the space's first, then the session's own. An injector on both is written
 * once, in the session's place.
 */
export function injectorsForSession(sessionId: string): WorkspaceInjector[] {
  const db = getDb();
  const row = db.prepare('SELECT tab_id FROM sessions WHERE id = ?').get(sessionId) as { tab_id: string | null } | undefined;
  if (!row) return [];
  const own = getSessionInjectors(sessionId);
  const ownIds = new Set(own.map((ref) => ref.id));
  const space = row.tab_id ? getTabInjectors(row.tab_id).filter((ref) => !ownIds.has(ref.id)) : [];
  const body = db.prepare('SELECT body FROM injectors WHERE id = ?');
  const pick = (refs: InjectorRef[], from: WorkspaceInjector['from']) => refs
    .filter((ref) => ref.enabled)
    .map((ref) => ({ name: ref.name, body: (body.get(ref.id) as { body: string }).body, from }));
  return [...pick(space, 'space'), ...pick(own, 'session')];
}

/** The instruction-file section, or '' when nothing is injected. */
export function renderInjectorSection(injectors: WorkspaceInjector[] | undefined): string {
  if (!injectors?.length) return '';
  let md = '## Injected instructions\n\n';
  md += 'The user injected these instructions into this session. Follow them. ';
  md += 'If two of them disagree, the later one wins.\n\n';
  for (const injector of injectors) {
    md += `### ${injector.name}${injector.from === 'space' ? ' (for every session in this space)' : ''}\n\n`;
    md += `${injector.body}\n\n`;
  }
  return md;
}

/** A message that hands the session its injectors right away, for a session already running. */
export function injectorMessage(sessionId: string): string | null {
  const injectors = injectorsForSession(sessionId);
  if (injectors.length === 0) return null;
  return [
    'The user injected these instructions into this session. Follow them from now on, for the rest of this session.',
    'If two of them disagree, the later one wins. Do not reply to this message; just follow it.',
    '',
    ...injectors.flatMap((injector) => [`### ${injector.name}`, '', injector.body, '']),
  ].join('\n').trim();
}
