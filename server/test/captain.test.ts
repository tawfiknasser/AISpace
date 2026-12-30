import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionWithAgents } from '../src/nodes/sessions/sessions';
import Database from 'better-sqlite3';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-captain-'));
const workspaces = path.join(root, 'workspaces');
const home = path.join(root, 'home');
const bin = path.join(root, 'bin');
const launchLog = path.join(root, 'wakes.jsonl');
const baseFile = path.join(root, 'base-url');
const capability = 'captain-test-capability-000000000000000001';
fs.mkdirSync(path.join(home, '.copilot'), { recursive: true });
fs.mkdirSync(bin);
fs.copyFileSync(path.join(__dirname, 'fixtures/messaging-copilot.cjs'), path.join(bin, 'copilot'));
fs.chmodSync(path.join(bin, 'copilot'), 0o755);
fs.writeFileSync(launchLog, '');
// Claude Code answers the same question, and records what it was started with.
const claudeLog = path.join(root, 'claude.jsonl');
fs.writeFileSync(path.join(bin, 'claude'), `#!/usr/bin/env node
const args = process.argv.slice(2);
require('node:fs').appendFileSync(${JSON.stringify(claudeLog)}, JSON.stringify({ args }) + '\\n');
const emit = (event) => console.log(JSON.stringify(event));
emit({ type: 'system', subtype: 'init', session_id: args[args.indexOf('--session-id') + 1] });
emit({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'find_sessions', input: { query: 'postgres' } }] } });
emit({ type: 'result', subtype: 'success', result: 'Alpha, says Claude.' });
`, { mode: 0o755 });

// Copilot's saved history for three conversations.
const store = new Database(path.join(home, '.copilot', 'session-store.db'));
store.exec(`
  CREATE TABLE sessions (id TEXT PRIMARY KEY, summary TEXT, cwd TEXT, repository TEXT, branch TEXT, created_at TEXT, updated_at TEXT);
  CREATE TABLE turns (session_id TEXT, turn_index INTEGER, user_message TEXT, assistant_response TEXT, timestamp TEXT);
  CREATE TABLE checkpoints (session_id TEXT, checkpoint_number INTEGER, title TEXT, overview TEXT, work_done TEXT);
`);
const conversations: Record<string, { summary: string; turns: [string, string][] }> = {
  'cs-alpha': { summary: 'Release work', turns: [
    ['Set up the Postgres pipeline for the release', 'I added the Postgres ingestion pipeline in deploy/postgres.yml.'],
    ['Does the pipeline retry?', 'Yes, three retries with backoff.'],
    ['thanks', 'You are welcome.'],
  ] },
  'cs-beta': { summary: 'Login bug', turns: [['Fix the login bug', 'Fixed the token refresh; it mentions postgres once.']] },
  'cs-secret': { summary: 'Secret Postgres pipeline work', turns: [['Postgres pipeline secret plan', 'Done.']] },
  'cs-far': { summary: 'Postgres pipeline in another project', turns: [['Postgres pipeline', 'Done.']] },
};
for (const [id, value] of Object.entries(conversations)) {
  store.prepare("INSERT INTO sessions VALUES (?, ?, '/nowhere', NULL, NULL, 'now', 'now')").run(id, value.summary);
  value.turns.forEach(([user, assistant], index) => store.prepare('INSERT INTO turns VALUES (?, ?, ?, ?, ?)')
    .run(id, index, user, assistant, `2026-01-01T00:0${index}:00Z`));
}
store.close();
let child: ChildProcess | undefined;
let base = '';

async function start() {
  child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env, HOME: home, PORT: '0',
      CLI_MANAGER_HOST: '127.0.0.1', CLI_MANAGER_ALLOWED_ORIGINS: '',
      CLI_MANAGER_CAPABILITY_TOKEN: capability,
      CLI_MANAGER_DB_PATH: path.join(root, 'test.db'),
      CLI_MANAGER_DATABASES_DIR: path.join(root, 'databases'),
      CLI_MANAGER_WORKSPACES_DIR: workspaces,
      CLI_MANAGER_FLOW_DIR: path.join(root, 'flows'),
      CLI_MANAGER_SESSION_STATE_DIR: path.join(home, '.copilot', 'session-state'),
      COPILOT_APP_DB_PATH: path.join(home, '.copilot', 'data.db'),
      COPILOT_SESSION_STORE_PATH: path.join(home, '.copilot', 'session-store.db'),
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
      MESSAGING_TEST_LAUNCH_LOG: launchLog,
      MESSAGING_TEST_BASE_FILE: baseFile,
      CLI_MANAGER_LISTEN_HOLD_SECONDS: '2',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  base = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server did not start:\n${log}`)), 15000);
    const read = (chunk: Buffer) => {
      log += chunk.toString();
      const match = log.match(/AI Space server running on (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    };
    child!.stdout!.on('data', read);
    child!.stderr!.on('data', read);
    child!.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited (${code}):\n${log}`));
    });
  });
  fs.writeFileSync(baseFile, base);
}

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const stopped = new Promise<void>((resolve) => child!.once('exit', () => resolve()));
  const timer = setTimeout(() => child?.kill('SIGKILL'), 5000);
  child.kill('SIGTERM');
  await stopped;
  clearTimeout(timer);
}

async function request<T = Record<string, unknown>>(
  route: string, method = 'GET', body?: unknown, token?: string, expected = 200
): Promise<T> {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: {
      ...(token ? { 'X-CLI-Manager-Token': token } : { 'X-CLI-Manager-Capability': capability }),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = await response.json() as T;
  assert.equal(response.status, expected, `${method} ${route}: ${JSON.stringify(result)}`);
  return result;
}

function tokenFor(id: string): string {
  const instructions = fs.readFileSync(path.join(workspaces, id, 'AGENTS.md'), 'utf8');
  const match = instructions.match(/- Access token: `([^`]+)`/);
  assert.ok(match);
  return match[1];
}




type Rpc = { jsonrpc: string; id: number; result?: Record<string, any>; error?: { code: number; message: string } };
type Overview = { project: { name: string }; sessions: { name: string; private?: boolean; summary?: string; turns?: number }[]; documents: { name: string; preview?: string }[]; containers: { name: string; kind: string }[] };
type Search = { terms: string[]; results: { kind: string; name: string; matched_terms: string[]; matches?: { turn_index: number; snippet: string }[] }[]; private_skipped?: number };

async function mcp(token: string, method: string, params?: unknown): Promise<Rpc> {
  const response = await fetch(`${base}/api/agent/mcp`, {
    method: 'POST',
    headers: { 'X-CLI-Manager-Token': token, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params === undefined ? {} : { params }) }),
  });
  assert.equal(response.status, 200);
  return await response.json() as Rpc;
}

async function main() {
  await start();
  const tab = await request<{ id: string }>('/api/tabs', 'POST', { name: 'Ship' }, undefined, 201);
  const otherTab = await request<{ id: string }>('/api/tabs', 'POST', { name: 'Other' }, undefined, 201);
  const make = (name: string, tabId = tab.id) => request<SessionWithAgents>('/api/sessions', 'POST',
    { name, tabId, permission_mode: 'full_access', no_ask_user: 1 }, undefined, 201);
  const alpha = await make('Alpha');
  const beta = await make('Beta');
  const secret = await make('Secret');
  const far = await make('Far', otherTab.id);
  await make('Fresh');
  const vault = await request<{ id: string }>('/api/containers', 'POST', { name: 'Vault', kind: 'boundary', tabId: tab.id }, undefined, 201);
  await request(`/api/sessions/${secret.id}/container`, 'PATCH', { containerId: vault.id });
  await request('/api/documents', 'POST', { name: 'Runbook', content: '# Runbook\n\nThe postgres dashboards live here.', tabId: tab.id }, undefined, 201);
  const appDb = new Database(path.join(root, 'test.db'));
  for (const [session, copilotId] of [[alpha, 'cs-alpha'], [beta, 'cs-beta'], [secret, 'cs-secret'], [far, 'cs-far']] as const) {
    appDb.prepare('UPDATE sessions SET copilot_session_id = ? WHERE id = ?').run(copilotId, session.id);
  }
  appDb.close();

  // Only a captain may read the whole space.
  const alphaToken = tokenFor(alpha.id);
  await request('/api/agent/captain/space', 'GET', undefined, alphaToken, 403);
  assert.deepEqual(await request(`/api/tabs/${tab.id}/captain`), { session: null, turns: [] });
  assert.ok(!(await mcp(alphaToken, 'tools/list')).result!.tools.some((tool: { name: string }) => tool.name === 'find_sessions'));

  // One captain per project, made on first use; it reads without approval prompts.
  const made = await request<{ session: SessionWithAgents; created: boolean }>(`/api/tabs/${tab.id}/captain`, 'POST', {}, undefined, 201);
  assert.equal(made.created, true);
  assert.equal(made.session.captain, true);
  assert.equal(made.session.tab_id, tab.id);
  assert.equal(made.session.permission_mode, 'workspace_tools');
  const again = await request<{ session: SessionWithAgents; created: boolean }>(`/api/tabs/${tab.id}/captain`, 'POST', {});
  assert.equal(again.session.id, made.session.id);
  assert.equal(again.created, false);
  assert.equal((await request<{ session: SessionWithAgents }>(`/api/tabs/${tab.id}/captain`)).session.id, made.session.id);
  await request('/api/tabs/nope/captain', 'POST', {}, undefined, 404);
  const captainId = made.session.id;
  const token = tokenFor(captainId);
  assert.match(fs.readFileSync(path.join(workspaces, captainId, 'AGENTS.md'), 'utf8'), /## Role: Captain of this project/);
  assert.match(fs.readFileSync(path.join(workspaces, captainId, '.github', 'copilot-instructions.md'), 'utf8'), /api\/agent\/captain\/search/);
  assert.ok(fs.existsSync(path.join(workspaces, captainId, '.github', 'skills', 'ai-space-captain', 'SKILL.md')));
  assert.ok(!fs.existsSync(path.join(workspaces, alpha.id, '.github', 'skills', 'ai-space-captain')), 'other sessions do not get the captain skill');
  const skills = await request<{ name: string }[]>(`/api/sessions/${captainId}/skills`);
  assert.ok(skills.some((skill) => skill.name === 'ai-space-captain'));

  // The overview: this project only, without the captain, private sessions by name only.
  const overview = await request<Overview>('/api/agent/captain/space', 'GET', undefined, token);
  assert.equal(overview.project.name, 'Ship');
  assert.deepEqual(overview.sessions.map((session) => session.name).sort(), ['Alpha', 'Beta', 'Fresh', 'Secret']);
  assert.match(overview.sessions.find((session) => session.name === 'Alpha')!.summary!, /Release work/);
  assert.equal(overview.sessions.find((session) => session.name === 'Alpha')!.turns, 3);
  const hidden = overview.sessions.find((session) => session.name === 'Secret')!;
  assert.equal(hidden.private, true);
  assert.equal(hidden.summary, undefined);
  assert.deepEqual(overview.documents.map((doc) => doc.name), ['Runbook']);
  assert.deepEqual(overview.containers, [{ name: 'Vault', kind: 'boundary', members: ['Secret'] }]);

  // Search ranks who knows the topic best, with snippets; skips private and other projects.
  const found = await request<Search>(`/api/agent/captain/search?q=${encodeURIComponent('Which session knows about the Postgres pipeline?')}`, 'GET', undefined, token);
  assert.deepEqual(found.terms, ['postgres', 'pipeline']);
  assert.equal(found.results[0].name, 'Alpha');
  assert.deepEqual(found.results[0].matched_terms, ['postgres', 'pipeline']);
  assert.equal(found.results[0].matches![0].turn_index, 0);
  assert.match(found.results[0].matches![0].snippet, /Postgres/);
  const names = found.results.map((result) => result.name);
  assert.ok(names.includes('Beta') && names.includes('Runbook'));
  assert.ok(!names.includes('Secret') && !names.includes('Far'));
  assert.equal(found.private_skipped, 1);
  await request('/api/agent/captain/search?q=', 'GET', undefined, token, 400);

  // Reading: by name or id, newest turns first page, paging back; private and other projects refused.
  const read = await request<{ total_turns: number; turns: { turn_index: number }[]; older: { before: number } | null }>(
    '/api/agent/captain/sessions/alpha?limit=2', 'GET', undefined, token);
  assert.equal(read.total_turns, 3);
  assert.deepEqual(read.turns.map((turn) => turn.turn_index), [1, 2]);
  const older = await request<{ turns: { turn_index: number }[]; older: unknown }>(
    `/api/agent/captain/sessions/${alpha.id}?limit=2&before=${read.older!.before}`, 'GET', undefined, token);
  assert.deepEqual(older.turns.map((turn) => turn.turn_index), [0]);
  assert.equal(older.older, null);
  assert.match((await request<{ content: string }>('/api/agent/captain/sessions/Runbook', 'GET', undefined, token)).content, /postgres dashboards/);
  await request('/api/agent/captain/sessions/Secret', 'GET', undefined, token, 403);
  await request(`/api/agent/captain/sessions/${far.id}`, 'GET', undefined, token, 404);
  await request(`/api/agent/captain/sessions/${captainId}`, 'GET', undefined, token, 404);

  // The same through MCP.
  const init = await mcp(token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.match(init.result!.instructions, /captain/);
  const tools = (await mcp(token, 'tools/list')).result!.tools.map((tool: { name: string }) => tool.name);
  assert.ok(['space_overview', 'find_sessions', 'read_session'].every((name) => tools.includes(name)));
  const call = await mcp(token, 'tools/call', { name: 'find_sessions', arguments: { query: 'retry backoff' } });
  assert.equal(call.result!.isError, false);
  assert.equal(JSON.parse(call.result!.content[0].text).results[0].name, 'Alpha');
  const refused = await mcp(token, 'tools/call', { name: 'read_session', arguments: { session: 'Secret' } });
  assert.equal(refused.result!.isError, true);
  // A scheduled agent that belongs to this space shows in the overview; a general one does not.
  const agentBase = { instructions: 'Check the ring.', schedule: { kind: 'manual' }, permissionMode: 'workspace_tools_network', notifyMode: 'when_needed', channels: [] };
  const spaceAgent = await request<{ id: string; tabId: string; tabName: string }>('/api/scheduled-agents', 'POST',
    { ...agentBase, name: 'Release watcher', description: 'Watches the ring', tabId: tab.id }, undefined, 201);
  assert.equal(spaceAgent.tabId, tab.id);
  await request('/api/scheduled-agents', 'POST', { ...agentBase, name: 'General helper' }, undefined, 201);
  const agentOverview = await mcp(token, 'tools/call', { name: 'space_overview', arguments: {} });
  const overviewAgents = JSON.parse(agentOverview.result!.content[0].text).scheduled_agents as { id: string; name: string; description: string }[];
  assert.deepEqual(overviewAgents.map((agent) => agent.name), ['Release watcher']);
  assert.equal(overviewAgents[0].description, 'Watches the ring');
  const notCaptain = await mcp(alphaToken, 'tools/call', { name: 'space_overview', arguments: {} });
  assert.equal(notCaptain.result!.isError, true);

  // The ask route checks the question before doing anything.
  await request(`/api/tabs/${tab.id}/captain/ask`, 'POST', { question: '  ' }, undefined, 400);

  // The captain answers in its panel: it runs in the background, no terminal opens.
  type Turn = { id: string; question: string; status: string; answer: string | null; steps: string[] };
  type CaptainState = { session: SessionWithAgents | null; turns: Turn[] };
  const waitForTurn = async (id: string, status: string) => {
    for (let i = 0; i < 100; i++) {
      const state = await request<CaptainState>(`/api/tabs/${tab.id}/captain`);
      const turn = state.turns.find((t) => t.id === id);
      if (turn?.status === status) return { state, turn };
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Captain turn ${id} never became ${status}`);
  };
  const launchesBefore = fs.readFileSync(launchLog, 'utf8').trim().split('\n').filter(Boolean).length;
  const asked = await request<{ turn: Turn }>(`/api/tabs/${tab.id}/captain/ask`, 'POST', { question: 'Who knows Postgres?' }, undefined, 202);
  assert.equal(asked.turn.status, 'running');
  const answered = await waitForTurn(asked.turn.id, 'completed');
  assert.equal(answered.turn.answer, '**Alpha** knows about the Postgres pipeline.');
  assert.deepEqual(answered.turn.steps, ['find_sessions: postgres']);
  assert.ok(answered.state.session!.copilot_session_id, 'the captain keeps one conversation');
  const launches = fs.readFileSync(launchLog, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  assert.equal(launches.length, launchesBefore + 1);
  const launch = launches[launches.length - 1] as { cwd: string; args: string[] };
  assert.equal(fs.realpathSync(launch.cwd), fs.realpathSync(path.join(workspaces, captainId)));
  assert.ok(launch.args[launch.args.indexOf('-p') + 1].endsWith('Who knows Postgres?'));
  assert.ok(launch.args.includes(`--session-id=${answered.state.session!.copilot_session_id}`));
  assert.ok(launch.args.some((arg) => arg.endsWith(path.join('.github', 'ai-space', 'mcp-plugin'))), 'the captain tools are loaded');

  // One question at a time; Stop ends it; Clear empties the panel.
  const slow = await request<{ turn: Turn }>(`/api/tabs/${tab.id}/captain/ask`, 'POST', { question: 'CAPTAIN_TEST_SLOW' }, undefined, 202);
  await request(`/api/tabs/${tab.id}/captain/ask`, 'POST', { question: 'And another?' }, undefined, 409);
  await request(`/api/tabs/${tab.id}/captain/turns`, 'DELETE', undefined, undefined, 409);
  assert.deepEqual(await request(`/api/tabs/${tab.id}/captain/stop`, 'POST', {}), { stopped: true });
  await waitForTurn(slow.turn.id, 'cancelled');
  await request(`/api/tabs/${tab.id}/captain/turns`, 'DELETE');
  assert.deepEqual((await request<CaptainState>(`/api/tabs/${tab.id}/captain`)).turns, []);

  // Deleting the captain frees the seat; the next one is new.
  await request(`/api/sessions/${captainId}`, 'DELETE');
  assert.deepEqual(await request(`/api/tabs/${tab.id}/captain`), { session: null, turns: [] });
  const next = await request<{ session: SessionWithAgents }>(`/api/tabs/${tab.id}/captain`, 'POST', {}, undefined, 201);
  assert.notEqual(next.session.id, captainId);

  // While its first answer is on its way, the conversation belongs to the CLI that is writing it.
  const first = await request<{ turn: Turn }>(`/api/tabs/${tab.id}/captain/ask`, 'POST', { question: 'CAPTAIN_TEST_SLOW' }, undefined, 202);
  await request(`/api/sessions/${next.session.id}`, 'PATCH', { cli: 'claude' }, undefined, 409);
  await request(`/api/tabs/${tab.id}/captain/stop`, 'POST', {});
  await waitForTurn(first.turn.id, 'cancelled');

  // The captain can run Claude Code, with the same tools.
  // Another CLI has other models, so the choice made for Copilot does not follow.
  await request(`/api/sessions/${next.session.id}`, 'PATCH', { model: 'gpt-5.4', reasoning_effort: 'minimal' });
  const switched = await request<SessionWithAgents>(`/api/sessions/${next.session.id}`, 'PATCH', { cli: 'claude' });
  assert.deepEqual([switched.cli, switched.model, switched.reasoning_effort], ['claude', null, null]);
  const askedClaude = await request<{ turn: Turn }>(`/api/tabs/${tab.id}/captain/ask`, 'POST', { question: 'Who knows Postgres?' }, undefined, 202);
  const claudeAnswer = await waitForTurn(askedClaude.turn.id, 'completed');
  assert.equal(claudeAnswer.turn.answer, 'Alpha, says Claude.');
  assert.deepEqual(claudeAnswer.turn.steps, ['find_sessions: postgres']);
  const claudeArgs = (JSON.parse(fs.readFileSync(claudeLog, 'utf8').trim()) as { args: string[] }).args;
  const toolsDir = claudeArgs[claudeArgs.indexOf('--plugin-dir') + 1];
  const toolServer = JSON.parse(fs.readFileSync(path.join(toolsDir, '.mcp.json'), 'utf8')).mcpServers['ai-space'];
  assert.match(toolServer.url, /\/api\/agent\/mcp$/);
  console.log('captain tests passed');
}

main().then(stop, async (error) => {
  await stop();
  console.error(error);
  process.exitCode = 1;
}).finally(() => fs.rmSync(root, { recursive: true, force: true }));
