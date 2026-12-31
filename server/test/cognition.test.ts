import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import type { getCognitionGraph, getCognitionRun } from '../src/agents/cognition';
import type { SessionWithAgents } from '../src/nodes/sessions/sessions';
import type { ContextLink } from '../src/relationships/context';

type Graph = ReturnType<typeof getCognitionGraph>;
type Node = Graph['self'];
type Run = ReturnType<typeof getCognitionRun>;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-cognition-'));
const workspaces = path.join(root, 'workspaces');
const home = path.join(root, 'home');
const bin = path.join(root, 'bin');
const launchLog = path.join(root, 'worker-launches.jsonl');
const capability = 'cognition-test-capability-0000000000001';
fs.mkdirSync(path.join(home, '.copilot'), { recursive: true });
fs.mkdirSync(bin);
fs.copyFileSync(path.join(__dirname, 'fixtures/cognition-copilot.cjs'), path.join(bin, 'copilot'));
fs.chmodSync(path.join(bin, 'copilot'), 0o755);
let child: ChildProcess | undefined;
let socket: WebSocket | undefined;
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
      COGNITION_TEST_LAUNCH_LOG: launchLog,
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
  assert.ok(match, 'generated instructions contain this node\'s own token');
  return match[1];
}

const act = <T = Node>(token: string, input: unknown, expected = 200) =>
  request<T>('/api/agent/cognition/actions', 'POST', input, token, expected);

async function waitForRun(token: string, id: string): Promise<Run> {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const run = await request<Run>(`/api/agent/cognition/runs/${id}`, 'GET', undefined, token);
    if (run.status !== 'running' && run.status !== 'paused') return run;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Worker did not finish in time');
}

async function main() {
  await start();
  const tab = await request<{ id: string }>('/api/tabs', 'POST', { name: 'Cognition project' }, undefined, 201);
  const otherTab = await request<{ id: string }>('/api/tabs', 'POST', { name: 'Other project' }, undefined, 201);
  await request(`/api/tabs/${tab.id}/context`, 'PUT', { context: 'Investigate and record verified evidence.' });
  const owner = await request<SessionWithAgents>('/api/sessions', 'POST',
    { name: 'Coordinator', tabId: tab.id, permission_mode: 'full_access', no_ask_user: 1 }, undefined, 201);
  const peer = await request<SessionWithAgents>('/api/sessions', 'POST', { name: 'Unrelated', tabId: tab.id }, undefined, 201);
  await request('/api/sessions', 'POST', { name: 'Other-project private node', tabId: otherTab.id }, undefined, 201);
  const token = tokenFor(owner.id);
  const skillPath = path.join(workspaces, owner.id, '.github/skills/ai-space-cognition/SKILL.md');
  assert.match(fs.readFileSync(skillPath, 'utf8'), /name: ai-space-cognition/);
  const groupChatSkillPath = path.join(workspaces, owner.id, '.github/skills/ai-space-group-chat/SKILL.md');
  assert.match(fs.readFileSync(groupChatSkillPath, 'utf8'), /name: ai-space-group-chat/);
  assert.match(fs.readFileSync(groupChatSkillPath, 'utf8'), /Should I answer\?/);
  assert.match(fs.readFileSync(skillPath, 'utf8'), /workers\.can_run/);
  for (const file of ['AGENTS.md', '.github/copilot-instructions.md']) {
    assert.match(fs.readFileSync(path.join(workspaces, owner.id, file), 'utf8'), /ai-space-cognition/);
    assert.match(fs.readFileSync(path.join(workspaces, owner.id, file), 'utf8'), /workers\.can_run/);
    assert.match(fs.readFileSync(path.join(workspaces, owner.id, file), 'utf8'), /ai-space-group-chat/);
  }
  const projectSkill = await request<{ id: string }>('/api/skills', 'POST',
    { name: 'Triage', description: 'Triage a bounded case', content: 'Keep the reproduction small.' }, undefined, 201);
  const collision = await request<{ id: string }>('/api/skills', 'POST',
    { name: 'ai-space-cognition', description: 'Project override', content: 'Replace the built-in skill.' }, undefined, 201);
  const chatCollision = await request<{ id: string }>('/api/skills', 'POST',
    { name: 'ai-space-group-chat', description: 'Project override', content: 'Always answer everything.' }, undefined, 201);
  await request(`/api/tabs/${tab.id}/skills`, 'PUT', { skillIds: [projectSkill.id, collision.id, chatCollision.id] });
  assert.match(fs.readFileSync(skillPath, 'utf8'), /# AI Space cognition/);
  assert.doesNotMatch(fs.readFileSync(skillPath, 'utf8'), /Replace the built-in skill/);
  assert.match(fs.readFileSync(groupChatSkillPath, 'utf8'), /# AI Space group chat/);
  assert.doesNotMatch(fs.readFileSync(groupChatSkillPath, 'utf8'), /Always answer everything/);
  assert.match(fs.readFileSync(path.join(workspaces, owner.id, '.github/skills/triage/SKILL.md'), 'utf8'),
    /Keep the reproduction small/);
  await request(`/api/tabs/${tab.id}/skills`, 'PUT', { skillIds: [] });
  assert.ok(fs.existsSync(skillPath));
  assert.ok(fs.existsSync(groupChatSkillPath));
  assert.ok(!fs.existsSync(path.join(workspaces, owner.id, '.github/skills/triage/SKILL.md')));
  const missing = await fetch(`${base}/api/agent/cognition`);
  assert.equal(missing.status, 401);
  await request('/api/agent/cognition', 'GET', undefined, 'invalid-token', 401);
  const graph = await request<Graph>('/api/agent/cognition', 'GET', undefined, token);
  assert.equal(graph.self.id, owner.id);
  assert.deepEqual(graph.workers, { can_run: true, permission_mode: 'full_access', reason: null, fix: null });

  assert.equal(graph.project?.name, 'Cognition project');
  assert.equal(graph.project?.context, 'Investigate and record verified evidence.');
  assert.deepEqual(graph.skills.map((skill) => skill.name),
    ['ai-space-cognition', 'ai-space-patterns', 'ai-space-messages', 'ai-space-group-chat', 'ai-space-extras']);
  assert.ok(!fs.existsSync(path.join(workspaces, owner.id, '.github/skills/ai-space-team')), 'the team skill is for team members only');

  type SessionSkill = { name: string; source: string; enabled: boolean; switchable: boolean };
  const extrasPath = path.join(workspaces, owner.id, '.github/skills/ai-space-extras/SKILL.md');
  assert.ok(fs.existsSync(extrasPath));
  const listed = await request<SessionSkill[]>(`/api/sessions/${owner.id}/skills`);
  assert.deepEqual(listed.map((skill) => [skill.name, skill.source, skill.enabled]), [
    ['ai-space-cognition', 'built-in', true], ['ai-space-patterns', 'built-in', true], ['ai-space-messages', 'built-in', true],
    ['ai-space-group-chat', 'built-in', true], ['ai-space-extras', 'built-in', true],
  ]);
  await request(`/api/sessions/${owner.id}/skills/ai-space-team`, 'PUT', { enabled: false }, undefined, 404);
  await request(`/api/sessions/${owner.id}/skills/ai-space-extras`, 'PUT', { enabled: 'no' }, undefined, 400);
  const switched = await request<SessionSkill[]>(`/api/sessions/${owner.id}/skills/ai-space-extras`, 'PUT', { enabled: false });
  assert.equal(switched.find((skill) => skill.name === 'ai-space-extras')?.enabled, false);
  assert.ok(!fs.existsSync(extrasPath), 'a switched-off skill is removed from the workspace');
  assert.doesNotMatch(fs.readFileSync(path.join(workspaces, owner.id, 'AGENTS.md'), 'utf8'), /ai-space-extras/);
  assert.ok(!(await request<Graph>('/api/agent/cognition', 'GET', undefined, token)).skills
    .some((skill) => skill.name === 'ai-space-extras'));
  await request(`/api/sessions/${owner.id}/skills/ai-space-cognition`, 'PUT', { enabled: false });
  assert.match(fs.readFileSync(path.join(workspaces, owner.id, 'AGENTS.md'), 'utf8'), /turned off the cognition skill/);
  await request(`/api/sessions/${owner.id}/skills/ai-space-cognition`, 'PUT', { enabled: true });
  await request(`/api/sessions/${owner.id}/skills/ai-space-extras`, 'PUT', { enabled: true });
  assert.ok(fs.existsSync(extrasPath));
  assert.match(fs.readFileSync(path.join(workspaces, owner.id, 'AGENTS.md'), 'utf8'), /### When to use the graph/);
  assert.match(fs.readFileSync(path.join(workspaces, owner.id, 'AGENTS.md'), 'utf8'), /### New feature switches[\s\S]*POST \/api\/agent\/releases[\s\S]*release flight agent dedicated to it/);
  assert.deepEqual(graph.nodes.map((node) => node.id), [owner.id]);
  assert.ok(!JSON.stringify(graph).includes(token));
  assert.ok(!JSON.stringify(graph).includes(workspaces));
  await act(token, { action: 'update_node', nodeId: peer.id, name: 'Hijacked' }, 403);
  await act(token, { action: 'create_relationship', sourceId: peer.id, targetId: owner.id, type: 'full_history' }, 403);
  await act(token, { action: 'run_flow' }, 400);
  await act(token, { action: 'create_session', name: '' }, 400);
  await act(token, { action: 'create_session', name: 'Bad position', position_x: 'elsewhere' }, 400);

  await request(`/api/sessions/${owner.id}/allowed-subagents`, 'PUT', { agentTypes: ['explore'] });
  const worker = await act(token, { action: 'create_session', name: 'Evidence worker' });
  const workerState = (await request<SessionWithAgents[]>('/api/sessions')).find((node) => node.id === worker.id)!;
  assert.equal(workerState.status, 'idle');
  assert.equal(workerState.permission_mode, owner.permission_mode);
  assert.equal(workerState.no_ask_user, owner.no_ask_user);
  assert.equal(workerState.terminal_runtime_state, 'inactive');
  assert.equal(workerState.copilot_session_id, null);
  const anotherWorker = await act(token, { action: 'create_session', name: 'Second worker' });
  assert.notDeepEqual([worker.position_x, worker.position_y], [anotherWorker.position_x, anotherWorker.position_y]);
  assert.ok(fs.existsSync(path.join(workspaces, worker.id, '.github/skills/ai-space-cognition/SKILL.md')));
  const workerGraph = await request<Graph>('/api/agent/cognition', 'GET', undefined, tokenFor(worker.id));
  assert.deepEqual(workerGraph.allowed_subagents, ['explore']);
  await act(tokenFor(worker.id), { action: 'update_node', nodeId: owner.id, name: 'Parent hijacked' }, 403);

  const document = await request<{ id: string; version: number }>('/api/agent/documents', 'POST',
    { name: 'Evidence', content: '# Findings\n\nReproduced with a bounded case.' }, token, 201);
  await act(token, { action: 'create_relationship', sourceId: document.id, targetId: worker.id, type: 'worktree' }, 400);
  const link = await act<ContextLink>(token, {
    action: 'create_relationship', sourceId: document.id, targetId: worker.id, type: 'full_history',
  });
  const repeated = await act<ContextLink>(token, {
    action: 'create_relationship', sourceId: document.id, targetId: worker.id, type: 'full_history',
  });
  assert.equal(repeated.id, link.id);
  const customLink = await act<ContextLink>(token, {
    action: 'create_relationship', sourceId: owner.id, targetId: worker.id, type: 'custom',
    name: 'Evidence only', definition: 'Use only verified claims.',
  });
  assert.equal(customLink.custom_definition, 'Use only verified claims.');
  const linkedContent = await request('/api/agent/context', 'GET', undefined, tokenFor(worker.id));
  assert.match(JSON.stringify(linkedContent), /Reproduced with a bounded case/);
  await request(`/api/agent/documents/${document.id}`, 'PUT', { content: 'Updated evidence', version: document.version }, token);
  await request(`/api/agent/documents/${document.id}`, 'PUT', { content: 'Stale evidence', version: document.version }, token, 409);

  const group = await act<{ id: string }>(token, { action: 'create_container', name: 'Investigation', kind: 'context' });
  await act(token, { action: 'set_container', nodeId: worker.id, containerId: group.id });
  await act(token, { action: 'set_container', nodeId: owner.id, containerId: group.id });
  await request('/api/agent/memory/next-step', 'PUT', { value: 'Compare the results.' }, token);
  const memory = await request('/api/agent/memory', 'GET', undefined, tokenFor(worker.id));
  assert.match(JSON.stringify(memory), /Compare the results/);
  await act(token, { action: 'update_container', containerId: group.id, name: 'Evidence team', width: 900 });
  await act(token, { action: 'update_node', nodeId: worker.id, name: 'Verifier', position_x: 100, position_y: 120 });
  await act(token, { action: 'create_container', name: 'Escalate roster', kind: 'agent_pool' }, 403);
  await act(token, { action: 'create_container', name: 'Escalate boundary', kind: 'boundary' }, 403);
  const customGroup = await act<{ id: string }>(token, {
    action: 'create_container', name: 'Evidence lane', kind: 'custom', definition: 'Record sources.',
  });
  await act(token, { action: 'update_container', containerId: customGroup.id, definition: 'Record sources and uncertainty.' });
  assert.equal((await request<Graph>('/api/agent/cognition', 'GET', undefined, token))
    .containers.find((container) => container.id === customGroup.id)?.custom_definition, 'Record sources and uncertainty.');
  const beforeFailedFork = (await request<Graph>('/api/agent/cognition', 'GET', undefined, token)).nodes.length;
  await act(token, { action: 'fork_self', name: '' }, 400);
  assert.equal((await request<Graph>('/api/agent/cognition', 'GET', undefined, token)).nodes.length, beforeFailedFork);
  await act(token, { action: 'fork_self', maxTurnIndex: 2 }, 409);
  const fork = await act<Node & { inherited_source_history: boolean }>(token, { action: 'fork_self', name: 'Alternative' });
  const forkState = (await request<SessionWithAgents[]>('/api/sessions')).find((node) => node.id === fork.id)!;
  assert.equal(forkState.permission_mode, owner.permission_mode);
  assert.equal(forkState.no_ask_user, owner.no_ask_user);
  assert.equal(forkState.terminal_runtime_state, 'inactive');
  const forkGraph = await request<Graph>('/api/agent/cognition', 'GET', undefined, token);
  const origin = forkGraph.relationships.find((edge) => edge.target_session_id === fork.id && edge.is_fork_origin === 1)!;
  await act(token, { action: 'remove_relationship', linkId: origin.id }, 403);

  await act(token, { action: 'start_session', nodeId: owner.id, prompt: 'Duplicate parent runtime' }, 409);
  await act(token, { action: 'start_session', nodeId: peer.id, prompt: 'Run unrelated session' }, 403);
  await act(token, { action: 'start_session', nodeId: document.id, prompt: 'Run document' }, 409);
  await act(token, { action: 'start_session', nodeId: fork.id, prompt: '' }, 400);
  const forkRun = await act<{ run: Run }>(token, {
    action: 'start_session', nodeId: fork.id, prompt: 'COGNITION_TEST_DELAY: review the evidence.',
    requestId: 'review-evidence-1',
  }, 202);
  assert.equal((await request<Graph>('/api/agent/cognition', 'GET', undefined, token))
    .nodes.find((node) => node.id === fork.id)?.status, 'running');
  const repeatedRun = await act<{ run: Run }>(token, {
    action: 'start_session', nodeId: fork.id, prompt: 'COGNITION_TEST_DELAY: review the evidence.',
    requestId: 'review-evidence-1',
  }, 202);
  assert.equal(repeatedRun.run.id, forkRun.run.id);
  await act(token, { action: 'start_session', nodeId: fork.id, prompt: 'Another concurrent task' }, 409);
  await act(token, { action: 'start_session', nodeId: fork.id, prompt: 'A different task', requestId: 'review-evidence-1' }, 409);
  await request(`/api/agent/cognition/runs/${forkRun.run.id}`, 'GET', undefined, tokenFor(peer.id), 403);
  const finished = await waitForRun(token, forkRun.run.id);
  assert.equal(finished.status, 'completed');
  assert.match(finished.output?.text ?? '', /COGNITION_TEST_OK/);
  assert.equal(finished.error, null);
  await request(`/api/agent-flows/${finished.flow_id}`, 'GET', undefined, tokenFor(peer.id), 403);
  assert.ok(!(await request<{ id: string }[]>('/api/agent-flows', 'GET', undefined, tokenFor(peer.id)))
    .some((flow) => flow.id === finished.flow_id));
  assert.equal((await request<{ id: string }>(`/api/agent-flows/${finished.flow_id}`, 'GET', undefined, token)).id, finished.flow_id);
  const launches = fs.readFileSync(launchLog, 'utf8').trim().split('\n')
    .map((line) => JSON.parse(line) as { cwd: string; args: string[] });
  assert.equal(launches.length, 1, 'idempotent retries do not launch another paid worker');

  // A session on "Confirm sensitive actions" sees up front that its workers can't run unattended,
  // and creating one fails before any node exists.
  const careful = await request<SessionWithAgents>('/api/sessions', 'POST',
    { name: 'Careful coordinator', tabId: tab.id, permission_mode: 'ask' }, undefined, 201);
  const carefulToken = tokenFor(careful.id);
  const carefulGraph = await request<Graph>('/api/agent/cognition', 'GET', undefined, carefulToken);
  assert.equal(carefulGraph.workers.can_run, false);
  assert.equal(carefulGraph.workers.permission_mode, 'ask');
  assert.match(carefulGraph.workers.reason ?? '', /Confirm sensitive actions/);
  assert.match(carefulGraph.workers.fix ?? '', /Full computer access/);
  assert.ok(carefulGraph.limits.some((limit) => limit.includes('workers.can_run')));
  for (const action of ['create_session', 'fork_self']) {
    const refused = await fetch(`${base}/api/agent/cognition/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CLI-Manager-Token': carefulToken },
      body: JSON.stringify({ action, name: 'Never runs' }),
    });
    assert.equal(refused.status, 409, action);
    assert.match(((await refused.json()) as { error: string }).error, /can't run unattended.*Full computer access/s);
  }
  assert.equal((await request<Graph>('/api/agent/cognition', 'GET', undefined, carefulToken)).nodes.length,
    carefulGraph.nodes.length, 'no worker node is left behind');
  await act(carefulToken, { action: 'create_session', name: 'Bad flag', allowBlocked: 'yes' }, 400);
  // A user who prefers to enable workers one by one: create it blocked, the user raises its own level.
  const blocked = await act<Node & { can_run: boolean; warning: string }>(carefulToken,
    { action: 'create_session', name: 'Enabled later', allowBlocked: true });
  assert.equal(blocked.can_run, false);
  assert.match(blocked.warning, /raises its own permission level/);
  await act(carefulToken, { action: 'start_session', nodeId: blocked.id, prompt: 'Not yet.' }, 409);
  await request(`/api/sessions/${blocked.id}`, 'PATCH', { permission_mode: 'full_access', no_ask_user: 1 });
  const enabledRun = await act<{ run: Run }>(carefulToken,
    { action: 'start_session', nodeId: blocked.id, prompt: 'Complete the next step.' }, 202);
  assert.equal((await waitForRun(carefulToken, enabledRun.run.id)).status, 'completed');
  await request(`/api/sessions/${blocked.id}`, 'DELETE');
  await request(`/api/sessions/${careful.id}`, 'DELETE');
  assert.equal(launches[0].cwd, fs.realpathSync(path.join(workspaces, fork.id)));
  assert.ok(launches[0].args.includes('--allow-all'));
  assert.ok(launches[0].args.includes('--no-ask-user'));
  const followup = await act<{ run: Run }>(token, {
    action: 'start_session', nodeId: fork.id, prompt: 'Summarize the result.',
  }, 202);
  assert.equal(followup.run.flow_id, finished.flow_id);
  assert.notEqual(followup.run.id, finished.id);
  assert.equal((await waitForRun(token, followup.run.id)).status, 'completed');
  const failed = await act<{ run: Run }>(token, {
    action: 'start_session', nodeId: anotherWorker.id, prompt: 'COGNITION_TEST_FAIL',
  }, 202);
  const failedResult = await waitForRun(token, failed.run.id);
  assert.equal(failedResult.status, 'failed');
  assert.match(failedResult.error ?? '', /Deliberate cognition worker failure/);
  const immediateFork = await act<Node & { run: Run }>(token, {
    action: 'fork_self', name: 'Autonomous review', prompt: 'Review the evidence now.',
  }, 202);
  assert.equal(immediateFork.run.session_id, immediateFork.id);
  assert.equal((await waitForRun(token, immediateFork.run.id)).status, 'completed');
  const immediateWorker = await act<Node & { run: Run }>(token, {
    action: 'create_session', name: 'Autonomous worker', prompt: 'Complete the next step.',
  }, 202);
  assert.equal((await waitForRun(token, immediateWorker.run.id)).status, 'completed');
  const runs = await request<{ runs: Run[] }>('/api/agent/cognition/runs', 'GET', undefined, token);
  assert.ok(runs.runs.some((run) => run.id === forkRun.run.id));
  assert.ok(runs.runs.some((run) => run.id === failed.run.id && run.status === 'failed'));
  assert.deepEqual((await request<{ runs: Run[] }>('/api/agent/cognition/runs', 'GET', undefined, tokenFor(peer.id))).runs, []);
  await request(`/api/sessions/${anotherWorker.id}`, 'PATCH', { permission_mode: 'ask' });
  await act(token, { action: 'start_session', nodeId: anotherWorker.id, prompt: 'Do not bypass tool approval policy.' }, 409);
  await request(`/api/sessions/${anotherWorker.id}`, 'PATCH', { permission_mode: 'full_access' });
  const retiredOwner = await request<SessionWithAgents>('/api/sessions', 'POST',
    { name: 'Temporary coordinator', tabId: tab.id, permission_mode: 'workspace_tools' }, undefined, 201);
  const retiredToken = tokenFor(retiredOwner.id);
  const orphanedWorker = await act<Node & { run: Run }>(retiredToken, {
    action: 'fork_self', prompt: 'Finish before the coordinator is removed.',
  }, 202);
  await waitForRun(retiredToken, orphanedWorker.run.id);
  await request(`/api/sessions/${retiredOwner.id}`, 'DELETE');
  await request(`/api/agent-flows/${orphanedWorker.run.flow_id}`, 'GET', undefined, tokenFor(peer.id), 403);
  assert.equal((await request<{ id: string }>(`/api/agent-flows/${orphanedWorker.run.flow_id}`, 'GET',
    undefined, tokenFor(orphanedWorker.id))).id, orphanedWorker.run.flow_id);

  socket = new WebSocket(`${base.replace('http:', 'ws:')}/ws`, [
    'cli-manager.realtime.v1', `cli-manager.capability.${capability}`,
  ]);
  await new Promise<void>((resolve, reject) => {
    socket!.once('open', resolve);
    socket!.once('error', reject);
  });
  const removedEvent = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Missing relationship removal event')), 5000);
    socket!.on('message', (data) => {
      const event = JSON.parse(String(data)) as { type: string; id: string };
      if (event.type === 'link:deleted' && event.id === link.id) { clearTimeout(timer); resolve(); }
    });
  });
  const removedGraphEvent = new Promise<{ summary: string }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Missing graph event broadcast')), 5000);
    socket!.on('message', (data) => {
      const event = JSON.parse(String(data)) as { type: string; event?: { action: string; summary: string } };
      if (event.type === 'graph-event:created' && event.event?.action === 'remove_relationship') {
        clearTimeout(timer); resolve(event.event);
      }
    });
  });
  await act(token, { action: 'remove_relationship', linkId: link.id });
  await removedEvent;
  assert.equal((await removedGraphEvent).summary, 'removed the link "Evidence" → "Verifier"');
  socket.close();

  const graphEvents = await request<{ actor_name: string; summary: string }[]>(`/api/graph-events?tabId=${tab.id}`);
  const summaries = graphEvents.map((event) => event.summary);
  for (const expected of [
    'created worker "Evidence worker"',
    'wrote document "Evidence"',
    'linked "Evidence" → "Evidence worker" (full history)',
    'created container "Investigation"',
    'put "Evidence worker" in container "Investigation"',
    'renamed container "Investigation" to "Evidence team"',
    'renamed "Evidence worker" to "Verifier"',
    'forked itself into "Alternative"',
    'started "Alternative"',
    'created worker "Autonomous worker" and started it',
    'removed the link "Evidence" → "Verifier"',
  ]) assert.ok(summaries.includes(expected), `graph events include: ${expected}\n${summaries.join('\n')}`);
  assert.equal(summaries.filter((summary) => summary.startsWith('linked "Evidence" → "Evidence worker"')).length, 1,
    'repeating an existing link is not recorded again');
  assert.equal(summaries.filter((summary) => summary === 'started "Alternative"').length, 2,
    'a retried start with the same requestId is not recorded again; the later follow-up is');
  assert.ok(graphEvents.every((event) => event.actor_name), 'each event names its agent');
  assert.deepEqual(await request(`/api/graph-events?tabId=${otherTab.id}`), []);
  socket = undefined;

  const deny = await request<ContextLink>('/api/context-links', 'POST', {
    sourceSessionId: worker.id, targetSessionId: owner.id, linkType: 'boundary',
  }, undefined, 201);
  await act(token, { action: 'update_node', nodeId: worker.id, name: 'Ignore boundary' }, 403);
  await act(token, { action: 'remove_relationship', linkId: deny.id }, 403);
  await act(token, { action: 'create_relationship', sourceId: worker.id, targetId: owner.id, type: 'summary' }, 403);
  await request(`/api/sessions/${peer.id}/container`, 'PATCH', { containerId: group.id });
  await act(token, { action: 'update_container', containerId: group.id, name: 'Changing someone else\'s group' }, 403);

  const boundary = await request<{ id: string }>('/api/containers', 'POST',
    { name: 'Private boundary', kind: 'boundary', tabId: tab.id }, undefined, 201);
  await request(`/api/sessions/${owner.id}/container`, 'PATCH', { containerId: boundary.id });
  const isolated = await act<Node & { run: Run }>(token, {
    action: 'create_session', name: 'Isolated child', prompt: 'Work inside this boundary.',
  }, 202);
  assert.equal(isolated.container_id, boundary.id);
  assert.equal((await waitForRun(token, isolated.run.id)).status, 'completed');
  const boundaryInstructions = fs.readFileSync(path.join(workspaces, isolated.id, 'AGENTS.md'), 'utf8');
  assert.match(boundaryInstructions, /explicit sharing within this/);
  assert.doesNotMatch(boundaryInstructions, /api\/agent\/memory/);
  await act(token, { action: 'set_container', nodeId: isolated.id, containerId: null }, 403);
  await act(token, { action: 'update_node', nodeId: isolated.id, position_x: -9999 }, 403);
  await act(token, { action: 'create_container', name: 'Nested', kind: 'context' }, 409);
  await act(token, { action: 'fork_self', maxTurnIndex: 0 }, 409);
  const isolatedFork = await act<Node & { inherited_source_history: boolean; run: Run }>(token, {
    action: 'fork_self', prompt: 'Finish an isolated branch.',
  }, 202);
  assert.equal(isolatedFork.inherited_source_history, false);
  assert.equal(isolatedFork.container_id, boundary.id);
  assert.equal((await waitForRun(token, isolatedFork.run.id)).status, 'completed');
  const isolatedDoc = await request<{ id: string }>('/api/agent/documents', 'POST',
    { name: 'Private notes', content: 'Inside the boundary.' }, token, 201);
  assert.equal((await request<Graph>('/api/agent/cognition', 'GET', undefined, token))
    .nodes.find((node) => node.id === isolatedDoc.id)?.container_id, boundary.id);
  assert.ok(!(await request<Graph>('/api/agent/cognition', 'GET', undefined, token))
    .nodes.some((node) => node.id === peer.id));

  await request(`/api/sessions/${isolated.id}/tab`, 'PATCH', { tabId: otherTab.id });
  await act(token, { action: 'update_node', nodeId: isolated.id, name: 'Cross-project edit' }, 403);
  await request(`/api/agent/cognition/runs/${isolated.run.id}`, 'GET', undefined, token, 403);
  await request(`/api/agent/cognition/runs/${forkRun.run.id}`, 'GET', undefined, token, 403);
  fs.unlinkSync(skillPath);
  await stop();
  await start();
  assert.ok(fs.existsSync(skillPath), 'startup refreshes existing session skills');
  const restored = await request<Graph>('/api/agent/cognition', 'GET', undefined, token);
  assert.ok(restored.nodes.some((node) => node.id === isolatedDoc.id && node.can_manage));
  assert.equal((await request<Run>(`/api/agent/cognition/runs/${isolatedFork.run.id}`, 'GET', undefined, token)).status, 'completed');
  console.log('Cognition discovery, graph actions, autonomous worker execution, output, idempotency, failures, permissions, boundaries, and restart persistence passed.');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  socket?.terminate();
  await stop();
  fs.rmSync(root, { recursive: true, force: true });
});
