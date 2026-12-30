/** Which CLI a new session runs: the installed one, its creator's, or the one a machine or conversation needs. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-cli-choice-'));
const claudeHome = path.join(root, 'claude');
process.env.CLI_MANAGER_DATA_DIR = path.join(root, 'data');
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'test.db');
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(root, 'workspaces');
process.env.CLI_MANAGER_SCHEDULED_AGENTS_DIR = path.join(root, 'agents');
process.env.CLI_MANAGER_FLOW_DIR = path.join(root, 'flows');
process.env.CLAUDE_CONFIG_DIR = claudeHome;
fs.mkdirSync(process.env.CLI_MANAGER_DATA_DIR);

const { cliDefaults, isCliInstalled } = require('../src/cli/cli-defaults') as typeof import('../src/cli/cli-defaults');
const { closeDb, getDb } = require('../src/db/db') as typeof import('../src/db/db');
const { createSession, getSession } = require('../src/nodes/sessions/sessions') as typeof import('../src/nodes/sessions/sessions');
const { applyCognitionAction } = require('../src/agents/cognition') as typeof import('../src/agents/cognition');
const { spawnTeammateSession } = require('../src/teamwork/teams') as typeof import('../src/teamwork/teams');
const { createMachine } = require('../src/machines/machines') as typeof import('../src/machines/machines');
const sa = require('../src/automation/scheduled-agents') as typeof import('../src/automation/scheduled-agents');
const flows = require('../src/automation/agent-flows') as typeof import('../src/automation/agent-flows');

/** A folder with stand-ins for these CLIs, as the whole PATH. */
function pathWith(...commands: string[]): string {
  const dir = fs.mkdtempSync(path.join(root, 'bin-'));
  for (const command of commands) {
    fs.writeFileSync(path.join(dir, process.platform === 'win32' ? `${command}.cmd` : command), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  }
  return dir;
}

const realPath = process.env.PATH;
const defaultsFile = path.join(root, 'data', 'defaults.json');
const cliOf = (id: string) => getSession(id)!.cli;
const newSession = (input: Partial<Parameters<typeof createSession>[0]>) =>
  createSession({ name: 'Owner', permissionMode: 'full_access', noAskUser: true, ...input });
const create = (owner: string, input: Record<string, unknown> = {}) =>
  cliOf((applyCognitionAction(owner, { action: 'create_session', name: 'Worker', ...input }) as { result: { id: string } }).result.id);

function installedDefault() {
  process.env.PATH = pathWith('copilot', 'claude');
  assert.equal(cliDefaults().cli, 'copilot', 'Copilot stays the default when both are installed');
  process.env.PATH = pathWith('copilot');
  assert.equal(cliDefaults().cli, 'copilot');
  process.env.PATH = pathWith();
  assert.equal(cliDefaults().cli, 'copilot', 'with neither installed nothing changes');

  const onlyClaude = pathWith('claude');
  process.env.PATH = onlyClaude;
  assert.equal(cliDefaults().cli, 'claude');
  assert.equal(isCliInstalled('copilot'), false);
  fs.rmSync(onlyClaude, { recursive: true });
  assert.equal(isCliInstalled('claude'), true, 'the answer is remembered, not looked up on every call');

  if (process.platform !== 'win32') {
    const notRunnable = pathWith('claude');
    fs.writeFileSync(path.join(notRunnable, 'copilot'), 'notes', { mode: 0o644 });
    process.env.PATH = notRunnable;
    assert.equal(cliDefaults().cli, 'claude', 'a file that cannot be run is not an installed CLI');
  }

  process.env.PATH = pathWith('claude');
  fs.writeFileSync(defaultsFile, JSON.stringify({ cli: 'copilot' }));
  assert.equal(cliDefaults().cli, 'copilot', 'the user\'s own choice wins');
  fs.writeFileSync(defaultsFile, JSON.stringify({ projectDirs: [] }));
  assert.equal(cliDefaults().cli, 'claude');
  fs.rmSync(defaultsFile);
}

function workers(machineId: string) {
  process.env.PATH = pathWith('copilot', 'claude');
  const claude = newSession({ cli: 'claude' });
  const copilot = newSession({ cli: 'copilot' });
  assert.equal(create(claude.id), 'claude');
  assert.equal(create(copilot.id), 'copilot');
  assert.equal(create(claude.id, { machineId }), 'copilot', 'Claude Code cannot run on another machine');
  assert.equal(create(claude.id, { machineId: null }), 'claude');
  assert.throws(() => applyCognitionAction(claude.id, { action: 'fork_self', name: 'Fork', machineId }), /this computer/);

  // A scheduled agent's identity may be older than the default its runs use now.
  const identity = newSession({ cli: 'copilot' });
  getDb().prepare('UPDATE sessions SET scheduled_agent_id = ? WHERE id = ?').run('agent-1', identity.id);
  process.env.PATH = pathWith('claude');
  assert.equal(create(identity.id), 'claude');
}

function teammates(machineId: string) {
  process.env.PATH = pathWith('copilot', 'claude');
  const lead = newSession({ cli: 'claude', permissionMode: 'workspace_tools_network' });
  const hub = { tabId: getSession(lead.id)!.tab_id, projectDir: null, leadSessionId: lead.id, posX: 0, posY: 0 };
  assert.equal(cliOf(spawnTeammateSession(hub as Parameters<typeof spawnTeammateSession>[0], 'Helper', undefined)), 'claude');

  process.env.PATH = pathWith('claude');
  const remoteLead = newSession({ cli: 'copilot', permissionMode: 'workspace_tools_network' });
  getDb().prepare('UPDATE sessions SET machine_id = ? WHERE id = ?').run(machineId, remoteLead.id);
  const remote = spawnTeammateSession({ ...hub, leadSessionId: remoteLead.id } as Parameters<typeof spawnTeammateSession>[0], 'Remote helper', undefined);
  assert.equal(cliOf(remote), 'copilot');
  assert.equal(getSession(remote)!.machine_id, machineId);
}

async function scheduledRuns() {
  const used: unknown[] = [];
  sa.configureScheduledAgents({
    executor: async (execution) => {
      used.push(execution.cli);
      execution.onSession('11111111-2222-4333-8444-555555555555');
      return 'Done.\nNOTIFY: none';
    },
  });
  const agent = sa.createAgent(sa.validateAgentInput({
    name: 'Reminder', instructions: 'Look.', schedule: { kind: 'manual' },
    permissionMode: 'workspace_tools_network', notifyMode: 'never', channels: [],
  }));
  const run = (id: string) => getDb().prepare('SELECT * FROM scheduled_agent_runs WHERE id = ?').get(id) as { id: string; status: string; error: string | null; cli: string };
  const finished = async (id: string) => {
    for (let i = 0; i < 100 && run(id).status === 'running'; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    return run(id);
  };
  process.env.PATH = pathWith('claude');
  const first = await finished(sa.startRun(agent.id, 'manual').id);
  assert.equal(first.status, 'succeeded', first.error ?? '');
  assert.equal(first.cli, 'claude');

  // The default changed since, but the conversation is still Claude's.
  process.env.PATH = pathWith('copilot', 'claude');
  const next = await finished(sa.continueRun(first.id, 'And now?').id);
  assert.equal(next.cli, 'claude');
  assert.equal((await finished(sa.startRun(agent.id, 'manual').id)).cli, 'copilot');
  assert.deepEqual(used, ['claude', 'claude', 'copilot']);

  // A space agent is told where its identity's folder keeps the skills.
  const identity = newSession({ cli: 'claude' });
  getDb().prepare('UPDATE sessions SET scheduled_agent_id = ? WHERE id = ?').run(agent.id, identity.id);
  sa.setAgentSpace(agent.id, getSession(identity.id)!.tab_id);
  for (const [cli, folder] of [['claude', '.claude/skills'], ['copilot', '.github/skills']] as const) {
    getDb().prepare('UPDATE sessions SET cli = ? WHERE id = ?').run(cli, identity.id);
    assert.ok(sa.spacePromptForAgent(agent.id)!.includes(`the skills under ${folder} `), cli);
  }
}

/** A flow whose CLI is not installed says which one is missing. */
async function flowWithoutCli() {
  process.env.PATH = pathWith();
  for (const [cli, name] of [['claude', 'Claude'], ['copilot', 'Copilot']] as const) {
    const session = newSession({ cli });
    const flow = flows.createFlow(getSession(session.id)!.tab_id, `${name} flow`, 'Try it');
    flows.addFlowNode(flow.id, { sessionId: session.id, name: 'Only', role: 'worker', maxRetries: 0 });
    flows.startFlow(flow.id);
    const only = () => flows.getFlow(flow.id)!.current_run!.node_runs[0];
    for (let i = 0; i < 100 && !only().error; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.match(only().error ?? '', new RegExp(`^Could not start ${name}: install .* is on the PATH`));
  }
}

/** Runs from before the column get the CLI whose transcript exists. */
function olderRuns() {
  const claudeRun = '99999999-2222-4333-8444-555555555555';
  fs.mkdirSync(path.join(claudeHome, 'projects', 'work'), { recursive: true });
  fs.writeFileSync(path.join(claudeHome, 'projects', 'work', `${claudeRun}.jsonl`), '');
  const db = getDb();
  const agentId = (db.prepare('SELECT id FROM scheduled_agents').get() as { id: string }).id;
  const add = db.prepare("INSERT INTO scheduled_agent_runs (id, agent_id, trigger, status, started_at, copilot_session_id) VALUES (?, ?, 'manual', 'succeeded', '2026-01-01', ?)");
  add.run('old-claude', agentId, claudeRun);
  add.run('old-copilot', agentId, '88888888-2222-4333-8444-555555555555');
  add.run('old-none', agentId, null);
  db.exec('ALTER TABLE scheduled_agent_runs DROP COLUMN cli');
  closeDb();
  const script = "const { getDb } = require('./src/db/db'); console.log(JSON.stringify(getDb().prepare(\"SELECT id, cli FROM scheduled_agent_runs WHERE id LIKE 'old-%' ORDER BY id\").all()))";
  const output = execFileSync(process.execPath, ['--import', 'tsx', '-e', script], { cwd: path.join(__dirname, '..'), encoding: 'utf8', env: { ...process.env, PATH: realPath } });
  assert.deepEqual(JSON.parse(output.trim().split('\n').pop()!), [
    { id: 'old-claude', cli: 'claude' }, { id: 'old-copilot', cli: 'copilot' }, { id: 'old-none', cli: 'copilot' },
  ]);
}

async function main() {
  try {
    installedDefault();
    const { machine } = createMachine('Laptop');
    workers(machine.id);
    teammates(machine.id);
    await scheduledRuns();
    await flowWithoutCli();
    olderRuns();
    console.log('cli-choice: ok');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
