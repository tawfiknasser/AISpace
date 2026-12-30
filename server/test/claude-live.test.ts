/**
 * Live features of Claude sessions, read from Claude's own transcript: token
 * usage, activity, patrol, sub-agents, the timeline, the latest answer and change
 * notifications.
 * Every transcript here is invented.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-claude-live-'));
process.env.CLI_MANAGER_DATA_DIR = root;
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'test.db');
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(root, 'workspaces');
process.env.CLAUDE_CONFIG_DIR = path.join(root, 'claude');
process.env.COPILOT_HOME = path.join(root, 'copilot');
process.env.CLI_MANAGER_SESSION_STATE_DIR = path.join(root, 'copilot', 'session-state');

const { createSessionUsageHandler } = require('../src/nodes/sessions/session-usage') as typeof import('../src/nodes/sessions/session-usage');
const { createSessionActivityHandler, readCliActivity } = require('../src/nodes/sessions/session-activity') as typeof import('../src/nodes/sessions/session-activity');
const { patrolSession } = require('../src/agents/patrol') as typeof import('../src/agents/patrol');
const { readSubagentSummary } = require('../src/cli/subagent-summary') as typeof import('../src/cli/subagent-summary');
const { isSessionLive } = require('../src/cli/copilot-events') as typeof import('../src/cli/copilot-events');
const { createConversationTimelineHandler, readLatestConversationAnswer } = require('../src/cli/conversation-timeline') as typeof import('../src/cli/conversation-timeline');
const { watchConversationSession } = require('../src/cli/conversation-watch') as typeof import('../src/cli/conversation-watch');
const { claudeHistorySignature } = require('../src/cli/claude-history') as typeof import('../src/cli/claude-history');
const { createSession, getSession, updateSession } = require('../src/nodes/sessions/sessions');

const folder = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', '-tmp-ws');
fs.mkdirSync(folder, { recursive: true });

let made = 0;
let clock = Date.parse('2026-01-01T00:00:00.000Z');
const stamp = () => new Date(clock += 1_000).toISOString();
const write = (file: string, entries: unknown[]) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
};
function conversation() {
  const id = `22222222-2222-4333-8444-${String(made++).padStart(12, '0')}`;
  const file = path.join(folder, `${id}.jsonl`);
  const agents = path.join(folder, id, 'subagents');
  return {
    id, file,
    add: (...entries: unknown[]) => write(file, entries),
    agent: (agentId: string, meta: object, ...entries: object[]) => {
      write(path.join(agents, `agent-${agentId}.jsonl`), entries.map((entry) => ({ ...entry, isSidechain: true, agentId })));
      fs.writeFileSync(path.join(agents, `agent-${agentId}.meta.json`), JSON.stringify(meta));
    },
  };
}
const user = (content: unknown, extra = {}) => (
  { type: 'user', uuid: `user-${made++}`, isSidechain: false, timestamp: stamp(), message: { role: 'user', content }, ...extra });
const USAGE = { input_tokens: 1, cache_creation_input_tokens: 20, cache_read_input_tokens: 300, output_tokens: 4000 };
const assistant = (id: string, block: object, stop_reason = 'end_turn', message = {}) => ({
  type: 'assistant', uuid: `assistant-${made++}`, isSidechain: false, timestamp: stamp(),
  message: { id, role: 'assistant', model: 'claude-one', content: [block], stop_reason, usage: USAGE, ...message },
});
const text = (value: string) => ({ type: 'text', text: value });
const thinking = { type: 'thinking', thinking: 'PRIVATE-THOUGHT', signature: 'x' };
const call = (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input });
const result = (id: string, content: unknown, extra = {}) => ({ type: 'tool_result', tool_use_id: id, content, ...extra });
const notification = (callId: string, status: string, answer: string) => user(
  `<task-notification>\n<task-id>x</task-id>\n<tool-use-id>${callId}</tool-use-id>\n<status>${status}</status>\n<summary>Agent ${status}</summary>\n<result>${answer}</result>\n</task-notification>`);

async function get(handler: any, id = 'known') {
  let status = 200;
  let body: any;
  const res: any = { setHeader() {}, status(code: number) { status = code; return res; }, json(value: unknown) { body = value; return res; } };
  await handler({ params: { id }, query: {} }, res, () => {});
  return { status, body };
}
const session = (id: string | null) => () => ({ id: 'known', cli: 'claude' as const, copilot_session_id: id });

const tests: Array<[string, () => Promise<void>]> = [
  ['usage counts each reply once, with its sub-agents', async () => {
    const c = conversation();
    const read = async () => (await get(createSessionUsageHandler(session(c.id)))).body;
    const missing = createSessionUsageHandler(session('22222222-2222-4333-8444-999999999998'));
    assert.equal((await get(missing)).body.reason, 'Claude has not saved this conversation yet.');
    c.add(user('Go'), assistant('m1', thinking, 'tool_use'), assistant('m1', call('t1', 'Bash', {}), 'tool_use'));
    fs.appendFileSync(c.file, '{"type":"assistant","message":{"id":"m2"');
    let usage = await read();
    assert.equal(usage.calls, 1);
    assert.deepEqual(usage.tokens, { input: 1, cacheRead: 300, cacheWrite: 20, output: 4000, total: 4321 });
    assert.deepEqual([usage.premiumRequests, usage.aiCredits], [null, null]);
    fs.appendFileSync(c.file, `,"model":"claude-one","usage":${JSON.stringify(USAGE)}}}\n`);
    c.add(assistant('m3', text('API Error'), 'end_turn', { model: '<synthetic>' }));
    c.agent('a1', {}, assistant('m4', text('Found'), 'end_turn', { model: 'claude-two' }), assistant('m4', text('it')));
    usage = await read();
    assert.equal(usage.calls, 3);
    assert.deepEqual(usage.models.map((model: any) => [model.model, model.calls, model.total]), [['claude-one', 2, 8642], ['claude-two', 1, 4321]]);
    assert.equal((await read()).calls, 3, 'reading again adds nothing');
    fs.writeFileSync(c.file, `${JSON.stringify(assistant('m9', text('New')))}\n`);
    assert.equal((await read()).calls, 2, 'a replaced transcript is counted afresh');
    assert.match((await get(createSessionUsageHandler(session(null)))).body.reason, /not started Claude yet/);
  }],

  ['activity shows prompts, tools and sub-agents, without thinking or secrets', async () => {
    const c = conversation();
    c.add(
      { type: 'queue-operation', operation: 'enqueue', timestamp: stamp() },
      user('Fix the build'),
      user('<command-name>/model</command-name>'),
      assistant('m1', thinking, 'tool_use'),
      assistant('m1', text('Let me look.'), 'tool_use'),
      assistant('m1', call('t1', 'Bash', { command: 'make', description: 'Build', env: { password: 'hunter2-secret' } }), 'tool_use'),
      user([result('t1', 'Exit code 2', { is_error: true })], { toolUseResult: 'Error: Exit code 2' }),
      assistant('m2', call('t2', 'Agent', { description: 'Look around', subagent_type: 'Explore', prompt: 'x' }), 'tool_use'),
      user([result('t2', 'preamble')], { toolUseResult: { status: 'completed', agentId: 'a1', content: [text('Found it')] } }),
      assistant('m3', call('t3', 'Agent', { description: 'Slow work', run_in_background: true }), 'tool_use'),
      user([result('t3', 'launched')], { toolUseResult: { isAsync: true, agentId: 'a2' } }),
      assistant('m4', text('Waiting.')),
      notification('t3', 'failed', 'Out of time'),
      notification('t-shell', 'completed', 'A background command'),
      user([result('t4', 'x', { is_error: true }), text('[Request interrupted by user for tool use]')]),
    );
    const { body } = await get(createSessionActivityHandler(session(c.id), undefined, () => []));
    assert.equal(body.status, 'available');
    assert.deepEqual(body.events.map((event: any) => event.title), [
      'User turn received', 'Assistant response updated', 'Bash started', 'Bash failed', 'Subagent started', 'Subagent completed',
      'Subagent started', 'Assistant response updated', 'Subagent failed', 'Tool failed', 'Turn interrupted',
    ]);
    assert.ok(body.events.every((event: any) => event.source === 'claude' && event.id.startsWith('claude:')));
    const [failed, , agentDone] = body.events.slice(3);
    assert.equal(failed.execution.correlation, 'matched');
    assert.equal(failed.execution.durationMs, 1_000);
    assert.equal(failed.execution.fields.find((field: any) => field.name === 'error').value, 'Exit code 2');
    assert.match(agentDone.execution.fields.find((field: any) => field.name === 'output').value, /Found it/);
    const all = JSON.stringify(body);
    assert.ok(!all.includes('PRIVATE-THOUGHT') && !all.includes('hunter2-secret'));
    assert.equal(body.window.malformedLines, 0);
  }],

  ['activity reads only the end of a large transcript', async () => {
    const c = conversation();
    c.add(...Array.from({ length: 30 }, (_, index) => user(`${index} ${'x'.repeat(100_000)}`)));
    fs.appendFileSync(c.file, '{"type":"user"');
    const activity = await readCliActivity(c.id, 'claude');
    assert.ok(activity.window.readBytes <= activity.limits.maxReadBytes && activity.window.startByte > 0);
    assert.equal(activity.window.incompleteTail, true);
    assert.ok(activity.events.length > 5 && activity.events.length < 30);
    const missing = await readCliActivity('22222222-2222-4333-8444-999999999999', 'claude');
    assert.deepEqual([missing.status, missing.unavailableReason], ['unavailable', 'Claude has not saved this conversation yet.']);
  }],

  ['patrol sees a stuck Claude session, and one whose sub-agent is working', async () => {
    const c = conversation();
    const created = createSession({ name: 'Patrolled', cli: 'claude' });
    const now = Date.now();
    const old = new Date(now - 3 * 3_600_000);
    c.add({ ...user('Go'), timestamp: old.toISOString() },
      { ...assistant('m1', call('t1', 'Agent', {}), 'tool_use'), timestamp: old.toISOString() });
    fs.utimesSync(c.file, old, old);
    updateSession(created.id, { copilot_session_id: c.id, status: 'running' });
    const state = async () => (await patrolSession({ ...getSession(created.id), created_at: old.toISOString() }, undefined, now)).checks
      .find((check) => check.id === 'progress')?.state;
    assert.equal(await state(), 'warn');
    c.agent('a1', { toolUseId: 't1' }, user('x'));
    assert.equal(await state(), 'pass');
  }],

  ['sub-agents: running, finished, in the background, nested and interrupted', async () => {
    const c = conversation();
    const now = () => ({ timestamp: new Date().toISOString() });
    const read = () => readSubagentSummary({ cli: 'claude', copilot_session_id: c.id });
    const states = () => Object.fromEntries(read().subagents.map((agent) => [agent.toolCallId, agent.status]));
    c.add(
      user('Go'),
      assistant('m1', call('t1', 'Agent', { description: 'Look around', subagent_type: 'Explore' }), 'tool_use'),
      assistant('m1', call('t0', 'Bash', { command: 'ls' }), 'tool_use'),
      user([result('t0', 'x')]),
    );
    c.agent('a1', { toolUseId: 't1', agentType: 'Explore' }, user('Look around'),
      { ...assistant('n1', call('t2', 'Task', { description: 'Deeper' }), 'tool_use'), ...now() });
    c.agent('a2', { toolUseId: 't2', agentType: 'general-purpose' }, user('Deeper'));
    assert.deepEqual(states(), { t1: 'running', t2: 'running' });
    const [outer, inner] = read().subagents;
    assert.deepEqual([outer.name, outer.agentType, outer.mode, outer.agentId, outer.lineage!.status], ['Look around', 'Explore', 'sync', 'a1', 'root']);
    assert.deepEqual([inner.lineage!.status, inner.lineage!.parentId], ['linked', outer.id]);

    c.agent('a1', { toolUseId: 't1', agentType: 'Explore' }, user([result('t2', 'Deep enough')]));
    c.add(
      user([result('t1', 'preamble')], { toolUseResult: { status: 'completed', agentId: 'a1', content: [thinking, text('y'.repeat(400))] } }),
      { ...assistant('m2', call('t3', 'Agent', { description: 'Slow' }), 'tool_use'), ...now() },
      user([result('t3', 'launched')], { toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'a3' } }),
      assistant('m3', text('It runs.')),
    );
    assert.deepEqual(states(), { t1: 'completed', t2: 'completed', t3: 'running' });
    const summary = read();
    assert.deepEqual([summary.running, summary.completed, summary.failed], [1, 2, 0]);
    assert.equal(summary.subagents.find((agent) => agent.toolCallId === 't1')!.resultPreview, `${'y'.repeat(240)}…`);
    assert.equal(summary.subagents.find((agent) => agent.toolCallId === 't3')!.mode, 'background');
    c.add(notification('t3', 'completed', 'All done'));
    assert.equal(read().subagents.find((agent) => agent.toolCallId === 't3')!.resultPreview, 'All done');

    // Newer versions hand the report over with a tool; the call's result only says so.
    c.add(assistant('m4', call('t5', 'Agent', { description: 'Ping' }), 'tool_use'));
    c.agent('a5', { toolUseId: 't5' }, assistant('n5', call('h1', 'SubagentHandback', { message: 'PONG' }), 'tool_use'));
    c.add(user([result('t5', 'The report was delivered to you as a message.')]));
    assert.equal(read().subagents.find((agent) => agent.toolCallId === 't5')!.resultPreview, 'PONG');

    c.add(assistant('m5', call('t4', 'Agent', {}), 'tool_use'));
    assert.equal(states().t4, 'running');
    c.add(user('[Request interrupted by user for tool use]'));
    assert.equal(states().t4, 'failed');
    assert.ok(!JSON.stringify(read()).includes('PRIVATE-THOUGHT'));
  }],

  ['the timeline shows the turn Claude works on as live, then as saved', async () => {
    const c = conversation();
    const read = async () => (await get(createConversationTimelineHandler(session(c.id)))).body;
    c.add(user('First'), assistant('m1', text('One')), user('Second'), assistant('m2', thinking, 'tool_use'),
      assistant('m2', text('Let me look.'), 'tool_use'), assistant('m2', call('t1', 'Read', { file_path: 'a' }), 'tool_use'));
    const working = await read();
    assert.equal(working.linked, true);
    assert.equal(working.totalTurns, 1);
    assert.deepEqual([working.live.status, working.live.scope, working.history.status], ['available', 'selected_session', 'available']);
    assert.deepEqual(working.live.messages.map((message: any) => [message.role, message.content, message.state]),
      [['user', 'Second', 'recorded'], ['assistant', 'Let me look.', 'recorded']]);
    assert.ok(!JSON.stringify(working.blocks).includes('Second'), 'nothing is shown twice');
    c.add(user([result('t1', 'x')]), assistant('m3', text('Two')));
    const done = await read();
    assert.equal(done.totalTurns, 2);
    assert.deepEqual([done.live.status, done.live.messages], ['empty', []]);
    assert.ok(JSON.stringify(done.blocks).includes('Two'));
    assert.ok(!JSON.stringify([working, done]).includes('PRIVATE-THOUGHT'));
    fs.appendFileSync(c.file, '{"type":"user"');
    assert.equal((await read()).live.window.incompleteTail, true);

    const missing = (await get(createConversationTimelineHandler(session('22222222-2222-4333-8444-999999999995')))).body;
    assert.equal(missing.live.status, 'unavailable');
    assert.match(missing.live.reason, /Claude Code has not saved/);
    assert.ok(!JSON.stringify(missing).includes('Copilot has'));
  }],

  ['a review gets the last complete answer', async () => {
    const c = conversation();
    c.add(user('Question'), assistant('m1', text('Answer')));
    assert.deepEqual(await readLatestConversationAnswer(c.id), { content: 'Answer', question: 'Question' });
    c.add(user('More'), assistant('m2', text('Working on it.'), 'tool_use'), assistant('m2', call('t1', 'Bash', {}), 'tool_use'));
    assert.match((await readLatestConversationAnswer(c.id) as any).reason, /Wait for a complete AI answer/);
    c.add(user('[Request interrupted by user]'));
    const previous = await readLatestConversationAnswer(c.id) as any;
    assert.deepEqual([previous.content, previous.question], ['Answer', 'Question']);
    assert.match(previous.notice, /probably cancelled/);
    fs.appendFileSync(c.file, '{"type":"assis');
    assert.match((await readLatestConversationAnswer(c.id) as any).reason, /incomplete or unreadable/);
    assert.equal((await readLatestConversationAnswer(c.id, -1) as any).content, 'Answer');
  }],

  ['a selected conversation reports its writes, and its sub-agents change the signature', async () => {
    const c = conversation();
    c.add(user('Go'));
    let calls = 0;
    const watcher = watchConversationSession(c.id, () => calls++, { cli: 'claude', debounceMs: 5 });
    try {
      for (let i = 0; i < 40 && !calls; i++) {
        c.add(assistant(`m${i}`, text('More')));
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.ok(calls > 0);
    } finally {
      watcher.close();
    }
    const before = claudeHistorySignature(c.id);
    assert.equal(claudeHistorySignature(c.id), before);
    c.agent('a1', { toolUseId: 't1' }, user('Look'));
    assert.notEqual(claudeHistorySignature(c.id), before);
  }],

  ['a conversation open in a Claude process is live', async () => {
    const id = '22222222-2222-4333-8444-999999999997';
    const sessions = path.join(process.env.CLAUDE_CONFIG_DIR!, 'sessions');
    fs.mkdirSync(sessions);
    fs.writeFileSync(path.join(sessions, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: id }));
    fs.writeFileSync(path.join(sessions, '99999999.json'), JSON.stringify({ pid: 99999999, sessionId: id.replace(/7$/, '6') }));
    const beforeRestart = path.join(sessions, `${process.ppid}.json`);
    fs.writeFileSync(beforeRestart, JSON.stringify({ pid: process.ppid, sessionId: id.replace(/7$/, '5') }));
    fs.utimesSync(beforeRestart, 1, 1);
    await new Promise((resolve) => setTimeout(resolve, 1_050));
    assert.equal(isSessionLive(id), true);
    assert.equal(isSessionLive(id.replace(/7$/, '6')), false, 'its process is gone');
    assert.equal(isSessionLive(id.replace(/7$/, '5')), false, 'its process id belongs to another program since the restart');
    fs.rmSync(sessions, { recursive: true });
  }],
];

(async () => {
  for (const [name, run] of tests) { await run(); console.log(`  PASS  ${name}`); }
  console.log('claude-live tests passed');
})().catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => fs.rmSync(root, { recursive: true, force: true }));
