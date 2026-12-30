import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFile, execFileSync } from 'child_process';
import { promisify } from 'util';
import { getDb } from '../db/db';
import { v4 as uuid } from 'uuid';
import { SKILLS_DIR } from '../cli/session-cli';

const run = promisify(execFile);

/**
 * Repositories linked to a project.
 *
 * Adding one gives a tab its first base context without the user typing it out:
 * AI Space reads the repo's instruction files and README, and imports the
 * agents and skills the repo already ships under `.github/` or `.claude/`. Those
 * become part of the shared library, so a repo added once can be attached to any
 * later tab.
 */

/** Where a repo keeps its instructions for AI CLIs; the first one found is used. */
export const REPO_INSTRUCTION_FILES = ['.github/copilot-instructions.md', 'AGENTS.md', 'CLAUDE.md'];

/** Copilot's folder first: when both have an agent or skill of one name, it wins. */
const REPO_AGENT_FOLDERS = [
  { dir: '.github/agents', extension: '.agent.md' },
  { dir: '.claude/agents', extension: '.md' },
];

export interface Repo {
  id: string;
  name: string;
  /** Local path, or the canonical URL for a remote repository. */
  repo_path: string;
  source: 'local' | 'ado' | 'github';
  remote_url: string | null;
  base_context: string | null;
  created_at: string;
  last_used_at: string;
}

export interface DiscoveredAgent {
  name: string;
  description: string | null;
  body: string;
}

export interface DiscoveredSkill {
  name: string;
  description: string | null;
  body: string;
}

export interface RepoScan {
  name: string;
  source: 'local' | 'ado' | 'github';
  canonical: string;
  remoteUrl: string | null;
  baseContext: string;
  agents: DiscoveredAgent[];
  skills: DiscoveredSkill[];
}

export type RepoRef =
  | { kind: 'local'; path: string }
  | { kind: 'ado'; org: string; project: string; repo: string; url: string }
  | { kind: 'github'; owner: string; repo: string; url: string };

/**
 * Work out what the user pasted.
 *
 * A path and a URL are both reasonable ways to name a repository, so both are
 * accepted and the difference only decides how the contents are read.
 */
export function parseRepoRef(input: string): RepoRef | 'unsupported' {
  const raw = input.trim().replace(/\/+$/, '');

  if (/^https?:\/\//i.test(raw)) {
    const url = raw.replace(/\.git$/i, '');

    // https://dev.azure.com/{org}/{project}/_git/{repo}
    const ado = /^https?:\/\/dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/?#]+)/i.exec(url);
    if (ado) {
      return {
        kind: 'ado',
        org: decodeURIComponent(ado[1]),
        project: decodeURIComponent(ado[2]),
        repo: decodeURIComponent(ado[3]),
        url,
      };
    }

    // https://{org}.visualstudio.com/{project}/_git/{repo}
    const legacy = /^https?:\/\/([^.]+)\.visualstudio\.com\/([^/]+)\/_git\/([^/?#]+)/i.exec(url);
    if (legacy) {
      return {
        kind: 'ado',
        org: decodeURIComponent(legacy[1]),
        project: decodeURIComponent(legacy[2]),
        repo: decodeURIComponent(legacy[3]),
        url,
      };
    }

    const gh = /^https?:\/\/github\.com\/([^/]+)\/([^/?#]+)/i.exec(url);
    if (gh) {
      return { kind: 'github', owner: gh[1], repo: gh[2], url };
    }

    return 'unsupported';
  }

  return { kind: 'local', path: resolveRepoPath(raw) };
}

/** Expand ~ so a pasted path behaves the way it does in a shell. */
export function resolveRepoPath(input: string): string {
  const trimmed = input.trim();
  const expanded = trimmed.startsWith('~')
    ? path.join(os.homedir(), trimmed.slice(1))
    : trimmed;
  return path.resolve(expanded);
}

/** Split YAML-ish frontmatter from a markdown body. */
function parseFrontmatter(text: string): { fields: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!match) return { fields: {}, body: text };

  const fields: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    fields[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  return { fields, body: match[2].trim() };
}

function readIfPresent(file: string, limit = 4000): string | null {
  try {
    if (!fs.existsSync(file)) return null;
    const text = fs.readFileSync(file, 'utf8').trim();
    return text.length > limit ? text.slice(0, limit) + '\n\n…(truncated)' : text;
  } catch {
    return null;
  }
}

function gitRemote(repoPath: string): string | null {
  try {
    return (
      execFileSync('git', ['-C', repoPath, 'config', '--get', 'remote.origin.url'], {
        encoding: 'utf8',
        timeout: 5000,
      }).trim() || null
    );
  } catch {
    return null;
  }
}

/**
 * A repository's contents, however it is reached.
 *
 * Local repositories are read from disk; remote ones through their provider's
 * API. Keeping the three behind one small interface means the scan itself —
 * which files matter and how they are parsed — is written once.
 */
interface RepoReader {
  /** File contents, or null when the file does not exist. */
  read(repoPath: string): Promise<string | null>;
  /** Paths directly under a directory, or [] when it does not exist. */
  list(dirPath: string): Promise<string[]>;
}

const NETWORK_TIMEOUT_MS = 15000;

function localReader(root: string): RepoReader {
  return {
    async read(repoPath) {
      return readIfPresent(path.join(root, repoPath), 20000);
    },
    async list(dirPath) {
      const dir = path.join(root, dirPath);
      try {
        if (!fs.existsSync(dir)) return [];
        return fs.readdirSync(dir).map((entry) => `${dirPath}/${entry}`);
      } catch {
        return [];
      }
    },
  };
}

/**
 * Azure DevOps access via the Azure CLI, scoped to the ADO resource.
 *
 * Spawned asynchronously: the CLI performs network I/O and can take seconds,
 * which would otherwise block every other request and the WebSocket with it.
 */
async function adoToken(): Promise<string | null> {
  try {
    const { stdout } = await run(
      'az',
      [
        'account', 'get-access-token',
        '--resource', '499b84ac-1321-427f-aa17-267ca6975798',
        '--query', 'accessToken', '-o', 'tsv',
      ],
      { timeout: 20000, maxBuffer: 1024 * 1024 }
    );
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

function adoReader(ref: Extract<RepoRef, { kind: 'ado' }>, token: string): RepoReader {
  const base =
    `https://dev.azure.com/${encodeURIComponent(ref.org)}/` +
    `${encodeURIComponent(ref.project)}/_apis/git/repositories/` +
    `${encodeURIComponent(ref.repo)}/items`;
  const headers = { Authorization: `Bearer ${token}` };

  return {
    async read(repoPath) {
      const url =
        `${base}?path=${encodeURIComponent('/' + repoPath)}` +
        `&api-version=7.1&includeContent=true&$format=json`;
      try {
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS) });
        if (!res.ok) return null;
        const body = (await res.json()) as { content?: string };
        const text = (body.content ?? '').trim();
        return text ? text.slice(0, 20000) : null;
      } catch {
        return null;
      }
    },
    async list(dirPath) {
      const url =
        `${base}?scopePath=${encodeURIComponent('/' + dirPath)}` +
        `&recursionLevel=Full&api-version=7.1`;
      try {
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS) });
        if (!res.ok) return [];
        const body = (await res.json()) as { value?: { path: string }[] };
        return (body.value ?? [])
          .map((i) => i.path.replace(/^\//, ''))
          .filter((p) => p !== dirPath);
      } catch {
        return [];
      }
    },
  };
}

/** GitHub access is delegated to the gh CLI so its existing auth is reused. */
function githubReader(ref: Extract<RepoRef, { kind: 'github' }>): RepoReader {
  const api = async (route: string) => {
    const { stdout } = await run('gh', ['api', route], {
      timeout: NETWORK_TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
    });
    return stdout;
  };

  return {
    async read(repoPath) {
      try {
        const body = JSON.parse(
          await api(`repos/${ref.owner}/${ref.repo}/contents/${repoPath}`)
        ) as { content?: string; encoding?: string };
        if (!body.content) return null;
        const text = Buffer.from(body.content, 'base64').toString('utf8').trim();
        return text ? text.slice(0, 20000) : null;
      } catch {
        return null;
      }
    },
    async list(dirPath) {
      try {
        const body = JSON.parse(
          await api(`repos/${ref.owner}/${ref.repo}/contents/${dirPath}`)
        ) as { path: string }[];
        return Array.isArray(body) ? body.map((i) => i.path) : [];
      } catch {
        return [];
      }
    },
  };
}

/**
 * Read what a repository already documents about itself.
 *
 * Only the conventional locations are consulted — the instruction files Copilot
 * and Claude Code themselves read, plus the README — so the base context is what the repo already
 * tells contributors rather than a guess.
 */
async function scanWith(
  reader: RepoReader,
  name: string,
  source: RepoScan['source'],
  canonical: string,
  remoteUrl: string | null
): Promise<RepoScan> {
  const parts: string[] = [];

  let instructions: string | null = null;
  for (const file of REPO_INSTRUCTION_FILES) instructions ??= await reader.read(file);
  if (instructions) parts.push(`### Repository instructions\n\n${trimTo(instructions, 4000)}`);

  const readme = await reader.read('README.md');
  if (readme) parts.push(`### README\n\n${trimTo(readme, 2000)}`);

  const agents: DiscoveredAgent[] = [];
  for (const { dir, extension } of REPO_AGENT_FOLDERS) {
    for (const entry of await reader.list(dir)) {
      if (!entry.endsWith(extension)) continue;
      const raw = await reader.read(entry);
      if (!raw) continue;
      const { fields, body } = parseFrontmatter(raw);
      const name = fields.name || path.basename(entry, extension);
      if (!agents.some((agent) => agent.name === name)) agents.push({ name, description: fields.description || null, body });
    }
  }

  // Providers list differently: a recursive listing already contains the
  // SKILL.md paths, a shallow one only the slug directories. Prefer the files
  // when present, so a deep tree does not turn into a request per entry.
  const candidates: string[] = [];
  for (const dir of [SKILLS_DIR.copilot, SKILLS_DIR.claude]) {
    const entries = await reader.list(dir);
    const files = entries.filter((e) => e.endsWith('SKILL.md'));
    candidates.push(...(files.length > 0 ? files : entries.map((e) => `${e}/SKILL.md`)));
  }

  const skills: DiscoveredSkill[] = [];
  for (const file of [...new Set(candidates)]) {
    const raw = await reader.read(file);
    if (!raw) continue;
    const { fields, body } = parseFrontmatter(raw);
    const name = fields.name || path.basename(path.dirname(file));
    if (!skills.some((skill) => skill.name === name)) skills.push({ name, description: fields.description || null, body });
  }

  return { name, source, canonical, remoteUrl, baseContext: parts.join('\n\n'), agents, skills };
}

function trimTo(text: string, limit: number): string {
  return text.length > limit ? text.slice(0, limit) + '\n\n…(truncated)' : text;
}

export type ScanFailure =
  | 'not_found'
  | 'not_a_directory'
  | 'unsupported_url'
  | 'ado_auth_unavailable'
  | 'remote_unreadable';

export async function scanRepo(input: string): Promise<RepoScan | ScanFailure> {
  const ref = parseRepoRef(input);
  if (ref === 'unsupported') return 'unsupported_url';

  if (ref.kind === 'local') {
    if (!fs.existsSync(ref.path)) return 'not_found';
    if (!fs.statSync(ref.path).isDirectory()) return 'not_a_directory';
    return scanWith(
      localReader(ref.path),
      path.basename(ref.path),
      'local',
      ref.path,
      gitRemote(ref.path)
    );
  }

  if (ref.kind === 'ado') {
    const token = await adoToken();
    if (!token) return 'ado_auth_unavailable';
    const scan = await scanWith(adoReader(ref, token), ref.repo, 'ado', ref.url, ref.url);
    // Nothing readable at all means the repo or the permissions are wrong,
    // which is worth reporting rather than storing an empty entry
    if (!scan.baseContext && scan.agents.length === 0 && scan.skills.length === 0) {
      return 'remote_unreadable';
    }
    return scan;
  }

  const scan = await scanWith(githubReader(ref), ref.repo, 'github', ref.url, ref.url);
  if (!scan.baseContext && scan.agents.length === 0 && scan.skills.length === 0) {
    return 'remote_unreadable';
  }
  return scan;
}

// --- Library ---

export function getAllRepos(): Repo[] {
  const db = getDb();
  return db.prepare('SELECT * FROM repos ORDER BY last_used_at DESC').all() as Repo[];
}

export function getRepo(id: string): Repo | null {
  const db = getDb();
  return (db.prepare('SELECT * FROM repos WHERE id = ?').get(id) as Repo) ?? null;
}

export function getRepoByPath(repoPath: string): Repo | null {
  const db = getDb();
  return (db.prepare('SELECT * FROM repos WHERE repo_path = ?').get(repoPath) as Repo) ?? null;
}

export function upsertRepo(scan: RepoScan): Repo {
  const db = getDb();
  const existing = getRepoByPath(scan.canonical);

  if (existing) {
    db.prepare(
      `UPDATE repos SET name = ?, source = ?, remote_url = ?, base_context = ?,
                        last_used_at = datetime('now')
       WHERE id = ?`
    ).run(scan.name, scan.source, scan.remoteUrl, scan.baseContext || null, existing.id);
    return getRepo(existing.id)!;
  }

  const id = uuid();
  db.prepare(
    'INSERT INTO repos (id, name, repo_path, source, remote_url, base_context) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, scan.name, scan.canonical, scan.source, scan.remoteUrl, scan.baseContext || null);
  return getRepo(id)!;
}

export function deleteRepo(id: string): boolean {
  const db = getDb();
  return db.prepare('DELETE FROM repos WHERE id = ?').run(id).changes > 0;
}

export function touchRepo(id: string): void {
  const db = getDb();
  db.prepare("UPDATE repos SET last_used_at = datetime('now') WHERE id = ?").run(id);
}

// --- Per-tab attachment ---

export function getTabRepoIds(tabId: string): string[] {
  const db = getDb();
  return (
    db
      .prepare(
        `SELECT tr.repo_id FROM tab_repos tr
         JOIN repos r ON r.id = tr.repo_id
         WHERE tr.tab_id = ? ORDER BY r.name`
      )
      .all(tabId) as { repo_id: string }[]
  ).map((r) => r.repo_id);
}

export function setTabRepos(tabId: string, repoIds: string[]): string[] {
  const db = getDb();
  const run = db.transaction(() => {
    db.prepare('DELETE FROM tab_repos WHERE tab_id = ?').run(tabId);
    const insert = db.prepare('INSERT OR IGNORE INTO tab_repos (tab_id, repo_id) VALUES (?, ?)');
    for (const repoId of new Set(repoIds)) {
      if (db.prepare('SELECT 1 FROM repos WHERE id = ?').get(repoId)) {
        insert.run(tabId, repoId);
        touchRepo(repoId);
      }
    }
  });
  run();
  return getTabRepoIds(tabId);
}

/** Repos attached to a session's tab, for its generated instructions. */
export function getReposForSession(sessionId: string): Repo[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT r.* FROM sessions s
       JOIN tab_repos tr ON tr.tab_id = s.tab_id
       JOIN repos r ON r.id = tr.repo_id
       WHERE s.id = ?
       ORDER BY r.name`
    )
    .all(sessionId) as Repo[];
}

export function getSessionIdsUsingRepo(repoId: string): string[] {
  const db = getDb();
  return (
    db
      .prepare(
        `SELECT s.id FROM sessions s
         JOIN tab_repos tr ON tr.tab_id = s.tab_id
         WHERE tr.repo_id = ?`
      )
      .all(repoId) as { id: string }[]
  ).map((r) => r.id);
}
