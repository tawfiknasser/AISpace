import './copilot-installed';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import express from 'express';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-manager-releases-'));
process.env.CLI_MANAGER_DB_PATH = path.join(TMP, 'test.db');
process.env.CLI_MANAGER_PLUGINS_DIR = path.join(TMP, 'plugin-clones');
process.env.CLI_MANAGER_SCHEDULED_AGENTS_DIR = path.join(TMP, 'agents');

const { closeDb, getDb } = require('../src/db/db');
const sa = require('../src/automation/scheduled-agents');
const rel = require('../src/automation/releases');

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

const statusBlock = (value: unknown) => ['```release-status', JSON.stringify(value), '```'].join('\n');

async function main() {
  console.log('status block and validation');
  const report = `## Flight\nBeta is on.\n\n${statusBlock({ health: 'at_risk' })}\n\n${statusBlock({ health: 'on_track', currentRing: 'Beta' })}\n`;
  const extracted = rel.extractReleaseStatus(report);
  check('last status block wins and every block is removed', JSON.parse(extracted.raw).health === 'on_track'
    && !extracted.report.includes('release-status') && extracted.report === '## Flight\nBeta is on.', extracted);
  check('report without a block is unchanged', rel.extractReleaseStatus('plain report').raw === null);
  check('day dates stay days', rel.normalizeDate('2026-12-07') === '2026-12-07');
  check('times become ISO', rel.normalizeDate('2026-12-07T11:00:00-08:00') === '2026-12-07T19:00:00.000Z');
  check('impossible day is rejected', throws(() => rel.normalizeDate('2026-02-30'), /real date/));
  check('ring state words are understood', rel.parseRingState('Enabled') === 'on' && rel.parseRingState('in progress') === 'rolling' && rel.parseRingState('nope') === null);
  const lenient = rel.validateStatus({ health: 'act now', nextDate: 'soon', rings: { C1: 'planned', Beta: { state: 'weird' } } }, true);
  check('lenient status keeps good fields and lists bad ones', lenient.patch.health === 'action_needed' && lenient.patch.nextDate === undefined
    && lenient.patch.rings.C1.state === 'planned' && lenient.warnings.length === 2, lenient);
  check('strict status rejects a bad date', throws(() => rel.validateStatus({ nextDate: 'soon' }), /valid date/));
  const merged = rel.mergeRings(rel.validateRings(rel.RING_PRESETS.find((p: any) => p.id === 'canary').rings), { C1: { state: 'planned', date: '2026-12-07' }, 'Air-gapped': { state: 'off' } });
  check('ring aliases match (C1 is Canary 1) and new rings are added', merged.find((r: any) => r.name === 'Canary 1').state === 'planned'
    && merged.length === 6 && merged[5].name === 'Air-gapped', merged);
  check('duplicate ring names are rejected', throws(() => rel.validateRings(['Canary 1', 'C1']), /twice/));

  console.log('releases API with agents');
  const prompts: string[] = [];
  let nextAnswer = '';
  sa.configureScheduledAgents({
    executor: async (exec: any) => {
      prompts.push(exec.args[exec.args.indexOf('-p') + 1]);
      if (nextAnswer === 'FAIL') throw new Error('MCP login expired');
      return nextAnswer;
    },
    desktop: async () => {},
    webhook: async () => {},
    promptExtra: rel.releasePromptForAgent,
    onRunFinished: rel.applyReleaseRun,
  });

  const app = express();
  app.use(express.json());
  app.use('/api/releases', rel.releasesRouter({ deleteAgent: sa.deleteAgent }));
  app.use('/api/agent/releases', rel.agentReleasesRouter((req: any, res: any) => {
    if (req.get('x-session') !== 'ok') { res.status(401).json({ error: 'no' }); return null; }
    return { id: 'session-1', name: 'Planner', kind: 'session' };
  }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api/releases`;
  const call = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };

  nextAnswer = [
    'Beta has been healthy for 3 days.',
    statusBlock({
      health: 'action_needed', currentRing: 'Beta', nextRing: 'Canary 1', nextDate: '2026-12-07T19:00:00Z',
      nextAction: 'Turn the flag on for Canary 1.', summary: 'Beta on, C1 next.',
      rings: { Dev: 'on', Beta: { state: 'on', date: '2026-11-30' }, C1: { state: 'planned', date: '2026-12-07' } },
    }),
    'NOTIFY: Turn on Canary 1 today',
  ].join('\n');
  let res = await call('POST', base, {
    name: 'newCheckoutFlow',
    flightUrl: 'https://dev.azure.com/contoso/Web/_workitems/edit/2373045',
    trackerUrl: 'https://github.com/contoso/web/issues/2421608',
    rings: rel.RING_PRESETS.find((p: any) => p.id === 'canary').rings,
    agent: { mode: 'new', schedule: { kind: 'interval', intervalMinutes: 720 } },
  });
  check('create with a new agent', res.status === 201 && res.body.agent?.name === 'FS release: newCheckoutFlow', res.body);
  const release = res.body;
  const agentRow = sa.getAgentRow(release.agent.id);
  check('new agent is tagged Release and checks every 12 hours', JSON.parse(agentRow.tags)[0] === 'Release' && agentRow.interval_minutes === 720);
  await sa.waitForScheduledRuns();
  check('first check runs right away', prompts.length === 1);
  check('prompt has the release section and links', prompts[0].includes('## Release status table') && prompts[0].includes('2421608')
    && prompts[0].includes('```release-status') && prompts[0].indexOf('## Release status table') < prompts[0].indexOf('## How to finish'));
  check('new agent instructions and prompt are tool-neutral', !/azure-devops|Flight:/.test(agentRow.instructions + prompts[0])
    && agentRow.instructions.includes('Feature flag link: https://dev.azure.com/') && prompts[0].includes('Tracking issue: https://'));
  res = await call('GET', base);
  check('list has generic default rings and the presets', res.body.defaultRings.join() === 'Dev,Staging,1%,10%,50%,100%'
    && res.body.ringPresets.map((p: any) => p.id).join() === 'percent,environments,canary');
  let row = res.body.releases[0];
  check('row is updated from the status block', row.health === 'action_needed' && row.currentRing === 'Beta' && row.nextRing === 'Canary 1'
    && row.nextDate === '2026-12-07T19:00:00.000Z' && row.updatedBy === 'agent' && row.lastCheckedAt && !row.checkProblem, row);
  check('ring states are merged', row.rings.find((r: any) => r.name === 'Canary 1').state === 'planned'
    && row.rings.find((r: any) => r.name === 'Beta').date === '2026-11-30' && row.rings.find((r: any) => r.name === 'Production').state === 'off');
  const run = getDb().prepare('SELECT * FROM scheduled_agent_runs WHERE id = ?').get(row.lastRunId);
  check('stored report has no status block but keeps the notification', !run.output.includes('release-status')
    && run.output.startsWith('Beta has been healthy') && run.notify_message === 'Turn on Canary 1 today', run);

  nextAnswer = 'I could not reach ADO.\nNOTIFY: none';
  res = await call('POST', `${base}/${release.id}/check`);
  check('check now starts the agent', res.status === 202 && res.body.runId);
  await sa.waitForScheduledRuns();
  row = (await call('GET', base)).body.releases[0];
  check('a report without a block keeps the status and says why', row.health === 'action_needed' && /without a status block/.test(row.checkProblem));
  check('next run prompt shows the current table values', prompts[1].includes('current ring: Beta') && prompts[1].includes('Canary 1: planned (2026-12-07)'));

  nextAnswer = `Partly done.\n${statusBlock({ health: 'on_track', nextDate: 'next week' })}\nNOTIFY: none`;
  await call('POST', `${base}/${release.id}/check`);
  await sa.waitForScheduledRuns();
  row = (await call('GET', base)).body.releases[0];
  check('bad fields are skipped, good ones applied', row.health === 'on_track' && row.nextDate === '2026-12-07T19:00:00.000Z' && /nextDate/.test(row.checkProblem), row);

  nextAnswer = 'FAIL';
  await call('POST', `${base}/${release.id}/check`);
  await sa.waitForScheduledRuns();
  row = (await call('GET', base)).body.releases[0];
  check('a failed run is shown on the row', /last check failed: MCP login expired/.test(row.checkProblem) && row.health === 'on_track');

  console.log('editing, linking and deleting');
  res = await call('POST', base, { name: 'NEWCHECKOUTFLOW' });
  check('duplicate names are rejected', res.status === 409);
  res = await call('POST', base, { name: 'darkModeToggle', rings: ['Dev', 'Alpha', 'Beta', 'Production'], agent: { mode: 'existing', agentId: release.agent.id } });
  check('an agent can follow only one release', res.status === 409 && /already follows/.test(res.body.error));
  res = await call('POST', base, { name: 'darkModeToggle', rings: ['Dev', 'Alpha', 'Beta', 'Production'], flightUrl: 'javascript:alert(1)' });
  check('links must be http(s)', res.status === 400);
  res = await call('POST', base, { name: 'darkModeToggle', rings: ['Dev', 'Alpha', 'Beta', 'Production'] });
  check('create without an agent', res.status === 201 && res.body.agent === null && res.body.rings.length === 4 && res.body.health === 'unknown');
  const second = res.body;
  res = await call('POST', `${base}/${second.id}/check`);
  check('check needs an agent', res.status === 409);
  res = await call('PATCH', `${base}/${second.id}`, { health: 'blocked', nextAction: 'Wait for PR 1182344', nextDate: '2026-12-10' });
  check('manual status edit', res.status === 200 && res.body.health === 'blocked' && res.body.nextDate === '2026-12-10' && res.body.updatedBy === 'user');
  res = await call('PATCH', `${base}/${second.id}`, { nextDate: 'tomorrow' });
  check('manual edit rejects a bad date', res.status === 400);
  const other = sa.createAgent(sa.validateAgentInput({ name: 'Old flight agent', instructions: 'x', schedule: { kind: 'manual' } }));
  res = await call('PATCH', `${base}/${second.id}`, { agent: { mode: 'existing', agentId: other.id } });
  check('link an existing agent', res.status === 200 && res.body.agent.id === other.id);
  check('linked agent gets the release section', rel.releasePromptForAgent(other.id).includes('darkModeToggle'));
  await call('PATCH', `${base}/${second.id}`, { notes: 'Owner is Dana. Wait 3 days in each ring.' });
  check('the agent sees the user notes', rel.releasePromptForAgent(other.id).includes('Owner is Dana. Wait 3 days in each ring.'));
  res = await call('GET', base);
  check('list puts releases that need attention first', res.body.releases[0].id === second.id && res.body.releases[0].health === 'blocked');

  res = await call('PATCH', `${base.replace('/releases', '/agent/releases')}/${second.id}`, { health: 'at_risk' });
  check('agent API needs a session', res.status === 401);
  res = await call('PATCH', `${base.replace('/releases', '/agent/releases')}/${second.id}`, { health: 'at_risk', rings: { Alpha: 'on' } }, { 'x-session': 'ok' });
  check('a session can update the status', res.status === 200 && res.body.release.health === 'at_risk' && res.body.release.updatedBy === 'session:Planner'
    && res.body.release.rings.find((r: any) => r.name === 'Alpha').state === 'on', res.body);

  const agentBase = base.replace('/releases', '/agent/releases');
  const runsBefore = prompts.length;
  res = await call('POST', agentBase, { name: 'cvNewSwitch' });
  check('adding a release needs a session', res.status === 401);
  nextAnswer = 'Not in any ring yet.';
  res = await call('POST', agentBase, {
    name: 'cvNewSwitch', notes: 'Hides the old export button.', trackerUrl: 'https://github.com/o/r/issues/7',
  }, { 'x-session': 'ok' });
  const added = res.body.release;
  check('a session adds its feature switch with its own flight agent', res.status === 201 && added.agent?.name === 'FS release: cvNewSwitch'
    && added.notes === 'Hides the old export button.\n\nAdded by session "Planner".' && added.trackerUrl === 'https://github.com/o/r/issues/7', res.body);
  await sa.waitForScheduledRuns();
  check('the new flight agent checks right away', prompts.length === runsBefore + 1 && prompts[prompts.length - 1].includes('cvNewSwitch'));
  res = await call('POST', agentBase, { name: 'CVNEWSWITCH' }, { 'x-session': 'ok' });
  check('the same switch is not added twice', res.status === 409 && (getDb().prepare("SELECT count(*) AS n FROM scheduled_agents WHERE name LIKE 'FS release: cvNewSwitch%'").get() as any).n === 1, res.body);
  res = await call('POST', agentBase, { name: 'cvOther', notes: 5 }, { 'x-session': 'ok' });
  check('bad fields are refused', res.status === 400 && /Notes must be text/.test(res.body.error), res.body);
  await call('DELETE', `${base}/${added.id}?deleteAgent=1`);

  sa.deleteAgent(other.id);
  res = await call('GET', base);
  check('deleting the agent unlinks it', res.body.releases.find((r: any) => r.id === second.id).agent === null);
  res = await call('DELETE', `${base}/${release.id}?deleteAgent=1`);
  check('delete release with its agent', res.status === 204 && !sa.getAgentRow(release.agent.id));
  res = await call('DELETE', `${base}/${second.id}`);
  check('delete release without an agent', res.status === 204 && (await call('GET', base)).body.releases.length === 0);

  const followUp = sa.buildFollowUpPrompt({ name: 'x', request: 'go on', now: new Date(), workFolder: '/w', extra: '## Release status table\nhi' });
  check('follow-up runs also get the release section', followUp.includes('## Release status table') && followUp.indexOf('hi') < followUp.indexOf('## How to finish'));

  server.close();
  closeDb();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${total - failed}/${total} passed`);
  if (failed) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });
