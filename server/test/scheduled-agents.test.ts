import './copilot-installed';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import express from 'express';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-manager-scheduled-'));
process.env.CLI_MANAGER_DB_PATH = path.join(TMP, 'test.db');
process.env.CLI_MANAGER_PLUGINS_DIR = path.join(TMP, 'plugin-clones');
process.env.CLI_MANAGER_SCHEDULED_AGENTS_DIR = path.join(TMP, 'agents');

const { closeDb, getDb } = require('../src/db/db');
const sa = require('../src/automation/scheduled-agents');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail !== undefined ? ` -> ${JSON.stringify(detail)}` : ''}`);
}
function throws(fn: () => unknown, pattern: RegExp): boolean {
  try { fn(); return false; } catch (error) { return pattern.test(error instanceof Error ? error.message : String(error)); }
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const baseInput = {
  name: 'PR reminder',
  description: 'stale PRs',
  instructions: 'Find my stale PRs.',
  schedule: { kind: 'interval', intervalMinutes: 180 },
  permissionMode: 'workspace_tools_network',
  notifyMode: 'when_needed',
  channels: ['desktop', 'teams'],
};

async function main() {
  console.log('schedule math');
  const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0);
  // 2026-11-25 is a Wednesday.
  const wed10 = at(2026, 11, 25, 10);
  check('manual has no next run', sa.computeNextRun({ kind: 'manual', intervalMinutes: null, time: null, days: [] }, wed10) === null);
  check('interval adds minutes', sa.computeNextRun({ kind: 'interval', intervalMinutes: 720, time: null, days: [] }, wed10).getTime() === at(2026, 11, 25, 22).getTime());
  const daily9 = { kind: 'daily', intervalMinutes: null, time: '09:00', days: sa.ALL_DAYS };
  check('daily after time goes to tomorrow', sa.computeNextRun(daily9, wed10).getTime() === at(2026, 11, 26, 9).getTime());
  check('daily before time stays today', sa.computeNextRun(daily9, at(2026, 11, 25, 8, 59)).getTime() === at(2026, 11, 25, 9).getTime());
  check('daily exactly at time moves on', sa.computeNextRun(daily9, at(2026, 11, 25, 9)).getTime() === at(2026, 11, 26, 9).getTime());
  const workdays = { ...daily9, days: [1, 2, 3, 4, 5] };
  check('weekdays skip the weekend', sa.computeNextRun(workdays, at(2026, 11, 27, 10)).getTime() === at(2026, 11, 30, 9).getTime());
  const weeklyMon = { kind: 'weekly', intervalMinutes: null, time: '08:30', days: [1] };
  check('weekly finds the next Monday', sa.computeNextRun(weeklyMon, wed10).getTime() === at(2026, 11, 30, 8, 30).getTime());
  check('weekly on the same weekday later today', sa.computeNextRun({ ...weeklyMon, days: [3], time: '11:00' }, wed10).getTime() === at(2026, 11, 25, 11).getTime());
  const upcoming = sa.upcomingRuns(daily9, at(2026, 11, 26, 9).toISOString(), 3);
  check('upcoming lists consecutive runs', upcoming.length === 3 && upcoming[2] === at(2026, 11, 28, 9).toISOString(), upcoming);

  console.log('report protocol');
  let parsed = sa.parseReport('All good.\n\nNOTIFY: none');
  check('NOTIFY none means quiet', parsed.notify === null && parsed.hasMarker && parsed.report === 'All good.');
  parsed = sa.parseReport('## PRs\n- one\n**NOTIFY:** 2 PRs are stale\n');
  check('NOTIFY message is extracted, bold allowed', parsed.notify === '2 PRs are stale' && parsed.report === '## PRs\n- one', parsed);
  parsed = sa.parseReport('Just a report');
  check('missing marker', parsed.notify === null && !parsed.hasMarker);
  check('when_needed stays quiet on none', sa.decideNotification('when_needed', { status: 'succeeded', parsed: sa.parseReport('ok\nNOTIFY: none'), error: null }) === null);
  check('when_needed notifies without marker', sa.decideNotification('when_needed', { status: 'succeeded', parsed: sa.parseReport('# Title line\nmore'), error: null }) === 'Title line');
  check('always notifies on none', sa.decideNotification('always', { status: 'succeeded', parsed: sa.parseReport('Report\nNOTIFY: none'), error: null }) === 'Report');
  check('never stays quiet', sa.decideNotification('never', { status: 'succeeded', parsed: sa.parseReport('x\nNOTIFY: act now'), error: null }) === null);
  check('failures always notify', /^Run failed: boom/.test(sa.decideNotification('never', { status: 'failed', parsed: null, error: 'boom' })));
  check('cancelled runs stay quiet', sa.decideNotification('always', { status: 'cancelled', parsed: null, error: 'stopped' }) === null);

  const prompt = sa.buildScheduledPrompt({
    name: 'Flight', instructions: 'Check flight 12', trigger: 'schedule', now: wed10, workFolder: '/w',
    previous: { started_at: 'yesterday', status: 'succeeded', output: 'Flight in ring 1', notify_message: null, error: null },
  });
  check('prompt has instructions, previous result and marker rules', prompt.includes('Check flight 12') && prompt.includes('Flight in ring 1') && prompt.includes('NOTIFY: none') && prompt.includes('never ask'));

  console.log('dynamic next run');
  parsed = sa.parseReport('Report body\nNEXT RUN: in 2 hours - the ring opens at noon\nNOTIFY: none');
  check('NEXT RUN line is read and removed from the report', parsed.nextRun === 'in 2 hours - the ring opens at noon' && parsed.report === 'Report body' && parsed.hasMarker, parsed);
  check('report without NEXT RUN has none', sa.parseReport('x\nNOTIFY: none').nextRun === null);
  const pick = (value: string | null) => sa.decideNextRun(value, wed10);
  const minutesFrom = (iso: string) => Math.round((new Date(iso).getTime() - wed10.getTime()) / 60000);
  let decision = pick('in 2 hours - the ring opens at noon');
  check('relative time is used with its reason', minutesFrom(decision.pick) === 120 && decision.note === 'the ring opens at noon', decision);
  check('days and minutes work', minutesFrom(pick('in 3 days').pick) === 3 * 1440 && minutesFrom(pick('45 min').pick) === 45);
  decision = pick('2026-11-26 14:30 (deploy window)');
  check('local date and time is used', new Date(decision.pick).getTime() === at(2026, 11, 26, 14, 30).getTime() && decision.note === 'deploy window', decision);
  decision = pick('in 2 minutes');
  check('too soon is moved to 15 minutes', minutesFrom(decision.pick) === 15 && /minimum/.test(decision.note), decision);
  check('too late is moved to 30 days', minutesFrom(pick('in 90 days').pick) === 30 * 1440);
  decision = pick('default - nothing changed');
  check('default keeps the schedule', decision.pick === null && /nothing changed/.test(decision.note), decision);
  check('no line keeps the schedule', pick(null).pick === null && /did not pick/.test(pick(null).note));
  check('unreadable value keeps the schedule', pick('whenever you like').pick === null && /Could not read/.test(pick('whenever you like').note));

  console.log('validation and args');
  check('rejects ask permission', throws(() => sa.validateAgentInput({ ...baseInput, permissionMode: 'ask' }), /unattended/));
  check('rejects short interval', throws(() => sa.validateAgentInput({ ...baseInput, schedule: { kind: 'interval', intervalMinutes: 5 } }), /interval/));
  check('weekly needs one day', throws(() => sa.validateAgentInput({ ...baseInput, schedule: { kind: 'weekly', time: '09:00', days: [1, 2] } }), /one day/));
  check('rejects bad time', throws(() => sa.validateAgentInput({ ...baseInput, schedule: { kind: 'daily', time: '25:00' } }), /time/));
  check('rejects missing folder', throws(() => sa.validateAgentInput({ ...baseInput, cwd: path.join(TMP, 'nope') }), /does not exist/));
  check('rejects odd model names', throws(() => sa.validateAgentInput({ ...baseInput, model: 'x; rm -rf' }), /model/));
  const valid = sa.validateAgentInput({ ...baseInput, channels: ['desktop', 'sms', 'desktop'], cwd: TMP });
  check('drops unknown channels and dedupes', JSON.stringify(valid.channels) === '["desktop"]' && valid.cwd === path.resolve(TMP));
  check('no avatar or tags by default', valid.avatar === null && valid.tags.length === 0);
  const tagged = sa.validateAgentInput({ ...baseInput, tags: ['  Release  plan ', 'PRs', 'prs', ''], avatar: 'icon:plane:sky' });
  check('tags are trimmed and de-duplicated', JSON.stringify(tagged.tags) === '["Release plan","PRs"]', tagged.tags);
  check('icon avatar is kept', tagged.avatar === 'icon:plane:sky');
  check('image avatar is kept', sa.validateAgentInput({ ...baseInput, avatar: 'data:image/png;base64,iVBORw0KGgo=' }).avatar === 'data:image/png;base64,iVBORw0KGgo=');
  check('rejects SVG avatars', throws(() => sa.validateAgentInput({ ...baseInput, avatar: 'data:image/svg+xml;base64,PHN2Zz4=' }), /PNG/));
  check('rejects script-like avatars', throws(() => sa.validateAgentInput({ ...baseInput, avatar: 'javascript:alert(1)' }), /PNG/));
  check('rejects huge avatars', throws(() => sa.validateAgentInput({ ...baseInput, avatar: 'data:image/png;base64,' + 'A'.repeat(70_000) }), /too big/));
  check('rejects too many tags', throws(() => sa.validateAgentInput({ ...baseInput, tags: Array.from({ length: 9 }, (_, i) => `t${i}`) }), /at most 8/));
  check('rejects long tags', throws(() => sa.validateAgentInput({ ...baseInput, tags: ['x'.repeat(25)] }), /24 characters/));
  check('a Claude model name never reaches Copilot', !sa.buildScheduledCopilotArgs({ permission_mode: 'workspace_tools', model: 'opus' }, 'hello', []).includes('--model'));
  const args = sa.buildScheduledCopilotArgs({ permission_mode: 'workspace_tools', model: 'gpt-5.6-sol' }, 'hello', ['/plug']);
  check('args are unattended JSON runs with plugins and model',
    args[0] === '-p' && args[1] === 'hello' && args.includes('--no-ask-user') && args.includes('--allow-all-tools') &&
    args.join(' ').includes('--output-format json') && args.join(' ').includes('--plugin-dir /plug') && args.join(' ').includes('--model gpt-5.6-sol'), args);

  console.log('output reader');
  const activity: string[] = [];
  let sessionId = '';
  const reader = sa.createAgentOutputReader((t: string) => activity.push(t), (id: string) => { sessionId = id; });
  const events = [
    { type: 'session.start', data: { sessionId: 'cop-1' } },
    { type: 'tool.execution_start', data: { toolName: 'bash', arguments: { command: 'gh pr list' } } },
    { type: 'tool.execution_start', data: { toolName: 'view', parentToolCallId: 'p' } },
    { type: 'assistant.message', data: { content: 'thinking out loud', phase: 'analysis' } },
    { type: 'assistant.message', data: { content: 'nested', parentToolCallId: 'p' } },
    { type: 'assistant.message', data: { content: 'Final\nNOTIFY: none', phase: 'final_answer' } },
    { type: 'result', exitCode: 0 },
  ].map((e) => JSON.stringify(e)).join('\n');
  reader.push(events.slice(0, 50));
  reader.push(events.slice(50));
  check('reader keeps the final top-level answer', reader.end() === 'Final\nNOTIFY: none');
  check('reader records top-level tools and session', activity.length === 1 && activity[0] === 'bash: gh pr list' && sessionId === 'cop-1', activity);
  const bad = sa.createAgentOutputReader(() => {}, () => {});
  bad.push(JSON.stringify({ type: 'assistant.message', data: { content: 'x' } }) + '\n' + JSON.stringify({ type: 'result', exitCode: 1 }) + '\n');
  check('reader fails on non-zero result', throws(() => bad.end(), /exit code 1/));
  const noisy = sa.createAgentOutputReader(() => {}, () => {});
  const shellLine = JSON.stringify({ type: 'tool.shell_output', data: { output: 'x'.repeat(64 * 1024) }, ephemeral: true }) + '\n';
  for (let i = 0; i < 100; i++) noisy.push(shellLine);
  noisy.push(JSON.stringify({ type: 'assistant.message', data: { content: 'Big tools, small report' } }) + '\n' + JSON.stringify({ type: 'result', exitCode: 0 }) + '\n');
  check('reader allows more than 4 MB of streamed shell output', noisy.end() === 'Big tools, small report');
  const runaway = sa.createAgentOutputReader(() => {}, () => {});
  check('reader rejects a single unterminated event over 4 MB', throws(() => runaway.push('x'.repeat(4 * 1024 * 1024 + 1)), /exceeded 4 MB/));

  console.log('webhook payload');
  const payload = sa.buildWebhookPayload({ agentName: 'PRs', message: '2 stale', report: '# r', status: 'succeeded', runId: 'r1', agentId: 'a' }, 'http://x/?scheduledRun=r1');
  check('payload is a Teams adaptive card with plain fields', payload.type === 'message' && payload.attachments[0].content.type === 'AdaptiveCard' && payload.message === '2 stale' && payload.link.includes('r1'));
  check('settings reject http webhooks', throws(() => sa.saveSettings({ teamsWebhookUrl: 'http://example.com/x' }), /https/));
  sa.saveSettings({ teamsWebhookUrl: 'https://prod.example.com/workflows/abc?sig=SECRET1234' });
  check('settings are masked', sa.maskUrl(sa.getSettings().teamsWebhookUrl) === 'prod.example.com/…1234');

  console.log('scheduler');
  const prompts: string[] = [];
  const desktop: string[] = [];
  const hooks: any[] = [];
  const changes: string[] = [];
  const notices: any[] = [];
  let answer = 'Two PRs are stale.\nNOTIFY: 2 PRs need reviewers';
  let fail = false;
  let release: (() => void) | null = null;
  let now = wed10;
  let lastExec: any = null;
  let busyMessage: string | null = null;
  sa.configureScheduledAgents({
    conversationBusy: () => busyMessage,
    now: () => now,
    appUrl: 'http://app',
    onChange: (id: string) => changes.push(id),
    onNotification: (n: any) => notices.push(n),
    desktop: async (title: string, body: string) => { desktop.push(`${title}|${body}`); },
    webhook: async (url: string, body: any) => { hooks.push({ url, body }); },
    executor: async (exec: any) => {
      prompts.push(exec.args[1]);
      lastExec = exec;
      check('executor runs in the agent work folder', fs.existsSync(exec.cwd));
      exec.onSession('cop-9');
      exec.onActivity('bash: gh search prs');
      if (release === null && answer === 'WAIT') {
        await new Promise<void>((resolve, reject) => {
          release = resolve;
          exec.signal.addEventListener('abort', () => reject(new Error('Run stopped.')));
        });
      }
      if (fail) throw new Error('copilot crashed');
      return answer;
    },
  });
  const agent = sa.createAgent(sa.validateAgentInput(baseInput), now);
  check('new interval agent is scheduled', agent.next_run_at === new Date(now.getTime() + 180 * 60000).toISOString());
  check('nothing is due yet', sa.tickScheduler().length === 0);
  now = new Date(now.getTime() + 181 * 60000);
  const started = sa.tickScheduler();
  check('due agent starts', started.length === 1);
  check('second tick does not double-run', sa.tickScheduler().length === 0);
  await sa.waitForScheduledRuns();
  let run = getDb().prepare('SELECT * FROM scheduled_agent_runs WHERE id = ?').get(started[0]);
  check('run succeeded with report and notification', run.status === 'succeeded' && run.output === 'Two PRs are stale.' && run.notify === 1 && run.notify_message === '2 PRs need reviewers', run);
  check('run stores session and activity', run.copilot_session_id === 'cop-9' && JSON.parse(run.activity)[0] === 'bash: gh search prs');
  check('desktop and Teams were delivered', desktop.length === 1 && hooks.length === 1 && hooks[0].url.includes('SECRET1234') && JSON.parse(run.delivery).teams === 'sent', run.delivery);
  check('notification was broadcast', notices.length === 1 && notices[0].agentName === 'PR reminder');
  const after = sa.getAgentRow(agent.id);
  check('next run moved forward from now', after.next_run_at === new Date(now.getTime() + 180 * 60000).toISOString());

  answer = 'Nothing new.\nNOTIFY: none';
  const manual = sa.startRun(agent.id, 'manual');
  check('manual run is recorded as manual', manual.trigger === 'manual' && manual.status === 'running');
  check('cannot start twice', throws(() => sa.startRun(agent.id, 'manual'), /already running/));
  await sa.waitForScheduledRuns();
  check('previous report is given to the next run', prompts[1].includes('Two PRs are stale.'));
  run = getDb().prepare('SELECT * FROM scheduled_agent_runs WHERE id = ?').get(manual.id);
  check('quiet run does not notify', run.notify === 0 && desktop.length === 1 && hooks.length === 1);

  fail = true;
  const failing = sa.startRun(agent.id, 'manual');
  await sa.waitForScheduledRuns();
  run = getDb().prepare('SELECT * FROM scheduled_agent_runs WHERE id = ?').get(failing.id);
  check('failure is stored and notified locally only', run.status === 'failed' && run.error === 'copilot crashed' && run.notify === 1 && desktop.length === 2 && hooks.length === 1 && JSON.parse(run.delivery).teams.startsWith('skipped'), run);
  fail = false;

  answer = 'WAIT';
  const stopping = sa.startRun(agent.id, 'manual');
  await sleep(10);
  check('stop works on a running agent', sa.stopAgentRun(agent.id) === true);
  await sa.waitForScheduledRuns();
  run = getDb().prepare('SELECT * FROM scheduled_agent_runs WHERE id = ?').get(stopping.id);
  check('stopped run is cancelled without notification', run.status === 'cancelled' && run.notify === 0, run);
  answer = 'ok\nNOTIFY: none';

  const paused = sa.setAgentEnabled(agent.id, false, now);
  check('pausing clears the next run', paused.enabled === 0 && paused.next_run_at === null);
  check('resuming schedules again', sa.setAgentEnabled(agent.id, true, now).next_run_at !== null);
  const daily = sa.updateAgent(agent.id, sa.validateAgentInput({ ...baseInput, schedule: { kind: 'daily', time: '09:00', days: [1, 2, 3, 4, 5] } }), now);
  check('changing the schedule recomputes next run', new Date(daily.next_run_at).getHours() === 9);

  // AI Space was off for 3 days: the missed schedule runs once on the next tick, then continues from now.
  const offline = sa.createAgent(sa.validateAgentInput({ ...baseInput, name: 'Offline catch-up' }), now);
  now = new Date(now.getTime() + 3 * 24 * 60 * 60000);
  const caughtUp = sa.tickScheduler();
  const offlineRuns = () => getDb().prepare('SELECT COUNT(*) AS c FROM scheduled_agent_runs WHERE agent_id = ?').get(offline.id).c;
  check('missed schedule runs once after being offline', caughtUp.length >= 1 && offlineRuns() === 1, caughtUp);
  check('missed slots are not replayed', sa.tickScheduler().length === 0 && offlineRuns() === 1);
  check('next run after catch-up is counted from now', sa.getAgentRow(offline.id).next_run_at === new Date(now.getTime() + 180 * 60000).toISOString());
  await sa.waitForScheduledRuns();
  getDb().prepare('DELETE FROM scheduled_agents WHERE id = ?').run(offline.id);

  // Setup failure before Copilot starts (folder path is a file) must not leave the agent stuck as running.
  const blocker = path.join(os.tmpdir(), `sched-blocker-${process.pid}`);
  fs.mkdirSync(blocker, { recursive: true });
  const broken = sa.createAgent(sa.validateAgentInput({ ...baseInput, name: 'Broken folder', cwd: blocker, schedule: { kind: 'manual' } }), now);
  fs.rmSync(blocker, { recursive: true, force: true });
  fs.writeFileSync(blocker, 'x');
  const brokenRun = sa.startRun(broken.id, 'manual');
  await sa.waitForScheduledRuns();
  run = getDb().prepare('SELECT * FROM scheduled_agent_runs WHERE id = ?').get(brokenRun.id);
  check('setup failure is recorded as failed', run.status === 'failed' && /EEXIST|ENOTDIR/.test(run.error), run);
  check('setup failure does not leave the agent running', !sa.isAgentRunning(broken.id));
  check('agent can run again after a setup failure', !throws(() => sa.startRun(broken.id, 'manual'), /already running/));
  await sa.waitForScheduledRuns();
  getDb().prepare('DELETE FROM scheduled_agents WHERE id = ?').run(broken.id);
  fs.rmSync(blocker, { force: true });

  getDb().prepare("INSERT INTO scheduled_agent_runs (id, agent_id, trigger, status, started_at) VALUES ('ghost', ?, 'manual', 'running', 'x')").run(agent.id);
  check('recovery fails runs orphaned by a restart', sa.recoverScheduledRuns() === 1 && getDb().prepare("SELECT status FROM scheduled_agent_runs WHERE id = 'ghost'").get().status === 'failed');

  console.log('follow-up runs');
  const CONVO = '0f7c2b8e-1d2a-4c3b-9e8f-112233445566';
  const followFolder = fs.mkdtempSync(path.join(TMP, 'follow-'));
  const insertRun = (id: string, status: string, convo: string | null) => getDb().prepare(
    "INSERT INTO scheduled_agent_runs (id, agent_id, trigger, status, started_at, finished_at, cwd, copilot_session_id, output) VALUES (?, ?, 'manual', ?, ?, ?, ?, ?, 'Old report')",
  ).run(id, agent.id, status, new Date(now.getTime() - 3_600_000).toISOString(), now.toISOString(), followFolder, convo);
  insertRun('done-run', 'succeeded', CONVO);
  insertRun('no-convo', 'failed', null);
  insertRun('busy-run', 'running', CONVO.replace('0f7c', 'aaaa'));
  const continueError = (runId: string, request: unknown) => {
    try { sa.continueRun(runId, request); return null; } catch (error: any) { return { status: error.status, message: error.message }; }
  };
  check('continue needs a request', continueError('done-run', '   ')?.status === 400);
  check('continue rejects very long requests', continueError('done-run', 'x'.repeat(16_001))?.status === 400);
  check('continue of an unknown run is 404', continueError('nope', 'go on')?.status === 404);
  check('continue needs a Copilot conversation', continueError('no-convo', 'go on')?.status === 409);
  check('continue waits for a running run', continueError('busy-run', 'go on')?.status === 409);
  busyMessage = 'open in a session';
  const busy = continueError('done-run', 'go on');
  check('continue refuses while a session uses the conversation', busy?.status === 409 && busy.message === 'open in a session', busy);
  busyMessage = null;
  getDb().prepare("DELETE FROM scheduled_agent_runs WHERE id = 'busy-run'").run();

  answer = 'WAIT';
  release = null;
  now = new Date(now.getTime() + 60_000);
  const follow = sa.continueRun('done-run', '  Now also check the release notes.  ');
  await sleep(10);
  check('follow-up keeps the conversation and links its parent', follow.copilot_session_id === CONVO && follow.parent_run_id === 'done-run' && follow.prompt === 'Now also check the release notes.', follow);
  check('follow-up resumes the same Copilot conversation', lastExec.args.includes(`--session-id=${CONVO}`), lastExec.args);
  check('follow-up runs in the original folder', lastExec.cwd === followFolder);
  check('follow-up prompt carries the request and the NOTIFY rule', /release notes/.test(lastExec.args[1]) && lastExec.args[1].includes('NOTIFY: none') && !lastExec.args[1].includes('Old report'));
  check('conversation shows as running', sa.isConversationRunning(CONVO));
  check('a second follow-up waits for the agent', continueError('done-run', 'more')?.status === 409);
  answer = 'Notes checked.\nNOTIFY: none';
  (release as unknown as () => void)();
  await sa.waitForScheduledRuns();
  run = getDb().prepare('SELECT * FROM scheduled_agent_runs WHERE id = ?').get(follow.id);
  check('follow-up finishes with its own report', run.status === 'succeeded' && run.output === 'Notes checked.' && run.copilot_session_id === CONVO, run);
  check('conversation is free again', !sa.isConversationRunning(CONVO));
  const found = sa.getRunWithAgent(follow.id);
  check('run can be looked up with its agent', found?.agent.id === agent.id && found.run.id === follow.id);
  answer = 'ok\nNOTIFY: none';
  now = new Date(now.getTime() + 60_000);
  getDb().prepare("DELETE FROM scheduled_agent_runs WHERE id = 'ghost'").run();
  sa.startRun(agent.id, 'manual');
  await sa.waitForScheduledRuns();
  check('the next regular run compares with its last own report, not the follow-up',
    lastExec.args[1].includes('## Your previous run') && !lastExec.args[1].includes('Notes checked.'), lastExec.args[1]);

  console.log('dynamic schedule runs');
  const dyn = sa.createAgent(sa.validateAgentInput({ ...baseInput, name: 'Dynamic', dynamicSchedule: true }), now);
  check('dynamic option is stored', dyn.dynamic_schedule === 1);
  now = new Date(dyn.next_run_at);
  answer = 'Ring 2 opens soon.\nNEXT RUN: in 30 minutes - ring 2 opens at 15:00\nNOTIFY: none';
  const dynStarted = sa.tickScheduler().filter((id: string) => getDb().prepare('SELECT agent_id FROM scheduled_agent_runs WHERE id = ?').get(id).agent_id === dyn.id);
  check('dynamic agent starts on its schedule', dynStarted.length === 1);
  await sa.waitForScheduledRuns();
  check('prompt asks for a NEXT RUN line with the default schedule', lastExec.args[1].includes('NEXT RUN: <when>') && lastExec.args[1].includes('every 3 hour(s)'), lastExec.args[1].slice(-900));
  run = getDb().prepare('SELECT * FROM scheduled_agent_runs WHERE id = ?').get(dynStarted[0]);
  const thirty = new Date(now.getTime() + 30 * 60000).toISOString();
  check('agent pick becomes the next run', sa.getAgentRow(dyn.id).next_run_at === thirty && run.next_run_pick === thirty && run.next_run_note === 'ring 2 opens at 15:00', run);
  check('report hides the NEXT RUN line', run.output === 'Ring 2 opens soon.');

  answer = 'Nothing new.\nNOTIFY: none';
  const plain = sa.startRun(dyn.id, 'manual');
  await sa.waitForScheduledRuns();
  run = getDb().prepare('SELECT * FROM scheduled_agent_runs WHERE id = ?').get(plain.id);
  check('no NEXT RUN keeps the planned time', sa.getAgentRow(dyn.id).next_run_at === thirty && run.next_run_pick === null && /did not pick/.test(run.next_run_note), run);

  answer = 'WAIT';
  release = null;
  const raced = sa.startRun(dyn.id, 'manual');
  await sleep(10);
  sa.setAgentEnabled(dyn.id, false, now);
  answer = 'x\nNEXT RUN: in 5 hours\nNOTIFY: none';
  (release as unknown as () => void)();
  await sa.waitForScheduledRuns();
  run = getDb().prepare('SELECT * FROM scheduled_agent_runs WHERE id = ?').get(raced.id);
  check('pausing during a run wins over the pick', sa.getAgentRow(dyn.id).next_run_at === null && run.next_run_pick === null, run);

  answer = 'x\nNEXT RUN: in 5 hours\nNOTIFY: none';
  const off = sa.createAgent(sa.validateAgentInput({ ...baseInput, name: 'Fixed' }), now);
  const offPlanned = off.next_run_at;
  const offRun = sa.startRun(off.id, 'manual');
  await sa.waitForScheduledRuns();
  check('agents without the option ignore NEXT RUN', sa.getAgentRow(off.id).next_run_at === offPlanned && !lastExec.args[1].includes('NEXT RUN: <when>')
    && getDb().prepare('SELECT next_run_note FROM scheduled_agent_runs WHERE id = ?').get(offRun.id).next_run_note === null);
  const kept = sa.updateAgent(dyn.id, sa.validateAgentInput({ ...baseInput, name: 'Dynamic 2' }), now);
  check('update without the field keeps the option', kept.dynamic_schedule === 1);
  getDb().prepare('DELETE FROM scheduled_agents WHERE id IN (?, ?)').run(dyn.id, off.id);
  answer = 'ok\nNOTIFY: none';

  console.log('http api');
  const app = express();
  app.use(express.json());
  app.use('/api/scheduled-agents', sa.scheduledAgentsRouter());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as any).port;
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/scheduled-agents${url}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  let res = await call('POST', '/', { ...baseInput, name: '', schedule: { kind: 'manual' } });
  check('API validates input', res.status === 400 && /Name/.test(res.body.error));
  res = await call('POST', '/', { ...baseInput, name: 'Flight', schedule: { kind: 'manual' } });
  check('API creates a manual agent', res.status === 201 && res.body.nextRunAt === null && res.body.upcoming.length === 0);
  const flightId = res.body.id;
  res = await call('PUT', `/${flightId}`, { ...baseInput, name: 'Flight', schedule: { kind: 'manual' }, tags: ['Release', 'Flights'], avatar: 'icon:plane:sky' });
  check('API saves tags and avatar', res.status === 200 && JSON.stringify(res.body.tags) === '["Release","Flights"]' && res.body.avatar === 'icon:plane:sky', res.body);
  res = await call('PUT', `/${flightId}`, { ...baseInput, name: 'Flight', schedule: { kind: 'manual' }, tags: 'nope' });
  check('API rejects bad tags', res.status === 400 && /list/.test(res.body.error));
  res = await call('GET', '/');
  check('API lists agents, unread and masked settings', res.body.agents.length === 2 && res.body.unread === 2 && res.body.settings.teamsWebhook === 'prod.example.com/…1234' && !JSON.stringify(res.body).includes('SECRET'), res.body.unread);
  answer = 'WAIT';
  release = null;
  res = await call('POST', `/${flightId}/run`);
  check('API starts a manual run', res.status === 202);
  res = await call('POST', `/${flightId}/run`);
  check('API refuses a second run', res.status === 409);
  await sleep(10);
  answer = 'ok\nNOTIFY: none';
  (release as unknown as () => void)();
  await sa.waitForScheduledRuns();
  res = await call('GET', `/${agent.id}`);
  check('API returns history and 5 upcoming runs', res.body.runs.length >= 4 && res.body.upcoming.length === 5);
  res = await call('GET', '/inbox');
  check('inbox shows notified runs only', res.body.items.length === 2 && res.body.items.every((item: any) => item.notify));
  check('inbox items carry the agent avatar field', res.body.items.every((item: any) => 'agentAvatar' in item));
  res = await call('GET', `/runs/${res.body.items[0].id}`);
  check('run detail has output, activity and delivery', 'output' in res.body && Array.isArray(res.body.activity) && typeof res.body.delivery === 'object');
  check('run detail names the CLI its conversation belongs to', ['copilot', 'claude'].includes(res.body.cli), res.body.cli);
  res = await call('POST', '/runs/done-run/continue', { prompt: '' });
  check('API continue validates the request', res.status === 400);
  res = await call('POST', '/runs/done-run/continue', { prompt: 'And summarize it in one line.' });
  check('API continue starts a follow-up run', res.status === 202 && res.body.followUp === 'And summarize it in one line.' && res.body.parentRunId === 'done-run', res.body);
  await sa.waitForScheduledRuns();
  res = await call('GET', `/runs/${follow.id}`);
  check('API run detail shows the request and parent', res.body.followUp === 'Now also check the release notes.' && res.body.parentRunId === 'done-run', res.body);
  res = await call('POST', '/inbox/read', { all: true });
  check('mark all read', res.body.unread === 0);
  res = await call('PUT', '/settings', { teamsWebhookUrl: '' });
  check('clearing a webhook', res.body.teamsWebhook === null);
  res = await call('POST', '/settings/test', { channel: 'teams' });
  check('test of an unconfigured webhook fails clearly', res.status === 502 && /not configured/.test(res.body.error));
  console.log('space agents');
  const db = getDb();
  db.prepare("INSERT INTO tabs (id, name) VALUES ('tab-a', 'Alpha'), ('tab-b', 'Beta')").run();
  db.prepare("INSERT INTO sessions (id, name, tab_id) VALUES ('s-1', 'Postgres helper', 'tab-a')").run();
  res = await call('PUT', `/${flightId}/space`, { tabId: 'nope' });
  check('unknown space is refused', res.status === 404 && /space/.test(res.body.error), res.body);
  res = await call('PUT', `/${flightId}/position`, { posX: 10, posY: 20 });
  check('a general agent has no map spot', res.status === 409, res.body);
  res = await call('PUT', `/${flightId}/space`, { tabId: 'tab-a', posX: 100.4, posY: 200 });
  check('agent joins a space at a spot', res.status === 200 && res.body.tabId === 'tab-a' && res.body.tabName === 'Alpha'
    && res.body.position?.x === 100 && res.body.position?.y === 200, res.body);
  res = await call('PUT', `/${flightId}/position`, { posX: 300, posY: 40 });
  check('agent card moves', res.status === 200 && res.body.position?.x === 300 && res.body.position?.y === 40, res.body);
  res = await call('PUT', `/${flightId}`, { ...baseInput, name: 'Flight', schedule: { kind: 'manual' } });
  check('saving without tabId keeps the space and spot', res.body.tabId === 'tab-a' && res.body.position?.x === 300, res.body);
  const spacePrompt = sa.spacePromptForAgent(flightId);
  check('runs are told their space and its sessions', /## Your space/.test(spacePrompt) && spacePrompt.includes('"Alpha"') && spacePrompt.includes('"Postgres helper"'), spacePrompt);
  res = await call('PUT', `/${flightId}`, { ...baseInput, name: 'Flight', schedule: { kind: 'manual' }, tabId: 'tab-b' });
  check('editor can move it to another space; the old spot is dropped', res.body.tabId === 'tab-b' && res.body.position === null, res.body);
  res = await call('PUT', `/${flightId}/space`, { tabId: null });
  check('agent becomes general again', res.status === 200 && res.body.tabId === null && res.body.position === null && sa.spacePromptForAgent(flightId) === null, res.body);
  await call('PUT', `/${flightId}/space`, { tabId: 'tab-a', posX: 1, posY: 2 });
  db.prepare("DELETE FROM sessions WHERE id = 's-1'").run();
  db.prepare("DELETE FROM tabs WHERE id = 'tab-a'").run();
  res = await call('GET', `/${flightId}`);
  check('deleting the space makes its agents general', res.body.tabId === null && res.body.position === null, res.body);

  res = await call('DELETE', `/${agent.id}`);
  check('delete removes the agent and its runs', res.status === 204 &&
    getDb().prepare('SELECT COUNT(*) AS c FROM scheduled_agent_runs WHERE agent_id = ?').get(agent.id).c === 0);
  server.close();

  closeDb();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${total - failed}/${total} passed`);
  if (failed) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
