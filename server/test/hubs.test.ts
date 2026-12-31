import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionWithAgents } from '../src/nodes/sessions/sessions';
import type { MessagingState, PublicMessage } from '../src/teamwork/messaging';
import type { HubView } from '../src/teamwork/hubs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-hubs-'));
const workspaces = path.join(root, 'workspaces');
const home = path.join(root, 'home');
const bin = path.join(root, 'bin');
const launchLog = path.join(root, 'wakes.jsonl');
const baseFile = path.join(root, 'base-url');
const capability = 'hubs-test-capability-000000000000000001';
fs.mkdirSync(path.join(home, '.copilot'), { recursive: true });
fs.mkdirSync(bin);
fs.copyFileSync(path.join(__dirname, 'fixtures/messaging-copilot.cjs'), path.join(bin, 'copilot'));
fs.chmodSync(path.join(bin, 'copilot'), 0o755);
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
      CLI_MANAGER_DB_PATH: path.join(root, 'test.db'),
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

const sessionById = async (id: string) =>
  (await request<SessionWithAgents[]>('/api/sessions')).find((session) => session.id === id)!;
const state = () => request<MessagingState>('/api/messaging');
const message = (id: string) => request<PublicMessage>(`/api/messaging/messages/${id}`);
const wakes = () => fs.readFileSync(launchLog, 'utf8').trim().split('\n').filter(Boolean)
  .map((line) => JSON.parse(line) as { cwd: string; args: string[]; background: string | null });
const wakesFor = (id: string) => wakes().filter((wake) => wake.cwd === fs.realpathSync(path.join(workspaces, id)));

async function until<T>(label: string, check: () => Promise<T | null | undefined | false>, timeout = 15000): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}`);
}


type AgentHub = HubView & { board: string };
type Task = { id: string; status: string; owner_session_id: string | null; depends_on?: string[] };

async function main() {
  await start();
  const tab = await request<{ id: string }>('/api/tabs', 'POST', { name: 'Hub project' }, undefined, 201);
  const otherTab = await request<{ id: string }>('/api/tabs', 'POST', { name: 'Other project' }, undefined, 201);
  const make = (name: string, extra: Record<string, unknown> = { permission_mode: 'full_access', no_ask_user: 1 }, tabId = tab.id) =>
    request<SessionWithAgents>('/api/sessions', 'POST', { name, tabId, ...extra }, undefined, 201);
  const a = await make('Alpha');
  const b = await make('Beta');
  const careful = await make('Careful', { permission_mode: 'ask' });
  const walled = await make('Walled');
  const outsider = await make('Outsider', undefined, otherTab.id);
  const aToken = tokenFor(a.id);
  const bToken = tokenFor(b.id);
  const carefulToken = tokenFor(careful.id);
  const hub = (id: string) => request<HubView>(`/api/hubs/${id}`);
  const settle = () => until('deliveries to finish', async () => (await state()).deliveries.every((d) => d.status !== 'running'), 20000);

  // Create a hub and add members; same project and no boundary required.
  const team = await request<HubView>('/api/hubs', 'POST', { name: 'Team', goal: 'Ship the thing', tabId: tab.id, posX: 10, posY: 20 }, undefined, 201);
  assert.equal(team.status, 'open');
  assert.equal(team.max_rounds, 8);
  assert.equal(team.max_messages, 50);
  assert.equal(team.max_minutes, 60);
  for (const s of [a, b, careful]) await request(`/api/hubs/${team.id}/members`, 'POST', { sessionId: s.id }, undefined, 201);
  await request(`/api/hubs/${team.id}/members`, 'POST', { sessionId: outsider.id }, undefined, 400);
  await request('/api/context-links', 'POST', { sourceSessionId: a.id, targetSessionId: walled.id, linkType: 'boundary' }, undefined, 201);
  await request(`/api/hubs/${team.id}/members`, 'POST', { sessionId: walled.id }, undefined, 403);
  assert.equal((await fetch(`${base}/api/agent/hubs`)).status, 401);
  assert.equal((await request<{ hubs: HubView[] }>('/api/agent/hubs', 'GET', undefined, aToken)).hubs.length, 1);
  await request(`/api/agent/hubs/${team.id}`, 'GET', undefined, tokenFor(walled.id), 404);
  assert.ok((await state() as MessagingState & { hubs: HubView[] }).hubs.some((h) => h.id === team.id), 'hubs are in the messaging state');

  // A user post wakes every idle member once, with the board and rules; silence is recorded as a pass.
  const beforeA = wakesFor(a.id).length;
  await request(`/api/hubs/${team.id}/posts`, 'POST', { body: 'Hello team, plan first.' }, undefined, 201);
  await until('both members to pass', async () => (await hub(team.id)).posts.filter((p) => p.kind === 'pass').length === 2, 20000);
  await settle();
  const wakeA = wakesFor(a.id).slice(beforeA);
  assert.equal(wakeA.length, 1);
  const prompt = wakeA[0].args[wakeA[0].args.indexOf('-p') + 1];
  assert.match(prompt, /in group chat "Team" \(hub /);
  assert.match(prompt, /Group chat rules:/);
  assert.match(prompt, /Goal: Ship the thing/);
  assert.match(prompt, /do not post/);
  assert.match(prompt, /Should I answer\?/);
  assert.match(prompt, /ai-space-group-chat skill/);
  assert.match(prompt, /\(hub [^)]+\) — sent to everyone at /);
  assert.equal((await hub(team.id)).activity, 'quiet');
  // The "ask" member is not woken; its copy waits in its inbox and its board is readable.
  const carefulInbox = await request<{ messages: PublicMessage[] }>('/api/agent/messages', 'GET', undefined, carefulToken);
  assert.ok(carefulInbox.messages.some((m) => m.body === 'Hello team, plan first.' && (m as PublicMessage & { hub_name: string }).hub_name === 'Team'));
  const board = await request<AgentHub>(`/api/agent/hubs/${team.id}`, 'GET', undefined, carefulToken);
  assert.match(board.board, /Group chat "Team"/);
  // Hub copies stay out of the direct message list.
  assert.ok(!(await state()).messages.some((m) => m.body === 'Hello team, plan first.'));

  // Mentions reach only who is named; repeats are refused.
  const beforeB = wakesFor(b.id).length;
  await request(`/api/agent/hubs/${team.id}/posts`, 'POST', { body: 'Careful, please review.', to: ['Careful'] }, aToken, 201);
  await request(`/api/agent/hubs/${team.id}/posts`, 'POST', { body: 'careful, please review', to: ['Careful'] }, aToken, 409);
  await request(`/api/agent/hubs/${team.id}/posts`, 'POST', { body: 'x', to: ['Nobody'] }, aToken, 400);
  await request(`/api/agent/hubs/${team.id}/posts`, 'POST', { body: 'I am not here' }, tokenFor(outsider.id), 404);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(wakesFor(b.id).length, beforeB, 'an unmentioned member is not woken');
  const inbox2 = await request<{ messages: PublicMessage[] }>('/api/agent/messages', 'GET', undefined, carefulToken);
  assert.equal(inbox2.messages.length, 1);
  assert.equal(inbox2.messages[0].body, 'Careful, please review.');
  assert.equal(inbox2.messages[0].hop, 1, 'an agent post with nothing received is round 1');

  // A post addressed to one member tells that member it was sent to them only.
  const beforeOnly = wakesFor(b.id).length;
  await request(`/api/hubs/${team.id}/posts`, 'POST', { body: 'Beta, check the logs.', to: ['Beta'] }, undefined, 201);
  await until('Beta to be woken', async () => wakesFor(b.id).length > beforeOnly, 20000);
  await settle();
  const onlyWake = wakesFor(b.id)[beforeOnly];
  assert.match(onlyWake.args[onlyWake.args.indexOf('-p') + 1], /— sent to you only at /);

  // A member that stays silent with no final text passed; it did not fail.
  for (const marker of ['HUB_TEST_SILENT_REPORTLESS', 'HUB_TEST_SILENT_EMPTY']) {
    const passes = (await hub(team.id)).posts.filter((p) => p.kind === 'pass').length;
    await request(`/api/hubs/${team.id}/posts`, 'POST', { body: `${marker} nothing for anyone` }, undefined, 201);
    await until(`${marker} passes`, async () => (await hub(team.id)).posts.filter((p) => p.kind === 'pass').length === passes + 2, 20000);
    await settle();
    const latest = (await state()).deliveries.filter((d) => [a.id, b.id].includes(d.session_id)).slice(0, 2);
    assert.deepEqual(latest.map((d) => d.status), ['completed', 'completed'], `${marker}: silent wakes complete`);
  }

  // Tasks: dependencies block, claims are exclusive, overlapping areas need force.
  await request(`/api/hubs/${team.id}`, 'PATCH', { leadSessionId: careful.id });
  // Card look: four colors and three sizes only, and it does not count as activity.
  const beforeLook = await hub(team.id);
  const styled = await request<{ card_size: string | null; card_color: string | null; updated_at: string }>(
    `/api/hubs/${team.id}`, 'PATCH', { card_size: 'small', card_color: 'green' });
  assert.deepEqual([styled.card_size, styled.card_color, styled.updated_at], ['small', 'green', beforeLook.updated_at]);
  await request(`/api/hubs/${team.id}`, 'PATCH', { card_color: 'purple' }, undefined, 400);
  await request(`/api/sessions/${a.id}`, 'PATCH', { card_size: 'giant' }, undefined, 400);
  assert.equal((await request<{ card_color: string | null }>(`/api/sessions/${a.id}`, 'PATCH', { card_color: 'rose' })).card_color, 'rose');
  assert.equal((await request<{ card_size: string | null }>(`/api/hubs/${team.id}`, 'PATCH', { card_size: 'medium', card_color: null })).card_size, null);
  const t1 = (await request<{ task: Task }>(`/api/agent/hubs/${team.id}/tasks`, 'POST', { title: 'API', areas: ['src/api/'] }, aToken, 201)).task;
  const t2 = (await request<{ task: Task }>(`/api/agent/hubs/${team.id}/tasks`, 'POST', { title: 'UI', areas: ['src/ui'], dependsOn: [t1.id] }, aToken, 201)).task;
  await request(`/api/agent/hubs/${team.id}/tasks`, 'POST', { title: 'Sneaky', assignee: b.id }, aToken, 403);
  await request(`/api/agent/hubs/${team.id}/tasks/${t2.id}/claim`, 'POST', {}, bToken, 409);
  assert.equal((await request<{ task: Task }>(`/api/agent/hubs/${team.id}/tasks/${t1.id}/claim`, 'POST', {}, aToken)).task.status, 'claimed');
  await request(`/api/agent/hubs/${team.id}/tasks/${t1.id}/claim`, 'POST', {}, bToken, 409);
  const t3 = (await request<{ task: Task }>(`/api/agent/hubs/${team.id}/tasks`, 'POST', { title: 'Routes', areas: ['src/api/routes'] }, bToken, 201)).task;
  const clash = await request<{ error: string }>(`/api/agent/hubs/${team.id}/tasks/${t3.id}/claim`, 'POST', {}, bToken, 409);
  assert.match(clash.error, /Overlap/);
  await request(`/api/agent/hubs/${team.id}/tasks/${t3.id}/claim`, 'POST', { force: true }, bToken);
  await request(`/api/agent/hubs/${team.id}/tasks/${t1.id}/done`, 'POST', { result: 'Done' }, bToken, 403);
  await request(`/api/agent/hubs/${team.id}/tasks/${t1.id}/done`, 'POST', { result: 'Endpoints ready' }, aToken);
  const leadInbox = await request<{ messages: PublicMessage[] }>('/api/agent/messages', 'GET', undefined, carefulToken);
  assert.ok(leadInbox.messages.some((m) => /Task "API" is done/.test(m.body) && /Now unblocked: "UI"/.test(m.body)), 'the lead hears about finished tasks');
  await request(`/api/agent/hubs/${team.id}/tasks/${t2.id}/claim`, 'POST', {}, bToken);

  // Decisions and ending: only the lead (or the user).
  await request(`/api/agent/hubs/${team.id}/decisions`, 'POST', { text: 'Use REST' }, bToken, 403);
  await request(`/api/agent/hubs/${team.id}/decisions`, 'POST', { text: 'Use REST' }, carefulToken, 201);
  await request(`/api/agent/hubs/${team.id}/done`, 'POST', { summary: 'mine' }, bToken, 403);
  const closed = await request<{ closed: boolean }>(`/api/agent/hubs/${team.id}/done`, 'POST', { summary: 'API and UI split, REST chosen.' }, carefulToken);
  assert.equal(closed.closed, true);
  const after = await hub(team.id);
  assert.equal(after.status, 'closed');
  assert.ok(after.summary_document_id, 'closing writes a summary document');
  const summaryDoc = await sessionById(after.summary_document_id!);
  assert.equal(summaryDoc.kind, 'document');
  assert.equal(summaryDoc.tab_id, tab.id);
  await request(`/api/agent/hubs/${team.id}/posts`, 'POST', { body: 'Late idea' }, aToken, 409);
  await request(`/api/hubs/${team.id}`, 'PATCH', { status: 'open' });
  assert.equal((await hub(team.id)).status, 'open');

  // Rounds: two members answering each other stop at the round limit and wait for the user.
  const loop = await request<HubView>('/api/hubs', 'POST', { name: 'Loop', tabId: tab.id, maxRounds: 3, members: [a.id, b.id] }, undefined, 201);
  await request(`/api/hubs/${loop.id}/posts`, 'POST', { body: 'HUB_TEST_PINGPONG start' }, undefined, 201);
  const paused = await until('the loop to pause', async () => { const h = await hub(loop.id); return h.status === 'paused' ? h : null; }, 30000);
  assert.match(paused.pause_reason ?? '', /3 rounds/);
  await settle();
  const stopped = await hub(loop.id);
  assert.ok(stopped.posts.filter((p) => p.kind === 'message').every((p) => p.round <= 4));
  assert.ok(stopped.held > 0, 'copies past the limit are held');
  const wakesWhilePaused = wakes().length;
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(wakes().length, wakesWhilePaused, 'nobody is woken while paused');
  // Closing drops waiting copies.
  await request(`/api/hubs/${loop.id}`, 'PATCH', { status: 'closed' });
  assert.equal((await hub(loop.id)).held, 0);
  await settle();

  // Message limit pauses even without rounds.
  const chatty = await request<HubView>('/api/hubs', 'POST', { name: 'Chatty', tabId: tab.id, maxMessages: 2, members: [a.id, careful.id] }, undefined, 201);
  for (const body of ['one', 'two']) await request(`/api/agent/hubs/${chatty.id}/posts`, 'POST', { body }, aToken, 201);
  const third = await request<{ status: string }>(`/api/agent/hubs/${chatty.id}/posts`, 'POST', { body: 'three' }, aToken, 201);
  assert.equal(third.status, 'paused');
  // The user speaking resumes a limit pause with a fresh budget.
  await request(`/api/hubs/${chatty.id}/posts`, 'POST', { body: 'Go on.' }, undefined, 201);
  const resumed = await hub(chatty.id);
  assert.equal(resumed.status, 'open');
  assert.equal(resumed.agent_posts, 0);
  assert.equal(resumed.held, 0);

  // Agents can start their own hub with nodes they manage, and without a lead everyone must say done.
  await request('/api/agent/hubs', 'POST', { name: 'Mine', members: [b.id] }, aToken, 403);
  const own = await request<AgentHub>('/api/agent/hubs', 'POST', { name: 'Mine', goal: 'Solo' }, aToken, 201);
  assert.deepEqual(own.members.map((m) => m.session_id), [a.id]);
  assert.equal(own.tab_id, tab.id);
  await request(`/api/agent/hubs/${own.id}/members`, 'POST', { sessionId: b.id }, aToken, 403);
  // A worker that can never run unattended could never be woken by a post: refused up front.
  const created = await request<{ id: string }>('/api/agent/cognition/actions', 'POST',
    { action: 'create_session', name: 'Quiet worker' }, aToken);
  await request(`/api/sessions/${created.id}`, 'PATCH', { permission_mode: 'ask' });
  const refusedHub = await fetch(`${base}/api/agent/hubs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CLI-Manager-Token': aToken },
    body: JSON.stringify({ name: 'Never answered', members: [created.id] }),
  });
  assert.equal(refusedHub.status, 409);
  assert.match(((await refusedHub.json()) as { error: string }).error, /"Quiet worker" cannot run unattended/);
  await request(`/api/agent/hubs/${own.id}/members`, 'POST', { sessionId: created.id }, aToken, 409);
  await request(`/api/sessions/${created.id}`, 'PATCH', { permission_mode: 'full_access' });
  await request(`/api/agent/hubs/${own.id}/members`, 'POST', { sessionId: created.id }, aToken, 201);
  await request(`/api/sessions/${created.id}`, 'DELETE');
  // Documents keep their own error rather than a permission hint they can't act on.
  const doc = await request<{ id: string }>('/api/agent/documents', 'POST', { name: 'Notes', content: '# Notes' }, aToken, 201);
  const docMember = await fetch(`${base}/api/agent/hubs/${own.id}/members`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CLI-Manager-Token': aToken },
    body: JSON.stringify({ sessionId: doc.id }),
  });
  assert.equal(docMember.status, 400);
  assert.match(((await docMember.json()) as { error: string }).error, /Documents cannot join a group chat/);
  await request(`/api/sessions/${doc.id}`, 'DELETE');
  await request(`/api/hubs/${own.id}/members`, 'POST', { sessionId: careful.id }, undefined, 201);
  const vote = await request<{ closed: boolean; waitingFor: string[] }>(`/api/agent/hubs/${own.id}/done`, 'POST', {}, aToken);
  assert.deepEqual(vote, { closed: false, waitingFor: ['Careful'] });
  assert.equal((await request<{ closed: boolean }>(`/api/agent/hubs/${own.id}/done`, 'POST', {}, carefulToken)).closed, true);
  assert.equal((await hub(own.id)).summary_document_id, null, 'no summary document when nobody talked');

  // A deleted task no longer blocks the tasks that depended on it.
  const deps = await request<HubView>('/api/hubs', 'POST', { name: 'Deps', tabId: tab.id, members: [a.id, careful.id] }, undefined, 201);
  const first = (await request<{ task: Task }>(`/api/agent/hubs/${deps.id}/tasks`, 'POST', { title: 'First' }, aToken, 201)).task;
  const second = (await request<{ task: Task }>(`/api/agent/hubs/${deps.id}/tasks`, 'POST', { title: 'Second', dependsOn: [first.id] }, aToken, 201)).task;
  await request(`/api/agent/hubs/${deps.id}/tasks/${second.id}/claim`, 'POST', {}, aToken, 409);
  await request(`/api/hubs/${deps.id}/tasks/${first.id}`, 'DELETE');
  assert.deepEqual((await hub(deps.id)).tasks.find((t) => t.id === second.id)?.depends_on, []);
  await request(`/api/agent/hubs/${deps.id}/tasks/${second.id}/claim`, 'POST', {}, aToken);
  await request(`/api/agent/hubs/${deps.id}/tasks/${second.id}/done`, 'POST', { result: 'ok' }, aToken);

  // A task notice sent while paused waits and goes out on resume.
  const inboxOf = async (token: string) => (await request<{ messages: PublicMessage[] }>('/api/agent/messages', 'GET', undefined, token)).messages;
  await inboxOf(carefulToken);
  await request(`/api/hubs/${deps.id}`, 'PATCH', { status: 'paused' });
  await request(`/api/hubs/${deps.id}/tasks`, 'POST', { title: 'Later', assignee: careful.id }, undefined, 201);
  assert.ok((await hub(deps.id)).held > 0, 'the notice is held while paused');
  assert.ok(!(await inboxOf(carefulToken)).some((m) => /Task "Later"/.test(m.body)));
  await request(`/api/hubs/${deps.id}`, 'PATCH', { status: 'open' });
  const notice = (await inboxOf(carefulToken)).find((m) => /Task "Later"/.test(m.body));
  assert.ok(notice, 'the held notice is delivered on resume');

  // Replying to a hub copy keeps the hub's error codes.
  await request('/api/agent/messages', 'POST', { replyTo: notice.id, body: 'On it.' }, carefulToken, 201);
  await request('/api/agent/messages', 'POST', { replyTo: notice.id, body: 'on it' }, carefulToken, 409);
  await settle();

  // A boundary drawn after joining cuts the member off.
  const late = await make('Late');
  await request(`/api/hubs/${deps.id}/members`, 'POST', { sessionId: late.id }, undefined, 201);
  await request('/api/context-links', 'POST', { sourceSessionId: a.id, targetSessionId: late.id, linkType: 'boundary' }, undefined, 201);
  await request(`/api/agent/hubs/${deps.id}`, 'GET', undefined, tokenFor(late.id), 403);
  await request(`/api/agent/hubs/${deps.id}/posts`, 'POST', { body: 'Anyone there?' }, aToken, 403);
  await request(`/api/agent/hubs/${deps.id}/posts`, 'POST', { body: 'Still fine.' }, carefulToken, 201);
  await settle();

  // Muting stops a member's copies; deleting a hub removes it.
  await request(`/api/hubs/${chatty.id}/members/${careful.id}`, 'PATCH', { muted: true });
  await request(`/api/agent/hubs/${chatty.id}/posts`, 'POST', { body: 'nobody hears' }, aToken, 201);
  assert.equal((await request<{ messages: PublicMessage[] }>('/api/agent/messages', 'GET', undefined, carefulToken)).messages
    .filter((m) => m.body === 'nobody hears').length, 0);
  await request(`/api/hubs/${chatty.id}`, 'DELETE');
  await request(`/api/hubs/${chatty.id}`, 'GET', undefined, undefined, 404);

  // Waking teammates: idle ones start once; muted and "ask" members say why they cannot be woken.
  await settle();
  const wakeHub = await request<HubView>('/api/hubs', 'POST', { name: 'Wake chat', tabId: tab.id }, undefined, 201);
  const quiet = await make('Quiet');
  for (const s of [a, b, careful, quiet]) await request(`/api/hubs/${wakeHub.id}/members`, 'POST', { sessionId: s.id }, undefined, 201);
  await request(`/api/hubs/${wakeHub.id}/members/${quiet.id}`, 'PATCH', { muted: true });
  type Wake = { members: { name: string; state: string; reason: string | null }[] };
  const presence = await request<{ members: { name: string; presence: string }[] }>(`/api/agent/hubs/${wakeHub.id}`, 'GET', undefined, aToken);
  assert.equal(presence.members.find((m) => m.name === 'Beta')?.presence, 'idle');
  assert.equal(presence.members.find((m) => m.name === 'Careful')?.presence, 'cannot_wake');
  const beforeWake = wakesFor(b.id).length;
  await request(`/api/agent/hubs/${wakeHub.id}/wake`, 'POST', {}, aToken, 400);
  await request(`/api/agent/hubs/${wakeHub.id}/wake`, 'POST', { message: 'Hi' }, tokenFor(outsider.id), 404);
  const woke = await request<Wake>(`/api/agent/hubs/${wakeHub.id}/wake`, 'POST', { message: 'Please start on the docs.' }, aToken);
  assert.deepEqual(Object.fromEntries(woke.members.map((m) => [m.name, m.state])),
    { Beta: 'woken', Careful: 'cannot_wake', Quiet: 'cannot_wake' });
  assert.ok(woke.members.filter((m) => m.state === 'cannot_wake').every((m) => m.reason), 'each refusal has a reason');
  const again = await request<Wake>(`/api/agent/hubs/${wakeHub.id}/wake`, 'POST', { message: 'Are you there?', to: ['Beta'] }, aToken);
  assert.ok(['awake', 'already_waking'].includes(again.members[0].state), JSON.stringify(again));
  await until('Beta to be woken', async () => wakesFor(b.id).length > beforeWake, 20000);
  await settle();
  assert.equal(wakesFor(b.id).length, beforeWake + 1, 'waking twice starts one run');

  // A deleted member leaves its hubs and its claims reopen.
  await request(`/api/sessions/${b.id}`, 'DELETE');
  const reopened = await hub(team.id);
  assert.ok(!reopened.members.some((m) => m.session_id === b.id));
  assert.ok(reopened.tasks.every((t) => t.owner_session_id !== b.id));

  // Long chats come in pages: the newest 40 with the hub, earlier ones on request.
  const long = await request<HubView>('/api/hubs', 'POST', { name: 'Long chat', tabId: tab.id }, undefined, 201);
  const existing = (await request<{ posts: HubView['posts'] }>(`/api/hubs/${long.id}/posts?limit=100`)).posts.length;
  for (let i = 1; i <= 50; i++) await request(`/api/hubs/${long.id}/posts`, 'POST', { body: `Note ${i}` }, undefined, 201);
  const postTotal = existing + 50;
  const newest = await hub(long.id);
  assert.equal(newest.posts.length, 40);
  assert.equal(newest.has_older_posts, true);
  assert.equal(newest.posts.at(-1)!.body, 'Note 50');
  type Page = { posts: HubView['posts']; has_more: boolean };
  const earlier = await request<Page>(`/api/hubs/${long.id}/posts?before=${newest.posts[0].id}`);
  assert.equal(earlier.posts.length, postTotal - 40);
  assert.equal(earlier.has_more, false);
  assert.equal(earlier.posts.at(-1)!.body, 'Note 10');
  const everything = [...earlier.posts, ...newest.posts];
  assert.equal(new Set(everything.map((p) => p.id)).size, postTotal, 'pages do not overlap or skip');
  const fewer = await request<Page>(`/api/hubs/${long.id}/posts?limit=5&before=${newest.posts[0].id}`);
  assert.deepEqual(fewer.posts.map((p) => p.body), ['Note 6', 'Note 7', 'Note 8', 'Note 9', 'Note 10']);
  assert.equal(fewer.has_more, true);
  await request(`/api/hubs/${long.id}/posts?limit=0`, 'GET', undefined, undefined, 400);
  await request(`/api/hubs/${long.id}/posts?limit=101`, 'GET', undefined, undefined, 400);
  await request(`/api/hubs/${long.id}/posts?before=${earlier.posts[0].id.slice(0, 8)}x`, 'GET', undefined, undefined, 404);
  await request(`/api/hubs/${long.id}/posts?before=${newest.posts[0].id}`, 'GET', undefined, undefined, 200);
  await request(`/api/hubs/${team.id}/posts?before=${newest.posts[0].id}`, 'GET', undefined, undefined, 404);

  console.log('hub tests passed');
}

main().then(
  async () => { await stop(); fs.rmSync(root, { recursive: true, force: true }); },
  async (error) => { await stop(); console.error(error); process.exitCode = 1; }
);
