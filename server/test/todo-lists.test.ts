import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-todo-lists-'));
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'todo-lists.db');
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(root, 'ws');
process.env.CLI_MANAGER_DATABASES_DIR = path.join(root, 'databases');
process.env.CLI_MANAGER_SCHEDULED_AGENTS_DIR = path.join(root, 'sched');

const { getDb } = require('../src/db/db');
const { createTab } = require('../src/projects/tabs');
const { createSession, getSessionToken } = require('../src/nodes/sessions/sessions');
const { createDocument } = require('../src/nodes/documents/documents');
const {
  addTodoItems, agentTodoListsRouter, createTodoList, getTodoList, linkTodoList, listTodoLists, unlinkTodoList, updateTodoItem,
} = require('../src/nodes/todo-lists');
const { exportSpace, importSpace } = require('../src/projects/space-transfer');

const refuses = (fn: () => unknown, status: number) =>
  assert.throws(fn, (error: any) => error.status === status);

async function main() {
  getDb();
  const tab = createTab('TODO space');
  const other = createTab('Other space');
  const ann = createSession({ name: 'Ann', tabId: tab.id });
  const ben = createSession({ name: 'Ben', tabId: tab.id });
  const stranger = createSession({ name: 'Stranger', tabId: other.id });
  const doc = createDocument({ name: 'Notes', content: '# Notes', tabId: tab.id }).session_id;

  const list = createTodoList({ name: 'Release', tabId: tab.id });
  linkTodoList(list.id, ann.id);
  linkTodoList(list.id, ben.id);
  refuses(() => linkTodoList(list.id, doc), 409);
  refuses(() => linkTodoList(list.id, stranger.id), 400);
  const hidden = createTodoList({ name: 'Not connected', tabId: tab.id });

  const app = express();
  app.use(express.json());
  app.use('/lists', agentTodoListsRouter((owner: string, node: string) => owner === ann.id && node === ben.id));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const call = async (sessionId: string | null, method: string, route: string, body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as any).port}/lists${route}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(sessionId ? { 'X-CLI-Manager-Token': getSessionToken(sessionId) } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() as any };
  };
  try {
    // Sessions reach only the lists connected to them.
    assert.equal((await call(null, 'GET', '/')).status, 401);
    assert.deepEqual((await call(ann.id, 'GET', '/')).body.lists.map((l: any) => l.name), ['Release']);
    assert.equal((await call(ann.id, 'GET', `/${hidden.id}`)).status, 404);
    assert.equal((await call(stranger.id, 'POST', `/${list.id}/items`, { title: 'Sneaky' })).status, 404);

    // Starting an item claims it: nobody else can change or remove it until it is given back or done.
    const added = await call(ann.id, 'POST', `/${list.id}/items`, { items: ['Tag', { title: 'Publish', notes: 'After the tag' }] });
    assert.equal(added.status, 201);
    const [tag, publish] = added.body.items;
    assert.deepEqual([tag.status, tag.owner, tag.added_by], ['open', null, 'Ann']);
    const started = await call(ann.id, 'PATCH', `/${list.id}/items/${tag.id}`, { status: 'in_progress' });
    assert.deepEqual([started.body.items[0].owner, started.body.items[0].mine], ['Ann', true]);
    assert.equal((await call(ben.id, 'PATCH', `/${list.id}/items/${tag.id}`, { status: 'in_progress' })).status, 409);
    assert.equal((await call(ben.id, 'DELETE', `/${list.id}/items/${tag.id}`)).status, 409);
    assert.equal((await call(ben.id, 'PATCH', `/${list.id}/items/${publish.id}`, { status: 'paused' })).status, 400);
    await call(ben.id, 'PATCH', `/${list.id}/items/${publish.id}`, { status: 'done' });
    assert.ok(getTodoList(list.id).items[1].done_at);

    // Disconnecting a session gives back what it was working on, but keeps what it finished.
    unlinkTodoList(list.id, ann.id);
    unlinkTodoList(list.id, ben.id);
    assert.deepEqual(getTodoList(list.id).items.map((i: any) => [i.status, i.owner_name]), [['open', null], ['done', 'Ben']]);

    // Agents may connect only themselves and nodes they created; a refusal leaves no half-made list.
    const before = listTodoLists().length;
    assert.equal((await call(ben.id, 'POST', '/', { name: 'Mine', sessions: [ann.id] })).status, 403);
    assert.equal(listTodoLists().length, before);
    const made = await call(ann.id, 'POST', '/', { name: 'Shared', sessions: [ben.id], items: ['First'] });
    assert.equal(made.status, 201);
    assert.deepEqual(made.body.sessions.map((s: any) => s.name).sort(), ['Ann', 'Ben']);
  } finally {
    server.close();
  }

  // Export and import keep items and links, and drop who was working on what.
  linkTodoList(list.id, ann.id);
  updateTodoItem(list.id, getTodoList(list.id).items[0].id, { status: 'in_progress' }, ann.id);
  addTodoItems(hidden.id, [{ title: 'Later', notes: '' }], 'You');
  const file = JSON.parse(JSON.stringify(await exportSpace(tab.id)));
  const imported = await importSpace(file, { name: 'Imported TODO space' });
  const copies = listTodoLists().filter((l: any) => l.tab_id === imported.tab.id);
  assert.deepEqual(copies.map((l: any) => l.name).sort(), ['Not connected', 'Release', 'Shared']);
  const release = copies.find((l: any) => l.name === 'Release');
  assert.deepEqual(release.items.map((i: any) => [i.title, i.status, i.owner_session_id]), [['Tag', 'open', null], ['Publish', 'done', null]]);
  assert.deepEqual(release.links.map((l: any) => l.session_name), ['Ann']);
  assert.notEqual(release.links[0].session_id, ann.id);

  console.log('todo-lists tests passed');
}

main().finally(() => fs.rmSync(root, { recursive: true, force: true })).catch((error) => {
  console.error(error);
  process.exit(1);
});
