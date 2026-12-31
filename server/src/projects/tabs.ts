import { getDb } from '../db/db';
import { getTabInjectors, type InjectorRef } from '../instructions/injectors';
import { v4 as uuid } from 'uuid';
import { DEFAULT_AGENT_POOL_IDS } from '../agents/agent-presets';
import type { TerminalRuntimeState } from '../nodes/sessions/sessions';

/**
 * Tabs are pages of the canvas, normally one per project.
 *
 * Every session and container belongs to exactly one tab. "General" is created
 * automatically, cannot be renamed or deleted, and acts as the guaranteed home
 * for anything left behind when another tab is removed.
 */

export interface Tab {
  id: string;
  name: string;
  position: number;
  is_general: number;
  context: string | null;
  note: string | null;
  folder_id: string | null;
  /** 1 when the space shows in the tab bar; closed spaces stay in the explorer. */
  is_open: number;
  copilot_project_id: string | null;
  copilot_project_path: string | null;
  agent_pool_mode: AgentPoolMode;
  created_at: string;
}

export type AgentPoolMode = 'all' | 'selected';

export interface TabFolder {
  id: string;
  name: string;
  position: number;
  is_collapsed: number;
  /** The folder this one sits in; null at the top level. */
  parent_id: string | null;
  created_at: string;
}

function ensureClosedCopilotProjectTabsTable(): void {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS closed_copilot_project_tabs (
      copilot_project_id TEXT PRIMARY KEY,
      closed_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);
}

export function isClosedCopilotProjectTab(copilotProjectId: string): boolean {
  ensureClosedCopilotProjectTabsTable();
  return !!getDb()
    .prepare('SELECT 1 FROM closed_copilot_project_tabs WHERE copilot_project_id = ?')
    .get(copilotProjectId);
}

export function reopenClosedCopilotProjectTab(copilotProjectId: string): boolean {
  ensureClosedCopilotProjectTabsTable();
  return getDb()
    .prepare('DELETE FROM closed_copilot_project_tabs WHERE copilot_project_id = ?')
    .run(copilotProjectId).changes > 0;
}

export function pruneClosedCopilotProjectTabs(existingCopilotProjectIds: string[]): number {
  ensureClosedCopilotProjectTabsTable();
  const db = getDb();
  const distinctIds = [...new Set(existingCopilotProjectIds)];
  if (distinctIds.length === 0) {
    return db.prepare('DELETE FROM closed_copilot_project_tabs').run().changes;
  }
  return db
    .prepare(
      `DELETE FROM closed_copilot_project_tabs
       WHERE copilot_project_id NOT IN (${distinctIds.map(() => '?').join(',')})`
    )
    .run(...distinctIds).changes;
}

export interface TabWithCounts extends Tab {
  session_count: number;
  container_count: number;
  /** Agent ids selected for this tab when agent_pool_mode is "selected". */
  agent_ids: string[];
  /** Skills written into every session on this tab. */
  skill_ids: string[];
  /** Repositories this project works in. */
  repo_ids: string[];
  /** Injectors written into every session on this tab, in order. */
  injectors: InjectorRef[];
}

export function getAllTabs(): TabWithCounts[] {
  const db = getDb();
  const tabs = db
    .prepare('SELECT * FROM tabs ORDER BY is_general DESC, position ASC, created_at ASC')
    .all() as Tab[];

  return tabs.map((tab) => ({
    ...tab,
    session_count: (
      db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE tab_id = ?').get(tab.id) as { c: number }
    ).c,
    container_count: (
      db.prepare('SELECT COUNT(*) AS c FROM containers WHERE tab_id = ?').get(tab.id) as { c: number }
    ).c,
    agent_ids: (
      db
        .prepare(
          `SELECT ta.agent_id FROM tab_agents ta
           JOIN agents a ON a.id = ta.agent_id
           WHERE ta.tab_id = ? ORDER BY a.name`
        )
        .all(tab.id) as { agent_id: string }[]
    ).map((r) => r.agent_id),
    skill_ids: (
      db
        .prepare(
          `SELECT ts.skill_id FROM tab_skills ts
           JOIN skills s ON s.id = ts.skill_id
           WHERE ts.tab_id = ? ORDER BY s.name`
        )
        .all(tab.id) as { skill_id: string }[]
    ).map((r) => r.skill_id),
    repo_ids: (
      db
        .prepare(
          `SELECT tr.repo_id FROM tab_repos tr
           JOIN repos r ON r.id = tr.repo_id
           WHERE tr.tab_id = ? ORDER BY r.name`
        )
        .all(tab.id) as { repo_id: string }[]
    ).map((r) => r.repo_id),
    injectors: getTabInjectors(tab.id),
  }));
}

export function getTab(id: string): TabWithCounts | null {
  return getAllTabs().find((t) => t.id === id) ?? null;
}

export function getGeneralTabId(): string {
  const db = getDb();
  const row = db.prepare('SELECT id FROM tabs WHERE is_general = 1').get() as { id: string };
  return row.id;
}

export function createTab(name: string, folderId: string | null = null): TabWithCounts {
  const db = getDb();
  const id = uuid();
  if (folderId !== null && !db.prepare('SELECT 1 FROM tab_folders WHERE id = ?').get(folderId)) {
    throw new Error('Folder not found');
  }
  const { next } = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS next FROM tabs').get() as {
    next: number;
  };
  const create = db.transaction(() => {
    db.prepare(
      `INSERT INTO tabs (id, name, position, agent_pool_mode, folder_id)
       VALUES (?, ?, ?, 'selected', ?)`
    ).run(id, name.trim(), next, folderId);
    const insert = db.prepare(
      `INSERT OR IGNORE INTO tab_agents (tab_id, agent_id)
       SELECT ?, id FROM agents WHERE id = ?`
    );
    for (const agentId of DEFAULT_AGENT_POOL_IDS) insert.run(id, agentId);
  });
  create();
  return getTab(id)!;
}

export type TabMutationError = 'not_found' | 'general_is_fixed';
export type TabFolderMutationError = 'not_found' | 'unknown_folder' | 'general_is_fixed';
export type FolderMoveError = 'not_found' | 'unknown_folder' | 'cycle';
export type TabOrderError =
  | { error: 'duplicate_ids'; duplicateIds: string[] }
  | { error: 'unknown_ids'; unknownIds: string[] }
  | { error: 'general_is_fixed'; detail: string }
  | { error: 'invalid_order'; detail: string };

export function reorderTabs(orderedIds: string[]): TabWithCounts[] | TabOrderError {
  const db = getDb();
  const current = db
    .prepare('SELECT id, is_general FROM tabs ORDER BY is_general DESC, position ASC, created_at ASC')
    .all() as Pick<Tab, 'id' | 'is_general'>[];
  const byId = new Map(current.map((tab) => [tab.id, tab]));
  const general = current.find((tab) => tab.is_general === 1);

  if (!general) {
    return { error: 'invalid_order', detail: 'No General tab exists.' };
  }

  const seen = new Set<string>();
  const duplicateIds = new Set<string>();
  for (const id of orderedIds) {
    if (seen.has(id)) duplicateIds.add(id);
    seen.add(id);
  }
  if (duplicateIds.size > 0) {
    return { error: 'duplicate_ids', duplicateIds: [...duplicateIds] };
  }

  const unknownIds = orderedIds.filter((id) => !byId.has(id));
  if (unknownIds.length > 0) {
    return { error: 'unknown_ids', unknownIds };
  }

  const generalIndex = orderedIds.indexOf(general.id);
  if (generalIndex > 0) {
    return {
      error: 'general_is_fixed',
      detail: 'General must remain the first tab.',
    };
  }

  const providedTail = orderedIds.filter((id) => id !== general.id);
  const missingTail = current
    .filter((tab) => tab.id !== general.id && !seen.has(tab.id))
    .map((tab) => tab.id);
  const finalIds = [general.id, ...providedTail, ...missingTail];

  const run = db.transaction(() => {
    const update = db.prepare('UPDATE tabs SET position = ? WHERE id = ?');
    finalIds.forEach((id, index) => update.run(index, id));
  });
  run();

  return getAllTabs();
}

/**
 * Set a tab's project-wide context.
 *
 * Available on every tab including General: only the *name* of General is
 * fixed, and a project brief for loose sessions is still worth having.
 */
export function setTabContext(id: string, context: string): TabWithCounts | 'not_found' {
  const db = getDb();
  if (!db.prepare('SELECT 1 FROM tabs WHERE id = ?').get(id)) return 'not_found';
  db.prepare('UPDATE tabs SET context = ? WHERE id = ?').run(context.trim() || null, id);
  return getTab(id)!;
}

export function setTabNote(id: string, note: string | null): TabWithCounts | 'not_found' {
  const db = getDb();
  if (!db.prepare('SELECT 1 FROM tabs WHERE id = ?').get(id)) return 'not_found';
  const normalized = typeof note === 'string' ? note.trim() || null : null;
  db.prepare('UPDATE tabs SET note = ? WHERE id = ?').run(normalized, id);
  return getTab(id)!;
}

export function getAllTabFolders(): TabFolder[] {
  return getDb()
    .prepare('SELECT * FROM tab_folders ORDER BY position ASC, created_at ASC')
    .all() as TabFolder[];
}

export function createTabFolder(name: string, parentId: string | null = null): TabFolder | 'unknown_folder' {
  const db = getDb();
  if (parentId !== null && !db.prepare('SELECT 1 FROM tab_folders WHERE id = ?').get(parentId)) {
    return 'unknown_folder';
  }
  const id = uuid();
  const { next } = db
    .prepare('SELECT COALESCE(MAX(position), 0) + 1 AS next FROM tab_folders')
    .get() as { next: number };
  db.prepare('INSERT INTO tab_folders (id, name, position, parent_id) VALUES (?, ?, ?, ?)').run(
    id,
    name.trim(),
    next,
    parentId
  );
  return db.prepare('SELECT * FROM tab_folders WHERE id = ?').get(id) as TabFolder;
}

/** Move a folder into another folder (or to the top level with null). */
export function moveTabFolder(id: string, parentId: string | null): TabFolder | FolderMoveError {
  const db = getDb();
  if (!db.prepare('SELECT 1 FROM tab_folders WHERE id = ?').get(id)) return 'not_found';
  if (parentId !== null) {
    const parentOf = db.prepare('SELECT parent_id FROM tab_folders WHERE id = ?');
    if (!parentOf.get(parentId)) return 'unknown_folder';
    // A folder can't go inside itself or anything below it.
    const seen = new Set<string>();
    for (let at: string | null = parentId; at !== null && !seen.has(at);) {
      if (at === id) return 'cycle';
      seen.add(at);
      at = (parentOf.get(at) as { parent_id: string | null } | undefined)?.parent_id ?? null;
    }
  }
  db.prepare('UPDATE tab_folders SET parent_id = ? WHERE id = ?').run(parentId, id);
  return db.prepare('SELECT * FROM tab_folders WHERE id = ?').get(id) as TabFolder;
}

export function renameTabFolder(id: string, name: string): TabFolder | 'not_found' {
  const db = getDb();
  const updated = db
    .prepare('UPDATE tab_folders SET name = ? WHERE id = ?')
    .run(name.trim(), id);
  if (updated.changes !== 1) return 'not_found';
  return db.prepare('SELECT * FROM tab_folders WHERE id = ?').get(id) as TabFolder;
}

export function setTabFolderCollapsed(
  id: string,
  isCollapsed: boolean
): TabFolder | 'not_found' {
  const db = getDb();
  const updated = db
    .prepare('UPDATE tab_folders SET is_collapsed = ? WHERE id = ?')
    .run(isCollapsed ? 1 : 0, id);
  if (updated.changes !== 1) return 'not_found';
  return db.prepare('SELECT * FROM tab_folders WHERE id = ?').get(id) as TabFolder;
}

export function deleteTabFolder(id: string): TabFolder[] | 'not_found' {
  const db = getDb();
  const run = db.transaction(() => {
    const folder = db.prepare('SELECT parent_id FROM tab_folders WHERE id = ?').get(id) as
      | { parent_id: string | null }
      | undefined;
    if (!folder) return false;
    // Nothing is lost: what was inside moves up one level.
    db.prepare('UPDATE tabs SET folder_id = ? WHERE folder_id = ?').run(folder.parent_id, id);
    db.prepare('UPDATE tab_folders SET parent_id = ? WHERE parent_id = ?').run(folder.parent_id, id);
    db.prepare('DELETE FROM tab_folders WHERE id = ?').run(id);
    return true;
  });
  if (!run()) return 'not_found';
  return getAllTabFolders();
}

export function reorderTabFolders(orderedIds: string[]): TabFolder[] | TabOrderError {
  const db = getDb();
  const current = db
    .prepare('SELECT id FROM tab_folders ORDER BY position ASC, created_at ASC')
    .all() as { id: string }[];
  const byId = new Set(current.map((folder) => folder.id));

  const seen = new Set<string>();
  const duplicateIds = new Set<string>();
  for (const id of orderedIds) {
    if (seen.has(id)) duplicateIds.add(id);
    seen.add(id);
  }
  if (duplicateIds.size > 0) {
    return { error: 'duplicate_ids', duplicateIds: [...duplicateIds] };
  }

  const unknownIds = orderedIds.filter((id) => !byId.has(id));
  if (unknownIds.length > 0) {
    return { error: 'unknown_ids', unknownIds };
  }

  const missing = current.filter((folder) => !seen.has(folder.id)).map((folder) => folder.id);
  const finalIds = [...orderedIds, ...missing];
  db.transaction(() => {
    const update = db.prepare('UPDATE tab_folders SET position = ? WHERE id = ?');
    finalIds.forEach((id, index) => update.run(index, id));
  })();
  return getAllTabFolders();
}

export function setTabFolder(
  tabId: string,
  folderId: string | null
): TabWithCounts | TabFolderMutationError {
  const db = getDb();
  const tab = db.prepare('SELECT is_general FROM tabs WHERE id = ?').get(tabId) as
    | { is_general: number }
    | undefined;
  if (!tab) return 'not_found';
  if (tab.is_general) return 'general_is_fixed';
  if (folderId !== null && !db.prepare('SELECT 1 FROM tab_folders WHERE id = ?').get(folderId)) {
    return 'unknown_folder';
  }
  db.prepare('UPDATE tabs SET folder_id = ? WHERE id = ?').run(folderId, tabId);
  return getTab(tabId)!;
}

/** Show a space in the tab bar or close it there; it stays in the explorer. */
export function setTabOpen(tabId: string, open: boolean): TabWithCounts | TabMutationError {
  const db = getDb();
  const tab = db.prepare('SELECT is_general FROM tabs WHERE id = ?').get(tabId) as
    | { is_general: number }
    | undefined;
  if (!tab) return 'not_found';
  if (tab.is_general && !open) return 'general_is_fixed';
  db.prepare('UPDATE tabs SET is_open = ? WHERE id = ?').run(open ? 1 : 0, tabId);
  return getTab(tabId)!;
}

/**
 * Pin or unpin a whole galaxy: every space inside it, at any depth, shows in
 * the tab bar or leaves it. Returns the spaces that were changed.
 */
export function setTabFolderPinned(folderId: string, pinned: boolean): TabWithCounts[] | 'not_found' {
  const db = getDb();
  const folders = db.prepare('SELECT id, parent_id FROM tab_folders').all() as
    { id: string; parent_id: string | null }[];
  if (!folders.some((folder) => folder.id === folderId)) return 'not_found';
  const inside = new Set([folderId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const folder of folders) {
      if (folder.parent_id && inside.has(folder.parent_id) && !inside.has(folder.id)) {
        inside.add(folder.id);
        grew = true;
      }
    }
  }
  const ids = [...inside];
  const changed = db
    .prepare(
      `SELECT id FROM tabs WHERE is_general = 0 AND is_open != ?
       AND folder_id IN (${ids.map(() => '?').join(',')})`
    )
    .all(pinned ? 1 : 0, ...ids) as { id: string }[];
  const update = db.prepare('UPDATE tabs SET is_open = ? WHERE id = ?');
  db.transaction(() => { for (const { id } of changed) update.run(pinned ? 1 : 0, id); })();
  return changed.map(({ id }) => getTab(id)!);
}

/**
 * Set the explicit list of agents a tab offers. An empty list means no agents.
 *
 * This narrows what can be assigned on the page rather than deleting anything,
 * so a project only shows the roles it actually uses.
 */
export function setTabAgents(id: string, agentIds: string[]): TabWithCounts | 'not_found' {
  const db = getDb();
  if (!db.prepare('SELECT 1 FROM tabs WHERE id = ?').get(id)) return 'not_found';

  const run = db.transaction(() => {
    db.prepare("UPDATE tabs SET agent_pool_mode = 'selected' WHERE id = ?").run(id);
    db.prepare('DELETE FROM tab_agents WHERE tab_id = ?').run(id);
    const insert = db.prepare(
      'INSERT OR IGNORE INTO tab_agents (tab_id, agent_id) VALUES (?, ?)'
    );
    for (const agentId of new Set(agentIds)) {
      // Silently skip ids that are not on the roster
      if (db.prepare('SELECT 1 FROM agents WHERE id = ?').get(agentId)) insert.run(id, agentId);
    }
  });
  run();

  return getTab(id)!;
}

/** Sessions on a tab, so their instructions can be rewritten together. */
export function getSessionIdsOnTab(tabId: string): string[] {
  const db = getDb();
  return (
    db.prepare('SELECT id FROM sessions WHERE tab_id = ?').all(tabId) as { id: string }[]
  ).map((r) => r.id);
}

/** The tab a session sits on, with its project context. */
export function getTabForSession(sessionId: string): TabWithCounts | null {
  const db = getDb();
  const row = db.prepare('SELECT tab_id FROM sessions WHERE id = ?').get(sessionId) as
    | { tab_id: string | null }
    | undefined;
  return row?.tab_id ? getTab(row.tab_id) : null;
}

export function renameTab(id: string, name: string): TabWithCounts | TabMutationError {
  const db = getDb();
  const tab = db.prepare('SELECT is_general FROM tabs WHERE id = ?').get(id) as
    | { is_general: number }
    | undefined;
  if (!tab) return 'not_found';
  if (tab.is_general) return 'general_is_fixed';

  db.prepare('UPDATE tabs SET name = ? WHERE id = ?').run(name.trim(), id);
  return getTab(id)!;
}

export type TabCloseAction = 'move' | 'terminate';
export type CompletedTabCloseAction = TabCloseAction | 'empty';

export interface TabCloseSession {
  id: string;
  status: 'idle' | 'running' | 'waiting';
  terminal_window_id: number | null;
  terminal_runtime_state: TerminalRuntimeState;
  copilot_app_managed: number;
}

export interface TabClosePlan {
  tabId: string;
  tabName: string;
  sessions: TabCloseSession[];
  containerIds: string[];
  flowIds: string[];
  activeFlowIds: string[];
  activeFlowSessionIds: string[];
}

export type TabCloseError =
  | { error: 'not_found'; detail: string }
  | { error: 'general_is_fixed'; detail: string }
  | { error: 'invalid_action'; detail: string }
  | { error: 'session_action_required'; detail: string; sessionCount: number }
  | {
      error: 'flow_action_required';
      detail: string;
      flowCount: number;
      activeFlowIds: string[];
    }
  | {
      error: 'sessions_changed';
      detail: string;
      expectedSessionIds: string[];
      currentSessionIds: string[];
    }
  | {
      error: 'flows_changed';
      detail: string;
      expectedFlowIds: string[];
      currentFlowIds: string[];
    }
  | { error: 'sessions_not_stopped'; detail: string; liveSessionIds: string[] }
  | { error: 'flows_not_stopped'; detail: string; activeFlowIds: string[] };

export interface TabDeletion {
  action: CompletedTabCloseAction;
  tabId: string;
  generalTabId: string;
  movedSessionIds: string[];
  terminatedSessionIds: string[];
  movedContainerIds: string[];
  deletedContainerIds: string[];
  removedLinkIds: string[];
  movedFlowIds: string[];
  deletedFlowIds: string[];
  tabs: TabWithCounts[];
}

/**
 * Read the exact project contents that a close operation will affect.
 */
export function getTabClosePlan(id: string): TabClosePlan | TabCloseError {
  const db = getDb();
  const tab = db.prepare('SELECT id, name, is_general FROM tabs WHERE id = ?').get(id) as
    | { id: string; name: string; is_general: number }
    | undefined;
  if (!tab) return { error: 'not_found', detail: 'Project tab not found.' };
  if (tab.is_general) {
    return {
      error: 'general_is_fixed',
      detail: 'General is the permanent default project and cannot be closed.',
    };
  }
  const flows = db.prepare(
    `SELECT f.id,
            CASE
              WHEN f.status IN ('running', 'paused')
                OR EXISTS (
                  SELECT 1 FROM agent_flow_runs r
                  WHERE r.flow_id = f.id AND r.status IN ('running', 'paused')
                )
              THEN 1 ELSE 0
            END AS active
     FROM agent_flows f
     WHERE f.tab_id = ?
     ORDER BY f.id`
  ).all(id) as { id: string; active: number }[];

  return {
    tabId: tab.id,
    tabName: tab.name,
    sessions: db
      .prepare(
        `SELECT id, status, terminal_window_id,
                terminal_runtime_state, copilot_app_managed
         FROM sessions
         WHERE tab_id = ? AND scheduled_agent_id IS NULL
         ORDER BY id`
      )
      .all(id) as TabCloseSession[],
    containerIds: (
      db.prepare('SELECT id FROM containers WHERE tab_id = ? ORDER BY id').all(id) as {
        id: string;
      }[]
    ).map((row) => row.id),
    flowIds: flows.map((row) => row.id),
    activeFlowIds: flows
      .filter((row) => row.active === 1)
      .map((row) => row.id),
    activeFlowSessionIds: (
      db.prepare(
        `SELECT DISTINCT n.session_id
         FROM agent_flow_node_runs nr
         JOIN agent_flow_runs r ON r.id = nr.run_id
         JOIN agent_flow_nodes n ON n.id = nr.node_id
         JOIN agent_flows f ON f.id = n.flow_id AND f.id = r.flow_id
         WHERE f.tab_id = ?
           AND r.status IN ('running', 'paused')
           AND nr.status = 'running'
         ORDER BY n.session_id`
      ).all(id) as { session_id: string }[]
    ).map((row) => row.session_id),
  };
}

function sameIds(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();
  return sortedLeft.every((id, index) => id === sortedRight[index]);
}

/**
 * Atomically close a project after the caller has made any required runtime
 * changes. A project containing sessions cannot be closed without an explicit
 * action, and destructive commits verify that the preflight session and flow
 * sets are still current after asynchronous runtime shutdown.
 */
export function closeTab(
  id: string,
  action?: TabCloseAction,
  expectedSessionIds?: string[],
  expectedFlowIds?: string[]
): TabDeletion | TabCloseError {
  ensureClosedCopilotProjectTabsTable();
  const db = getDb();
  const run = db.transaction((): TabDeletion | TabCloseError => {
    if (action !== undefined && action !== 'move' && action !== 'terminate') {
      return {
        error: 'invalid_action',
        detail: 'Session action must be either "move" or "terminate".',
      };
    }
    const plan = getTabClosePlan(id);
    if ('error' in plan) return plan;

    const currentSessionIds = plan.sessions.map((session) => session.id);
    if (currentSessionIds.length > 0 && !action) {
      return {
        error: 'session_action_required',
        detail: 'Choose whether to terminate the project sessions or move them to General.',
        sessionCount: currentSessionIds.length,
      };
    }
    if (plan.activeFlowIds.length > 0 && !action) {
      return {
        error: 'flow_action_required',
        detail:
          'This project has active flow runs. Move the project to General to keep them running, ' +
          'or terminate the project to cancel them safely.',
        flowCount: plan.flowIds.length,
        activeFlowIds: plan.activeFlowIds,
      };
    }
    if (
      action === 'terminate' &&
      expectedSessionIds &&
      !sameIds(currentSessionIds, expectedSessionIds)
    ) {
      return {
        error: 'sessions_changed',
        detail: 'The project sessions changed while it was closing. No project data was removed.',
        expectedSessionIds,
        currentSessionIds,
      };
    }
    if (
      action !== 'move' &&
      expectedFlowIds &&
      !sameIds(plan.flowIds, expectedFlowIds)
    ) {
      return {
        error: 'flows_changed',
        detail: 'The project flows changed while it was closing. No project data was removed.',
        expectedFlowIds,
        currentFlowIds: plan.flowIds,
      };
    }
    if (action === 'terminate') {
      const liveSessionIds = plan.sessions
        .filter(
          (session) =>
            session.status !== 'idle' ||
            session.terminal_runtime_state !== 'inactive'
        )
        .map((session) => session.id);
      if (liveSessionIds.length > 0) {
        return {
          error: 'sessions_not_stopped',
          detail: 'Every project session must be stopped before destructive close can commit.',
          liveSessionIds,
        };
      }
    }
    if (action !== 'move' && plan.activeFlowIds.length > 0) {
      return {
        error: 'flows_not_stopped',
        detail: 'Every active project flow must be cancelled and awaited before destructive close.',
        activeFlowIds: plan.activeFlowIds,
      };
    }

    const generalTabId = getGeneralTabId();
    const effectiveAction: CompletedTabCloseAction = action ?? 'empty';
    const closingTab = db.prepare(
      'SELECT copilot_project_id FROM tabs WHERE id = ?'
    ).get(id) as { copilot_project_id: string | null } | undefined;
    if (closingTab?.copilot_project_id) {
      db.prepare(
        `INSERT OR IGNORE INTO closed_copilot_project_tabs (copilot_project_id)
         VALUES (?)`
      ).run(closingTab.copilot_project_id);
    }
    const removedLinkIds =
      effectiveAction === 'terminate'
        ? (
            db
              .prepare(
                `SELECT id FROM context_links
                 WHERE source_session_id IN (SELECT id FROM sessions WHERE tab_id = ?)
                    OR target_session_id IN (SELECT id FROM sessions WHERE tab_id = ?)
                 ORDER BY id`
              )
              .all(id, id) as { id: string }[]
          ).map((row) => row.id)
        : [];

    // Scheduled agents' hidden identities go with the space; their agents become general.
    db.prepare('DELETE FROM sessions WHERE tab_id = ? AND scheduled_agent_id IS NOT NULL').run(id);
    if (effectiveAction !== 'terminate') {
      if (effectiveAction === 'move') {
        db.prepare(
          "UPDATE sessions SET tab_id = ?, updated_at = datetime('now') WHERE tab_id = ?"
        ).run(generalTabId, id);
      }
      db.prepare(
        "UPDATE containers SET tab_id = ?, updated_at = datetime('now') WHERE tab_id = ?"
      ).run(generalTabId, id);
      if (effectiveAction === 'move') {
        db.prepare(
          "UPDATE agent_flows SET tab_id = ?, updated_at = datetime('now') WHERE tab_id = ?"
        ).run(generalTabId, id);
        // Messaging rows cascade with their tab; keep them with the moved sessions.
        db.prepare('UPDATE message_channels SET tab_id = ? WHERE tab_id = ?').run(generalTabId, id);
        db.prepare('UPDATE session_messages SET tab_id = ? WHERE tab_id = ?').run(generalTabId, id);
        db.prepare('UPDATE doc_folders SET tab_id = ? WHERE tab_id = ?').run(generalTabId, id);
        db.prepare('UPDATE source_nodes SET tab_id = ? WHERE tab_id = ?').run(generalTabId, id);
        db.prepare('UPDATE todo_nodes SET tab_id = ? WHERE tab_id = ?').run(generalTabId, id);
      }
    } else {
      db.prepare('DELETE FROM sessions WHERE tab_id = ?').run(id);
      db.prepare('DELETE FROM containers WHERE tab_id = ?').run(id);
    }

    const deleted = db.prepare('DELETE FROM tabs WHERE id = ?').run(id);
    if (deleted.changes !== 1) throw new Error('Project tab disappeared while it was closing.');

    return {
      action: effectiveAction,
      tabId: id,
      generalTabId,
      movedSessionIds: effectiveAction === 'move' ? currentSessionIds : [],
      terminatedSessionIds: effectiveAction === 'terminate' ? currentSessionIds : [],
      movedContainerIds: effectiveAction === 'terminate' ? [] : plan.containerIds,
      deletedContainerIds: effectiveAction === 'terminate' ? plan.containerIds : [],
      removedLinkIds,
      movedFlowIds: effectiveAction === 'move' ? plan.flowIds : [],
      deletedFlowIds: effectiveAction === 'move' ? [] : plan.flowIds,
      tabs: getAllTabs(),
    };
  });

  return run();
}

/** Backward-compatible name for callers that still refer to tab deletion. */
export const deleteTab = closeTab;

export function cleanupClosedCopilotProjectTabs(): string[] {
  ensureClosedCopilotProjectTabsTable();
  const db = getDb();
  const closed = db.prepare(
    `SELECT t.id
     FROM tabs t
     JOIN closed_copilot_project_tabs c ON c.copilot_project_id = t.copilot_project_id
     WHERE t.is_general = 0
     ORDER BY t.position ASC, t.created_at ASC`
  ).all() as { id: string }[];
  const removed: string[] = [];
  for (const tab of closed) {
    const result = closeTab(tab.id, 'move');
    if (!('error' in result)) removed.push(tab.id);
  }
  return removed;
}

export interface SessionTabMove {
  /** Links dropped because the two ends no longer share a tab. */
  removedLinkIds: string[];
  /** True when the session was pulled out of a container left behind. */
  leftContainer: boolean;
}

/**
 * Move a session to another tab.
 *
 * A relationship that spans two tabs would keep sharing context while being
 * invisible on both pages, so those links are removed rather than left dangling.
 * Container membership is dropped for the same reason when the container stays
 * behind.
 */
export function moveSessionToTab(
  sessionId: string,
  tabId: string
): SessionTabMove | 'not_found' | 'unknown_tab' {
  const db = getDb();
  if (!db.prepare('SELECT 1 FROM sessions WHERE id = ?').get(sessionId)) return 'not_found';
  if (!db.prepare('SELECT 1 FROM tabs WHERE id = ?').get(tabId)) return 'unknown_tab';

  const stranded = db
    .prepare(
      `SELECT cl.id
       FROM context_links cl
       JOIN sessions other
         ON other.id = CASE
              WHEN cl.source_session_id = ? THEN cl.target_session_id
              ELSE cl.source_session_id
            END
       WHERE (cl.source_session_id = ? OR cl.target_session_id = ?)
         AND other.tab_id != ?`
    )
    .all(sessionId, sessionId, sessionId, tabId) as { id: string }[];

  const container = db
    .prepare(
      `SELECT c.id FROM sessions s
       JOIN containers c ON c.id = s.container_id
       WHERE s.id = ? AND c.tab_id != ?`
    )
    .get(sessionId, tabId) as { id: string } | undefined;

  const run = db.transaction(() => {
    for (const link of stranded) {
      db.prepare('DELETE FROM context_links WHERE id = ?').run(link.id);
    }
    if (container) {
      db.prepare('UPDATE sessions SET container_id = NULL WHERE id = ?').run(sessionId);
    }
    db.prepare("UPDATE sessions SET tab_id = ?, updated_at = datetime('now') WHERE id = ?").run(
      tabId,
      sessionId
    );
  });
  run();

  return { removedLinkIds: stranded.map((l) => l.id), leftContainer: !!container };
}

export interface ContainerTabMove {
  movedSessionIds: string[];
  removedLinkIds: string[];
}

/** Move a container and everything inside it to another tab. */
export function moveContainerToTab(
  containerId: string,
  tabId: string
): ContainerTabMove | 'not_found' | 'unknown_tab' {
  const db = getDb();
  if (!db.prepare('SELECT 1 FROM containers WHERE id = ?').get(containerId)) return 'not_found';
  if (!db.prepare('SELECT 1 FROM tabs WHERE id = ?').get(tabId)) return 'unknown_tab';

  const members = (
    db.prepare('SELECT id FROM sessions WHERE container_id = ?').all(containerId) as {
      id: string;
    }[]
  ).map((r) => r.id);

  const memberSet = new Set(members);
  const relatedLinks = members.length === 0
    ? []
    : db.prepare(
      `SELECT id, source_session_id, target_session_id
       FROM context_links
       WHERE source_session_id IN (${members.map(() => '?').join(',')})
          OR target_session_id IN (${members.map(() => '?').join(',')})`
    ).all(...members, ...members) as Array<{
      id: string;
      source_session_id: string;
      target_session_id: string;
    }>;
  const otherTab = db.prepare('SELECT tab_id FROM sessions WHERE id = ?');
  const removedLinkIds = relatedLinks.flatMap((link) => {
    if (memberSet.has(link.source_session_id) && memberSet.has(link.target_session_id)) return [];
    const outsideId = memberSet.has(link.source_session_id)
      ? link.target_session_id
      : link.source_session_id;
    const row = otherTab.get(outsideId) as { tab_id: string | null } | undefined;
    return row?.tab_id === tabId ? [] : [link.id];
  });

  db.transaction(() => {
    db.prepare('UPDATE containers SET tab_id = ? WHERE id = ?').run(tabId, containerId);
    db.prepare(
      "UPDATE sessions SET tab_id = ?, updated_at = datetime('now') WHERE container_id = ?"
    ).run(tabId, containerId);
    const remove = db.prepare('DELETE FROM context_links WHERE id = ?');
    for (const linkId of removedLinkIds) remove.run(linkId);
  })();

  return { movedSessionIds: members, removedLinkIds };
}
