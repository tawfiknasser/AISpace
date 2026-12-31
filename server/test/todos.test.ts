import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { SessionWithAgents } from '../src/nodes/sessions/sessions';
import type { MessagingState } from '../src/teamwork/messaging';

interface Todo {
  id: string; title: string; notes: string; action: string; prompt: string | null; dueAt: string | null;
  tabId: string | null; sessionId: string | null; machineId: string | null; permissionMode: string | null;
  status: string; done: boolean; doneAt: string | null; firedAt: string | null; outcome: string | null; outcomeDetail: string | null;
  resultSessionId: string | null; createdBySessionId: string | null;
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-todos-'));
const workspaces = path.join(root, 'workspaces');
const home = path.join(root, 'home');
const bin = path.join(root, 'bin');
const dbPath = path.join(root, 'test.db');
const terminalLog = path.join(root, 'terminal.log');
const launchLog = path.join(root, 'wakes.jsonl');
const baseFile = path.join(root, 'base-url');
const capability = 'todos-test-capability-0000000000000000001';
fs.mkdirSync(path.join(home, '.copilot'), { recursive: true });
// A database from before "in progress" existed only allowed 'open' and 'done'.
{
  const old = new Database(dbPath);
  old.exec(`CREATE TABLE todo_items (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL DEFAULT 'remind' CHECK(action IN ('remind', 'prompt', 'follow_up')),
    prompt TEXT, due_at TEXT, tab_id TEXT, session_id TEXT, machine_id TEXT, permission_mode TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'done')),
    fired_at TEXT, outcome TEXT, outcome_detail TEXT, result_session_id TEXT, created_by_session_id TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, done_at TEXT)`);
  old.prepare(`INSERT INTO todo_items (id, title, created_at, updated_at) VALUES ('old-todo', 'From before', ?, ?)`)
    .run('2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
  old.close();
}
fs.mkdirSync(bin);
fs.copyFileSync(path.join(__dirname, 'fixtures/messaging-copilot.cjs'), path.join(bin, 'copilot'));
fs.chmodSync(path.join(bin, 'copilot'), 0o755);
// Terminal launches (and desktop notifications) go through osascript; record the script instead.
// Each new Terminal window gets its own id, like the real Terminal.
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
fs.writeFileSync(launchLog, '');
let child: ChildProcess | undefined;
let base = '';

async function start() {
  child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env, HOME: home, PORT: '0',
      CLI_MANAGER_HOST: '127.0.0.1', CLI_MANAGER_ALLOWED_ORIGINS: '',
      CLI_MANAGER_CAPABILITY_TOKEN: capability,
      CLI_MANAGER_DB_PATH: dbPath,
      CLI_MANAGER_WORKSPACES_DIR: workspaces,
      CLI_MANAGER_FLOW_DIR: path.join(root, 'flows'),
      CLI_MANAGER_SESSION_STATE_DIR: path.join(home, '.copilot', 'session-state'),
      COPILOT_APP_DB_PATH: path.join(home, '.copilot', 'data.db'),
      COPILOT_SESSION_STORE_PATH: path.join(home, '.copilot', 'session-store.db'),
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
      MESSAGING_TEST_LAUNCH_LOG: launchLog,
      MESSAGING_TEST_BASE_FILE: baseFile,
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
  const text = await response.text();
  const result = (text ? JSON.parse(text) : {}) as T;
  assert.equal(response.status, expected, `${method} ${route}: ${text}`);
  return result;
}

function tokenFor(id: string): string {
  const match = fs.readFileSync(path.join(workspaces, id, 'AGENTS.md'), 'utf8').match(/- Access token: `([^`]+)`/);
  assert.ok(match);
  return match[1];
}

async function until<T>(label: string, check: () => Promise<T | null | undefined | false>, timeout = 15000): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const list = async () => (await request<{ todos: Todo[] }>('/api/todos')).todos;
const find = async (id: string) => (await list()).find((todo) => todo.id === id);
const launches = () => fs.readFileSync(terminalLog, 'utf8').split('\n---\n').filter((script) => script.includes('copilot'));

async function main() {
  await start();
  const tab = await request<{ id: string }>('/api/tabs', 'POST', { name: 'Todo project' }, undefined, 201);
  const session = await request<SessionWithAgents>('/api/sessions', 'POST',
    { name: 'Builder', tabId: tab.id, permission_mode: 'full_access', no_ask_user: 1 }, undefined, 201);

  // A reminder already due fires on its own (first tick runs shortly after start), only once.
  const past = new Date(Date.now() - 60_000).toISOString();
  const reminder = await request<Todo>('/api/todos', 'POST', { title: 'Check the PR', dueAt: past }, undefined, 201);
  const later = await request<Todo>('/api/todos', 'POST',
    { title: 'Tomorrow thing', dueAt: new Date(Date.now() + 86_400_000).toISOString() }, undefined, 201);
  assert.equal(reminder.action, 'remind');

  // Validation.
  await request('/api/todos', 'POST', {}, undefined, 400);
  await request('/api/todos', 'POST', { action: 'prompt', prompt: 'hi' }, undefined, 400);
  await request('/api/todos', 'POST', { action: 'follow_up', prompt: 'hi' }, undefined, 400);
  await request('/api/todos', 'POST', { action: 'follow_up', prompt: 'hi', sessionId: 'nope' }, undefined, 404);
  await request('/api/todos', 'POST', { action: 'prompt', prompt: 'hi', tabId: 'nope' }, undefined, 404);
  await request('/api/todos', 'POST', { title: 'x', dueAt: 'not a date' }, undefined, 400);
  await request('/api/todos/nope', 'PATCH', { done: true }, undefined, 404);

  const fired = await until('reminder to fire', async () => {
    const current = await find(reminder.id);
    return current?.outcome === 'reminded' ? current : null;
  }, 40_000);
  assert.ok(fired.firedAt);
  assert.equal((await find(later.id))!.firedAt, null);
  await until('desktop alert', async () => /display notification.*To-do: Check the PR/s.test(fs.readFileSync(terminalLog, 'utf8')));

  // Moving the time re-arms it; ticking it off and back works.
  const rearmed = await request<Todo>(`/api/todos/${reminder.id}`, 'PATCH', { dueAt: new Date(Date.now() + 3_600_000).toISOString() });
  assert.equal(rearmed.firedAt, null);
  assert.equal(rearmed.outcome, null);
  assert.equal((await request<Todo>(`/api/todos/${reminder.id}`, 'PATCH', { done: true })).done, true);
  await request(`/api/todos/${reminder.id}/run`, 'POST', undefined, undefined, 409);
  assert.equal((await request<Todo>(`/api/todos/${reminder.id}`, 'PATCH', { done: false })).done, false);

  // In progress: its own status; "not done" keeps it in progress; done and back to open clear done_at.
  const working = await request<Todo>(`/api/todos/${reminder.id}`, 'PATCH', { status: 'in_progress' });
  assert.equal(working.status, 'in_progress');
  assert.equal(working.done, false);
  await request(`/api/todos/${reminder.id}`, 'PATCH', { status: 'paused' }, undefined, 400);
  assert.equal((await request<Todo>(`/api/todos/${reminder.id}`, 'PATCH', { done: false })).status, 'in_progress');
  const finished = await request<Todo>(`/api/todos/${reminder.id}`, 'PATCH', { status: 'done' });
  assert.equal(finished.done, true);
  assert.ok(finished.doneAt);
  const reopened = await request<Todo>(`/api/todos/${reminder.id}`, 'PATCH', { status: 'open' });
  assert.equal(reopened.status, 'open');
  assert.equal(reopened.doneAt, null);
  // The older database was migrated in place and its to-do can be started.
  assert.equal((await request<Todo>('/api/todos/old-todo', 'PATCH', { status: 'in_progress' })).title, 'From before');

  // "Start a session with a prompt": a new session in the tab, its terminal running copilot -i <prompt>.
  const prompt = "Review yesterday's PRs\nthen write $HOME `notes`";
  const starter = await request<Todo>('/api/todos', 'POST',
    { action: 'prompt', prompt, tabId: tab.id, permissionMode: 'workspace_tools' }, undefined, 201);
  assert.equal(starter.title, "Review yesterday's PRs");
  const started = await request<Todo>(`/api/todos/${starter.id}/run`, 'POST');
  assert.equal(started.outcome, 'opened', started.outcomeDetail ?? '');
  const created = (await request<SessionWithAgents[]>('/api/sessions')).find((item) => item.id === started.resultSessionId);
  assert.ok(created, 'the to-do created a session');
  assert.equal(created!.tab_id, tab.id);
  assert.equal(created!.name, "Review yesterday's PRs");
  assert.equal(created!.permission_mode, 'workspace_tools');
  // The new session is linked to the conversation its terminal starts.
  assert.match(created!.copilot_session_id ?? '', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  // The prompt reaches the shell intact: ANSI-C quoted, nothing expanded.
  assert.ok(launches().at(-1)!.includes(`copilot --session-id=${created!.copilot_session_id} `
    + "--allow-all-tools --disallow-temp-dir -i $'Review yesterday\\\\'s PRs\\\\nthen write $HOME `notes`'"),
    launches().at(-1));

  // Following up in a session whose terminal is open sends it as a message instead.
  const busyFollow = await request<Todo>('/api/todos', 'POST',
    { action: 'follow_up', prompt: 'TODO_FOLLOW check the build', sessionId: created!.id }, undefined, 201);
  const queued = await request<Todo>(`/api/todos/${busyFollow.id}/run`, 'POST');
  assert.equal(queued.outcome, 'queued', JSON.stringify(queued));
  assert.match(queued.outcomeDetail ?? '', /terminal is open/i);
  const messaging = await request<MessagingState>('/api/messaging');
  assert.ok(JSON.stringify(messaging).includes('TODO_FOLLOW check the build'), 'the follow-up became a message');

  // Following up in an idle session opens its terminal with the prompt.
  const before = launches().length;
  const follow = await request<Todo>('/api/todos', 'POST',
    { action: 'follow_up', prompt: 'Continue the refactor', sessionId: session.id, title: 'Refactor' }, undefined, 201);
  const opened = await request<Todo>(`/api/todos/${follow.id}/run`, 'POST');
  assert.equal(opened.outcome, 'opened', JSON.stringify(opened));
  assert.equal(launches().length, before + 1);
  assert.match(launches().at(-1)!, /-i 'Continue the refactor'/);

  // Control characters never reach the terminal; titles stay on one line.
  const typed = await request<Todo>('/api/todos', 'POST',
    { action: 'follow_up', sessionId: session.id, title: 'Two\nlines', prompt: 'Check\u0015 this\r\nnow' }, undefined, 201);
  assert.equal(typed.title, 'Two lines');
  assert.equal(typed.prompt, 'Check this\nnow');
  await request(`/api/todos/${typed.id}`, 'DELETE', undefined, undefined, 204);

  // The list belongs to the user: a session's token cannot read or change it.
  const listBefore = (await request<{ todos: Todo[] }>('/api/todos', 'GET')).todos;
  const asSession = async (route: string, method: string, body?: unknown) => (await fetch(`${base}${route}`, {
    method,
    headers: { 'X-CLI-Manager-Token': tokenFor(session.id), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })).status;
  assert.equal(await asSession('/api/agent/todos', 'GET'), 404);
  assert.equal(await asSession('/api/agent/todos', 'POST', { title: 'From a session' }), 404);
  assert.equal(await asSession(`/api/agent/todos/${follow.id}`, 'DELETE'), 404);
  assert.deepEqual((await request<{ todos: Todo[] }>('/api/todos', 'GET')).todos, listBefore);

  // Deleting from the board.
  await request(`/api/todos/${later.id}`, 'DELETE', undefined, undefined, 204);
  assert.equal(await find(later.id), undefined);

  // Clear done removes only done to-dos.
  const doneOne = await request<Todo>('/api/todos', 'POST', { title: 'Finished thing' }, undefined, 201);
  await request(`/api/todos/${doneOne.id}`, 'PATCH', { done: true });
  const stillOpen = (await request<{ todos: Todo[] }>('/api/todos', 'GET')).todos.filter((t) => !t.done).map((t) => t.id).sort();
  const cleared = await request<{ removed: number }>('/api/todos/clear-done', 'POST');
  assert.ok(cleared.removed >= 1);
  const left = (await request<{ todos: Todo[] }>('/api/todos', 'GET')).todos;
  assert.equal(left.some((t) => t.done), false);
  assert.deepEqual(left.map((t) => t.id).sort(), stillOpen);
  assert.equal((await request<{ removed: number }>('/api/todos/clear-done', 'POST')).removed, 0);

  // A to-do left "starting" by a restart is marked failed so it can be run again.
  await stop();
  const db = new Database(dbPath);
  db.prepare(`UPDATE todo_items SET outcome = 'firing', fired_at = ? WHERE id = ?`).run(new Date().toISOString(), follow.id);
  db.close();
  await start();
  const recovered = await find(follow.id);
  assert.equal(recovered!.outcome, 'failed');
  assert.match(recovered!.outcomeDetail ?? '', /restarted/);
  console.log('todos tests passed');
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(async () => {
    await stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
