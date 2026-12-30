import './copilot-installed';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { SessionWithAgents } from '../src/nodes/sessions/sessions';

// A flow run's conversation can already be saved for a card's folder when the card's terminal
// opens. The card must get the conversation its own terminal starts, not the newest in the folder.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-terminal-link-'));
const workspaces = path.join(root, 'workspaces');
const home = path.join(root, 'home');
const bin = path.join(root, 'bin');
const stateDir = path.join(home, '.copilot', 'session-state');
const storePath = path.join(home, '.copilot', 'session-store.db');
const terminalLog = path.join(root, 'terminal.log');
const capability = 'terminal-link-test-capability-000000000001';
const flowChat = '11111111-2222-4333-8444-555555555555';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
fs.mkdirSync(stateDir, { recursive: true });
fs.mkdirSync(bin);
// Terminal launches go through osascript; record the script instead. Each window gets its own id.
const windowCounter = path.join(root, 'window-id');
fs.writeFileSync(path.join(bin, 'osascript'), [
  '#!/bin/sh',
  `printf '%s\\n---\\n' "$*" >> ${JSON.stringify(terminalLog)}`,
  'case "$*" in',
  `  *"do script"*) n=$(( $(cat ${JSON.stringify(windowCounter)} 2>/dev/null || echo 4000) + 1 )); echo $n > ${JSON.stringify(windowCounter)}; echo $n ;;`,
  '  *) echo 4242 ;;',
  'esac',
  '',
].join('\n'));
fs.chmodSync(path.join(bin, 'osascript'), 0o755);
fs.writeFileSync(terminalLog, '');
// Copilot's index of saved conversations, with the columns AI Space reads.
{
  const store = new Database(storePath);
  store.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, repository TEXT, host_type TEXT, branch TEXT, summary TEXT,
      created_at TEXT, updated_at TEXT);
    CREATE TABLE turns (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, turn_index INTEGER NOT NULL,
      user_message TEXT, assistant_response TEXT, timestamp TEXT, UNIQUE(session_id, turn_index));
    CREATE TABLE checkpoints (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, checkpoint_number INTEGER NOT NULL,
      title TEXT, overview TEXT, history TEXT, work_done TEXT, technical_details TEXT, important_files TEXT, next_steps TEXT,
      created_at TEXT, UNIQUE(session_id, checkpoint_number));`);
  store.close();
}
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
      CLI_MANAGER_WORKSPACES_DIR: workspaces,
      CLI_MANAGER_FLOW_DIR: path.join(root, 'flows'),
      CLI_MANAGER_SESSION_STATE_DIR: stateDir,
      COPILOT_APP_DB_PATH: path.join(home, '.copilot', 'data.db'),
      COPILOT_SESSION_STORE_PATH: storePath,
      CLI_MANAGER_GUI_HELPER: '0',
      CLI_MANAGER_GATEWAY_PORT: 'off',
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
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
    child!.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Server exited (${code}):\n${log}`)); });
  });
}

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const stopped = new Promise<void>((resolve) => child!.once('exit', () => resolve()));
  const timer = setTimeout(() => child?.kill('SIGKILL'), 5000);
  child.kill('SIGTERM');
  await stopped;
  clearTimeout(timer);
}

async function request<T = Record<string, unknown>>(route: string, method = 'GET', body?: unknown, expected = 200): Promise<T> {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: {
      'X-CLI-Manager-Capability': capability,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = await response.json() as T;
  assert.equal(response.status, expected, `${method} ${route}: ${JSON.stringify(result)}`);
  return result;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const linkOf = async (id: string) =>
  (await request<SessionWithAgents[]>('/api/sessions')).find((session) => session.id === id)?.copilot_session_id ?? null;
const lastLaunch = () => fs.readFileSync(terminalLog, 'utf8').split('\n---\n').filter((script) => script.includes('do script')).at(-1) ?? '';
const saveInStore = (id: string, cwd: string) => {
  const store = new Database(storePath);
  const now = new Date().toISOString();
  store.prepare('INSERT OR REPLACE INTO sessions (id, cwd, summary, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, cwd, 'Flow run', now, now);
  store.close();
};

async function main() {
  await start();
  const tab = await request<{ id: string }>('/api/tabs', 'POST', { name: 'Terminal links' }, 201);
  const card = await request<SessionWithAgents>('/api/sessions', 'POST', { name: 'Flow worker', tabId: tab.id }, 201);
  assert.equal(card.copilot_session_id ?? null, null);
  saveInStore(flowChat, path.join(workspaces, card.id));

  const opened = await request<{ action: string }>(`/api/sessions/${card.id}/open-terminal`, 'POST', {});
  assert.equal(opened.action, 'opened');
  const linked = await linkOf(card.id);
  assert.match(linked ?? '', UUID, 'the card is linked before its terminal opens');
  assert.notEqual(linked, flowChat);
  assert.ok(lastLaunch().includes(`copilot --session-id=${linked}`), lastLaunch());

  // More saved conversations in the folder wake AI Space's store watcher; the link holds.
  saveInStore(flowChat, path.join(workspaces, card.id));
  await sleep(1500);
  assert.equal(await linkOf(card.id), linked);

  // Reopened before Copilot saved it, the conversation still starts under the linked id.
  await request(`/api/sessions/${card.id}/open-terminal`, 'POST', {});
  assert.ok(lastLaunch().includes(`copilot --session-id=${linked}`), lastLaunch());
  // Once Copilot has saved it, the terminal resumes it.
  fs.mkdirSync(path.join(stateDir, linked!), { recursive: true });
  fs.writeFileSync(path.join(stateDir, linked!, 'events.jsonl'), `${JSON.stringify({ type: 'session.start', data: {} })}\n`);
  await request(`/api/sessions/${card.id}/open-terminal`, 'POST', {});
  assert.ok(lastLaunch().includes(`copilot --resume=${linked}`), lastLaunch());
  assert.equal(await linkOf(card.id), linked);
  console.log('terminal conversation link tests passed');
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(async () => {
    await stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
