import { getDb } from '../db/db';
import { v4 as uuid } from 'uuid';

/**
 * Skills are reusable instruction files attached to a project.
 *
 * The session's CLI finds them in its workspace, next to the agent files AI
 * Space writes: Copilot in `.github/skills/<slug>/SKILL.md`, Claude Code in
 * `.claude/skills/<slug>/SKILL.md`. A skill
 * selected on a tab is written into every session workspace on that tab, so the
 * whole project gains the capability at once.
 */

export interface Skill {
  id: string;
  name: string;
  description: string | null;
  content: string | null;
  created_at: string;
  updated_at: string;
}

export interface SkillFields {
  name: string;
  description?: string | null;
  content?: string | null;
}

/** Directory name both CLIs expect, kept unique across the library. */
export function skillSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'skill'
  );
}

function uniqueSkillId(name: string): string {
  const db = getDb();
  const base = `skill-${skillSlug(name)}`;
  let candidate = base;
  let n = 2;
  while (db.prepare('SELECT 1 FROM skills WHERE id = ?').get(candidate)) {
    candidate = `${base}-${n++}`;
  }
  return candidate;
}

export function getAllSkills(): Skill[] {
  const db = getDb();
  return db.prepare('SELECT * FROM skills ORDER BY name').all() as Skill[];
}

export function getSkill(id: string): Skill | null {
  const db = getDb();
  return (db.prepare('SELECT * FROM skills WHERE id = ?').get(id) as Skill) ?? null;
}

export function createSkill(fields: SkillFields): Skill {
  const db = getDb();
  const id = uniqueSkillId(fields.name);
  db.prepare(
    'INSERT INTO skills (id, name, description, content) VALUES (?, ?, ?, ?)'
  ).run(id, fields.name.trim(), fields.description ?? null, fields.content ?? null);
  return getSkill(id)!;
}

export function updateSkill(id: string, updates: Partial<SkillFields>): Skill | null {
  const db = getDb();
  if (!db.prepare('SELECT 1 FROM skills WHERE id = ?').get(id)) return null;

  const columns: string[] = [];
  const values: unknown[] = [];
  for (const key of ['name', 'description', 'content'] as const) {
    const value = updates[key];
    if (value === undefined) continue;
    columns.push(`${key} = ?`);
    values.push(typeof value === 'string' ? value.trim() || null : value);
  }
  if (columns.length === 0) return getSkill(id);

  columns.push("updated_at = datetime('now')");
  values.push(id);
  db.prepare(`UPDATE skills SET ${columns.join(', ')} WHERE id = ?`).run(...values);
  return getSkill(id);
}

export function deleteSkill(id: string): boolean {
  const db = getDb();
  return db.prepare('DELETE FROM skills WHERE id = ?').run(id).changes > 0;
}

// --- Per-tab selection ---

export function getTabSkillIds(tabId: string): string[] {
  const db = getDb();
  return (
    db
      .prepare(
        `SELECT ts.skill_id FROM tab_skills ts
         JOIN skills s ON s.id = ts.skill_id
         WHERE ts.tab_id = ? ORDER BY s.name`
      )
      .all(tabId) as { skill_id: string }[]
  ).map((r) => r.skill_id);
}

/** Replace the skills a tab offers. Unknown ids are ignored. */
export function setTabSkills(tabId: string, skillIds: string[]): string[] {
  const db = getDb();
  const run = db.transaction(() => {
    db.prepare('DELETE FROM tab_skills WHERE tab_id = ?').run(tabId);
    const insert = db.prepare(
      'INSERT OR IGNORE INTO tab_skills (tab_id, skill_id) VALUES (?, ?)'
    );
    for (const skillId of new Set(skillIds)) {
      if (db.prepare('SELECT 1 FROM skills WHERE id = ?').get(skillId)) insert.run(tabId, skillId);
    }
  });
  run();
  return getTabSkillIds(tabId);
}

/** The skills attached to a session's tab, ready to be written to disk. */
export function getSkillsForSession(sessionId: string): Skill[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT sk.* FROM sessions s
       JOIN tab_skills ts ON ts.tab_id = s.tab_id
       JOIN skills sk ON sk.id = ts.skill_id
       WHERE s.id = ?
       ORDER BY sk.name`
    )
    .all(sessionId) as Skill[];
}

/** Tabs offering a skill, so their sessions can be refreshed after an edit. */
export function getSessionIdsUsingSkill(skillId: string): string[] {
  const db = getDb();
  return (
    db
      .prepare(
        `SELECT s.id FROM sessions s
         JOIN tab_skills ts ON ts.tab_id = s.tab_id
         WHERE ts.skill_id = ?`
      )
      .all(skillId) as { id: string }[]
  ).map((r) => r.id);
}
