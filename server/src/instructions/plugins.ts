import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { v4 as uuid } from 'uuid';
import { getDb } from '../db/db';
import { dataRoot } from '../db/data-root';

/**
 * Plugins that can be attached to individual sessions.
 *
 * The library is a list of sources: a local folder or a git repository. A
 * source is either a single plugin (it has a plugin.json) or a marketplace
 * (it has a marketplace.json that lists plugin folders). Attached plugins are
 * passed to the session's CLI as `--plugin-dir` on its next launch, so they
 * apply to that session only and never touch the user's global install list.
 * Both CLIs take that flag. Claude Code reads only .claude-plugin/plugin.json;
 * from a plugin without it, it still loads the standard folders (skills/).
 */

const run = promisify(execFile);

export const PLUGINS_DIR =
  process.env.CLI_MANAGER_PLUGINS_DIR || path.join(dataRoot(), 'plugins');

const GIT_TIMEOUT_MS = 180_000;
const AZURE_DEVOPS_RESOURCE = '499b84ac-1321-427f-aa17-267ca6975798';

const PLUGIN_MANIFESTS = ['plugin.json', '.github/plugin/plugin.json', '.claude-plugin/plugin.json'];
const MARKETPLACE_MANIFESTS = [
  '.github/plugin/marketplace.json',
  'marketplace.json',
  '.claude-plugin/marketplace.json',
];

export type PluginSourceKind = 'local' | 'git';

export interface PluginSourceRow {
  id: string;
  kind: PluginSourceKind;
  name: string;
  location: string;
  ref: string | null;
  checkout_path: string;
  last_synced_at: string | null;
  last_error: string | null;
  created_at: string;
}

export interface PluginInfo {
  /** Stable attachment key: `<source id>/<plugin name>`. */
  key: string;
  source_id: string;
  name: string;
  description: string | null;
  version: string | null;
  path: string;
  skills: string[];
}

export interface PluginSource extends PluginSourceRow {
  plugins: PluginInfo[];
}

export interface SessionPluginRef {
  key: string;
  source_id: string;
  name: string;
}

export class PluginSourceError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = 'PluginSourceError';
  }
}

export function pluginKey(sourceId: string, name: string): string {
  return `${sourceId}/${name}`;
}

function readJson(file: string): any | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function findManifest(dir: string, candidates: string[]): string | null {
  for (const candidate of candidates) {
    const file = path.join(dir, candidate);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Skill names a plugin ships, read from its skill folders. */
function listPluginSkills(pluginDir: string, manifest: any): string[] {
  const declared = manifest?.skills;
  const dirs = Array.isArray(declared)
    ? declared.filter((value): value is string => typeof value === 'string')
    : typeof declared === 'string' ? [declared] : ['skills/'];
  const names = new Set<string>();
  for (const dir of dirs) {
    const absolute = path.resolve(pluginDir, dir);
    if (!isInside(pluginDir, absolute)) continue;
    if (fs.existsSync(path.join(absolute, 'SKILL.md'))) {
      names.add(path.basename(absolute));
      continue;
    }
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(absolute, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && fs.existsSync(path.join(absolute, entry.name, 'SKILL.md'))) {
        names.add(entry.name);
      }
    }
  }
  return [...names].sort();
}

function readPlugin(
  sourceId: string,
  pluginDir: string,
  fallback: { name?: unknown; description?: unknown; version?: unknown } = {}
): PluginInfo | null {
  const manifestFile = findManifest(pluginDir, PLUGIN_MANIFESTS);
  const manifest = manifestFile ? readJson(manifestFile) : null;
  const name = stringOrNull(manifest?.name) ?? stringOrNull(fallback.name);
  if (!name) return null;
  return {
    key: pluginKey(sourceId, name),
    source_id: sourceId,
    name,
    description: stringOrNull(manifest?.description) ?? stringOrNull(fallback.description),
    version: stringOrNull(manifest?.version) ?? stringOrNull(fallback.version),
    path: pluginDir,
    skills: listPluginSkills(pluginDir, manifest),
  };
}

/** Find every plugin a source folder offers. */
export function discoverPlugins(sourceId: string, root: string): PluginInfo[] {
  if (!fs.existsSync(root)) return [];
  const plugins: PluginInfo[] = [];
  const seen = new Set<string>();
  const add = (plugin: PluginInfo | null) => {
    if (!plugin || seen.has(plugin.name)) return;
    seen.add(plugin.name);
    plugins.push(plugin);
  };

  const marketplaceFile = findManifest(root, MARKETPLACE_MANIFESTS);
  const marketplace = marketplaceFile ? readJson(marketplaceFile) : null;
  if (marketplace && Array.isArray(marketplace.plugins)) {
    for (const entry of marketplace.plugins) {
      // Only local folder sources can be mounted with --plugin-dir.
      if (!entry || typeof entry.source !== 'string') continue;
      const pluginDir = path.resolve(root, entry.source);
      if (!isInside(root, pluginDir) || !fs.existsSync(pluginDir)) continue;
      add(readPlugin(sourceId, pluginDir, entry));
    }
  } else if (findManifest(root, PLUGIN_MANIFESTS)) {
    add(readPlugin(sourceId, root));
  } else {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const pluginDir = path.join(root, entry.name);
      if (findManifest(pluginDir, PLUGIN_MANIFESTS)) add(readPlugin(sourceId, pluginDir));
    }
  }
  return plugins.sort((a, b) => a.name.localeCompare(b.name));
}

function getSourceRows(): PluginSourceRow[] {
  return getDb()
    .prepare('SELECT * FROM plugin_sources ORDER BY name COLLATE NOCASE, created_at')
    .all() as PluginSourceRow[];
}

export function getPluginSource(id: string): PluginSourceRow | null {
  return (getDb().prepare('SELECT * FROM plugin_sources WHERE id = ?').get(id) as PluginSourceRow) ?? null;
}

export function getPluginLibrary(): PluginSource[] {
  return getSourceRows().map((source) => ({
    ...source,
    plugins: discoverPlugins(source.id, source.checkout_path),
  }));
}

export function looksLikeGitUrl(location: string): boolean {
  return /^(https?:\/\/|ssh:\/\/|git:\/\/|file:\/\/|git@)/i.test(location) || /\.git$/i.test(location);
}

function expandHome(value: string): string {
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function defaultSourceName(location: string): string {
  const trimmed = location.replace(/[/\\]+$/, '').replace(/\.git$/i, '');
  const last = trimmed.split(/[/\\:]/).filter(Boolean).pop();
  try {
    return decodeURIComponent(last || 'plugins');
  } catch {
    return last || 'plugins';
  }
}

/** The https origin of an Azure DevOps repo URL, or null for any other host. */
export function azureDevOpsOrigin(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== 'dev.azure.com' && !/^[a-z0-9-]+\.visualstudio\.com$/.test(host)) return null;
  return `https://${host}/`;
}

/**
 * Azure DevOps repositories usually need a token that git cannot prompt for
 * from a background server. When the Azure CLI is signed in, its token is
 * passed through git's environment config so it never appears in argv.
 */
async function azureDevOpsAuthEnv(origin: string): Promise<NodeJS.ProcessEnv | null> {
  try {
    const { stdout } = await run(
      'az',
      ['account', 'get-access-token', '--resource', AZURE_DEVOPS_RESOURCE, '--query', 'accessToken', '-o', 'tsv'],
      { timeout: 30_000, encoding: 'utf8' }
    );
    const token = stdout.trim();
    if (!token) return null;
    return {
      GIT_CONFIG_COUNT: '2',
      // Scoped to the Azure DevOps origin so the token is never sent to another host.
      GIT_CONFIG_KEY_0: `http.${origin}.extraHeader`,
      GIT_CONFIG_VALUE_0: `Authorization: Bearer ${token}`,
      GIT_CONFIG_KEY_1: 'credential.helper',
      GIT_CONFIG_VALUE_1: '',
    };
  } catch {
    return null;
  }
}

function gitErrorMessage(error: unknown): string {
  const stderr = (error as { stderr?: string })?.stderr;
  const text = (stderr || (error instanceof Error ? error.message : String(error))).trim();
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  return (lines.find((line) => line.startsWith('fatal:')) ?? lines.pop() ?? 'git failed').slice(0, 400);
}

async function runGit(args: string[], url: string, cwd?: string): Promise<void> {
  const baseEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
  const options = { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 };
  try {
    await run('git', args, { ...options, env: baseEnv });
  } catch (error) {
    const origin = azureDevOpsOrigin(url);
    const auth = origin ? await azureDevOpsAuthEnv(origin) : null;
    if (!auth) throw new PluginSourceError(gitErrorMessage(error), 502);
    if (!cwd) {
      const target = args[args.length - 1];
      fs.rmSync(target, { recursive: true, force: true });
    }
    try {
      await run('git', args, { ...options, env: { ...baseEnv, ...auth } });
    } catch (retryError) {
      throw new PluginSourceError(gitErrorMessage(retryError), 502);
    }
  }
}

async function cloneSource(url: string, ref: string | null, target: string): Promise<void> {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const args = ['clone', '--depth', '1'];
  if (ref) args.push('--branch', ref);
  args.push('--', url, target);
  await runGit(args, url);
}

async function pullSource(source: PluginSourceRow): Promise<void> {
  if (!fs.existsSync(path.join(source.checkout_path, '.git'))) {
    fs.rmSync(source.checkout_path, { recursive: true, force: true });
    await cloneSource(source.location, source.ref, source.checkout_path);
    return;
  }
  await runGit(
    ['fetch', '--depth', '1', 'origin', source.ref ?? 'HEAD'],
    source.location,
    source.checkout_path
  );
  await runGit(['reset', '--hard', 'FETCH_HEAD'], source.location, source.checkout_path);
}

export interface AddPluginSourceInput {
  location: string;
  ref?: string | null;
  name?: string | null;
}

export async function addPluginSource(input: AddPluginSourceInput): Promise<PluginSource> {
  const location = input.location.trim();
  if (!location) throw new PluginSourceError('Enter a folder path or git URL.');
  const ref = input.ref?.trim() || null;
  if (ref && (ref.startsWith('-') || /\s/.test(ref))) {
    throw new PluginSourceError('Branch or tag name is not valid.');
  }
  const kind: PluginSourceKind = looksLikeGitUrl(location) ? 'git' : 'local';
  if (kind === 'local' && ref) {
    throw new PluginSourceError('A branch can only be used with a git URL.');
  }

  const id = `plugsrc-${uuid().slice(0, 8)}`;
  let checkoutPath: string;
  let storedLocation = location;
  if (kind === 'local') {
    checkoutPath = path.resolve(expandHome(location));
    storedLocation = checkoutPath;
    if (!fs.existsSync(checkoutPath) || !fs.statSync(checkoutPath).isDirectory()) {
      throw new PluginSourceError('That folder does not exist.');
    }
  } else {
    checkoutPath = path.join(PLUGINS_DIR, id);
    await cloneSource(location, ref, checkoutPath);
  }

  const duplicate = getDb()
    .prepare('SELECT id FROM plugin_sources WHERE location = ? AND COALESCE(ref, \'\') = ?')
    .get(storedLocation, ref ?? '');
  if (duplicate) {
    if (kind === 'git') fs.rmSync(checkoutPath, { recursive: true, force: true });
    throw new PluginSourceError('This plugin source is already in the library.', 409);
  }

  if (discoverPlugins(id, checkoutPath).length === 0) {
    if (kind === 'git') fs.rmSync(checkoutPath, { recursive: true, force: true });
    throw new PluginSourceError(
      'No plugins found. Expected a plugin.json, a marketplace.json, or folders that contain plugin.json.'
    );
  }

  const name = input.name?.trim() || (ref ? `${defaultSourceName(location)} (${ref})` : defaultSourceName(location));
  getDb().prepare(
    `INSERT INTO plugin_sources (id, kind, name, location, ref, checkout_path, last_synced_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`
  ).run(id, kind, name, storedLocation, ref, checkoutPath);
  return getPluginLibrary().find((source) => source.id === id)!;
}

/** Pull the latest commit of a git source. Local folders are read live. */
export async function refreshPluginSource(id: string): Promise<PluginSource> {
  const source = getPluginSource(id);
  if (!source) throw new PluginSourceError('Plugin source not found.', 404);
  if (source.kind === 'git') {
    try {
      await pullSource(source);
      getDb()
        .prepare("UPDATE plugin_sources SET last_synced_at = datetime('now'), last_error = NULL WHERE id = ?")
        .run(id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      getDb().prepare('UPDATE plugin_sources SET last_error = ? WHERE id = ?').run(message, id);
      throw error;
    }
  }
  return getPluginLibrary().find((candidate) => candidate.id === id)!;
}

/** Remove a source; sessions that used its plugins lose them on next launch. */
export function deletePluginSource(id: string): string[] {
  const source = getPluginSource(id);
  if (!source) throw new PluginSourceError('Plugin source not found.', 404);
  const affected = getSessionIdsUsingPluginSource(id);
  getDb().prepare('DELETE FROM plugin_sources WHERE id = ?').run(id);
  if (source.kind === 'git' && isInside(PLUGINS_DIR, source.checkout_path) && source.checkout_path !== PLUGINS_DIR) {
    fs.rmSync(source.checkout_path, { recursive: true, force: true });
  }
  return affected;
}

export function getSessionIdsUsingPluginSource(sourceId: string): string[] {
  return (getDb()
    .prepare('SELECT DISTINCT session_id FROM session_plugins WHERE source_id = ?')
    .all(sourceId) as { session_id: string }[]).map((row) => row.session_id);
}

export function getSessionPlugins(sessionId: string): SessionPluginRef[] {
  return (getDb()
    .prepare(
      `SELECT source_id, plugin_name FROM session_plugins
       WHERE session_id = ? ORDER BY attached_at, plugin_name`
    )
    .all(sessionId) as { source_id: string; plugin_name: string }[])
    .map((row) => ({
      key: pluginKey(row.source_id, row.plugin_name),
      source_id: row.source_id,
      name: row.plugin_name,
    }));
}

export function attachPlugin(sessionId: string, sourceId: string, pluginName: string): void {
  const source = getPluginSource(sourceId);
  if (!source) throw new PluginSourceError('Plugin source not found.', 404);
  const plugin = discoverPlugins(sourceId, source.checkout_path).find((p) => p.name === pluginName);
  if (!plugin) throw new PluginSourceError('Plugin not found in that source.', 404);
  getDb().prepare(
    `INSERT OR IGNORE INTO session_plugins (session_id, source_id, plugin_name) VALUES (?, ?, ?)`
  ).run(sessionId, sourceId, pluginName);
}

export function detachPlugin(sessionId: string, sourceId: string, pluginName: string): boolean {
  return getDb().prepare(
    'DELETE FROM session_plugins WHERE session_id = ? AND source_id = ? AND plugin_name = ?'
  ).run(sessionId, sourceId, pluginName).changes > 0;
}

export function copySessionPlugins(fromSessionId: string, toSessionId: string): void {
  getDb().prepare(
    `INSERT OR IGNORE INTO session_plugins (session_id, source_id, plugin_name, attached_at)
     SELECT ?, source_id, plugin_name, attached_at FROM session_plugins WHERE session_id = ?`
  ).run(toSessionId, fromSessionId);
}

let pluginDirProvider: ((sessionId: string) => string[]) | null = null;
/** Extra plugin folders AI Space itself adds to a session's launches (for example, the function MCP plugin). */
export function setSessionPluginDirProvider(provider: ((sessionId: string) => string[]) | null): void { pluginDirProvider = provider; }

/** Resolve a session's attached plugins to the folders its CLI should load. */
export function resolveSessionPluginLaunch(sessionId: string): { keys: string[]; dirs: string[] } {
  const attached = getSessionPlugins(sessionId);
  const keys: string[] = [];
  const dirs: string[] = [];
  const bySource = new Map<string, PluginInfo[]>();
  for (const ref of attached) {
    if (!bySource.has(ref.source_id)) {
      const source = getPluginSource(ref.source_id);
      bySource.set(ref.source_id, source ? discoverPlugins(source.id, source.checkout_path) : []);
    }
    const plugin = bySource.get(ref.source_id)!.find((candidate) => candidate.name === ref.name);
    if (!plugin) continue;
    keys.push(ref.key);
    dirs.push(plugin.path);
  }
  if (pluginDirProvider) dirs.push(...pluginDirProvider(sessionId));
  return { keys, dirs };
}
