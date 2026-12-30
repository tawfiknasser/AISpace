import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import Database from 'better-sqlite3';
import { Cdp, startBrowser, stop, until } from './browser-helpers';

// The Context timeline has three tabs: Blocks (saved blocks), Live (live recorded messages) and Activity.
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clicp-timeline-ui-')));
const serverRoot = path.resolve('.');
const stateDir = path.join(root, 'session-state');
const copilotId = randomUUID();
const capability = 'timeline-ui-test-capability-00000000000001';
const browserPath = [
  process.env.CHROME_PATH,
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((candidate): candidate is string => !!candidate && fs.existsSync(candidate));
const env = {
  ...process.env,
  HOME: path.join(root, 'home'),
  CLI_MANAGER_DB_PATH: path.join(root, 'app.db'),
  CLI_MANAGER_FLOW_DIR: path.join(root, 'flows'),
  CLI_MANAGER_WORKSPACES_DIR: path.join(root, 'workspaces'),
  CLI_MANAGER_CAPABILITY_TOKEN: capability,
  CLI_MANAGER_SESSION_STATE_DIR: stateDir,
  COPILOT_APP_DB_PATH: path.join(root, 'copilot-app.db'),
  COPILOT_SESSION_STORE_PATH: path.join(root, 'copilot.db'),
};
Object.assign(process.env, env);

// One saved turn (a block) and a newer exchange that is only in the live event log.
fs.mkdirSync(path.join(stateDir, copilotId), { recursive: true });
const event = (type: string, content: string, timestamp: string, extra: object = {}) =>
  ({ id: randomUUID(), type, timestamp, data: { content, ...extra } });
fs.writeFileSync(path.join(stateDir, copilotId, 'events.jsonl'), [
  event('user.message', 'Explain the fixture', '2026-11-17T10:00:00Z'),
  event('assistant.message', 'Saved answer', '2026-11-17T10:00:01Z', { messageId: 'saved' }),
  event('user.message', 'Continue with fresh message content', '2026-11-17T10:01:00Z'),
  event('assistant.message', 'Fresh recorded answer', '2026-11-17T10:01:01Z', { messageId: 'fresh' }),
].map((item) => JSON.stringify(item)).join('\n') + '\n');
const store = new Database(env.COPILOT_SESSION_STORE_PATH);
store.pragma('journal_mode = WAL');
store.exec(`
  CREATE TABLE sessions (id TEXT PRIMARY KEY, summary TEXT, cwd TEXT, repository TEXT, branch TEXT, created_at TEXT, updated_at TEXT);
  CREATE TABLE turns (session_id TEXT, turn_index INTEGER, user_message TEXT, assistant_response TEXT, timestamp TEXT);
`);
store.prepare('INSERT INTO sessions VALUES (?, ?, NULL, NULL, NULL, ?, ?)')
  .run(copilotId, 'Timeline fixture', '2026-11-17T10:00:00Z', '2026-11-17T10:00:00Z');
store.prepare('INSERT INTO turns VALUES (?, 0, ?, ?, ?)').run(copilotId, 'Explain the fixture', 'Saved answer', '2026-11-17T10:00:00Z');

const { closeDb } = require('../src/db/db');
const { createSession, updateSession } = require('../src/nodes/sessions/sessions');
const session = createSession({ name: 'Timeline demo', cli: 'copilot' });
updateSession(session.id, { copilot_session_id: copilotId });
closeDb();

let server: ChildProcess | undefined;
let browser: ChildProcess | undefined;
let cdp: Cdp | undefined;
let serverLog = '';
let browserLog = '';
async function startServer() {
  server = spawn(process.execPath, ['dist/index.js'], {
    cwd: serverRoot, env: { ...env, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  return new Promise<number>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Server startup timed out: ${output}`)), 10_000);
    const read = (chunk: Buffer) => {
      output += String(chunk);
      serverLog += String(chunk);
      const match = output.match(/AI Space server running on http:\/\/.+:(\d+)/);
      if (match) { clearTimeout(timeout); resolve(Number(match[1])); }
    };
    server!.stdout!.on('data', read);
    server!.stderr!.on('data', read);
    server!.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`Server exit ${code}: ${output}`)); });
  });
}

async function main() {
  assert.ok(browserPath, 'Set CHROME_PATH to run the browser integration check');
  const port = await startServer();
  ({ browser, cdp } = await startBrowser(browserPath, path.join(root, 'browser'), env, (chunk) => { browserLog += chunk; }));
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  const evaluate = <T>(script: string) => cdp!.evaluate<T>(script);
  const panelText = (id: string) => evaluate<string>(`(() => { const el = document.getElementById(${JSON.stringify(id)}); return el && !el.hidden ? el.innerText : ''; })()`);
  const tab = async (label: string) => {
    await evaluate(`[...document.querySelectorAll('[aria-label="Context timeline view"] button')].find(el => el.textContent.trim() === ${JSON.stringify(label)}).click()`);
    await until(`${label} selected`, () => evaluate(`[...document.querySelectorAll('[aria-label="Context timeline view"] button')].find(el => el.textContent.trim() === ${JSON.stringify(label)}).getAttribute('aria-pressed') === 'true'`));
  };

  const opener = `[aria-label="Open this session's context timeline"]`;
  await until('timeline button', () => evaluate(`!!document.querySelector(${JSON.stringify(opener)})`));
  await evaluate(`document.querySelector(${JSON.stringify(opener)}).click()`);
  await until('timeline dialog', () => evaluate(`!!document.querySelector('[aria-label="Context timeline view"]')`));

  assert.deepEqual(
    await evaluate<string[]>(`[...document.querySelectorAll('[aria-label="Context timeline view"] button')].map(el => el.textContent.trim())`),
    ['Blocks', 'Live', 'Activity'],
  );
  assert.equal(await evaluate(`document.querySelector('[aria-label="Context timeline view"] [aria-pressed="true"]').textContent.trim()`), 'Activity', 'Activity stays the default');

  await tab('Blocks');
  await until('saved block', async () => (await panelText('context-timeline-blocks')).includes('Fork from here'));
  const blocks = await panelText('context-timeline-blocks');
  assert.match(blocks, /Block 1/i);
  assert.doesNotMatch(blocks, /Fresh recorded answer|Live recorded messages/, 'live messages are not in Blocks');
  assert.equal(await panelText('context-timeline-live'), '');
  assert.ok((await evaluate<string>('document.body.innerText')).includes('1 saved logical blocks'));

  await tab('Live');
  await until('live messages', async () => (await panelText('context-timeline-live')).includes('Fresh recorded answer'));
  const live = await panelText('context-timeline-live');
  assert.match(live, /Live recorded messages/);
  assert.match(live, /Continue with fresh message content/);
  assert.doesNotMatch(live, /Fork from here|Block 1/i, 'saved blocks are not in Live');
  assert.equal(await panelText('context-timeline-blocks'), '');
  assert.ok((await evaluate<string>('document.body.innerText')).includes('2 live recorded messages'));

  // Live lists the newest message first, and a newly recorded one shows up at the top, in view.
  const liveOrder = () => evaluate<string[]>(`[...document.querySelectorAll('#context-timeline-live [data-conversation-message]')].map(el => el.innerText.split('\\n').pop())`);
  assert.deepEqual(await liveOrder(), ['Fresh recorded answer', 'Continue with fresh message content']);
  const longAnswer = Array.from({ length: 80 }, (_, i) => `Newest answer line ${i + 1}`).join('\n');
  fs.appendFileSync(path.join(stateDir, copilotId, 'events.jsonl'), [
    event('user.message', 'Newest live question', '2026-11-17T10:02:00Z'),
    event('assistant.message', longAnswer, '2026-11-17T10:02:01Z', { messageId: 'newest' }),
  ].map((item) => JSON.stringify(item)).join('\n') + '\n');
  await until('newest live message', async () => (await liveOrder()).length === 4);
  const order = await liveOrder();
  assert.equal(order[0], 'Newest answer line 80', 'the newest message is first');
  assert.deepEqual(order.slice(1), ['Newest live question', 'Fresh recorded answer', 'Continue with fresh message content']);
  const scroll = await evaluate<{ top: number; overflow: boolean }>(`(() => { const area = document.getElementById('context-timeline-live').parentElement; return { top: area.scrollTop, overflow: area.scrollHeight > area.clientHeight + 100 }; })()`);
  assert.ok(scroll.overflow, 'the live list is taller than the panel');
  assert.equal(scroll.top, 0, 'Live stays at the top, where new messages arrive');

  // Once the turns are saved, they leave Live and join the blocks.
  store.prepare('INSERT INTO turns VALUES (?, 1, ?, ?, ?)').run(copilotId, 'Continue with fresh message content', 'Fresh recorded answer', '2026-11-17T10:01:00Z');
  store.prepare('INSERT INTO turns VALUES (?, 2, ?, ?, ?)').run(copilotId, 'Newest live question', longAnswer, '2026-11-17T10:02:00Z');
  await until('live emptied', async () => (await panelText('context-timeline-live')).includes('No live messages right now'));
  await tab('Blocks');
  await until('saved turns in blocks', async () => /turns 0–[12]/.test(await panelText('context-timeline-blocks')));

  await tab('Activity');
  assert.equal(await evaluate(`document.getElementById('context-timeline-activity').hidden`), false);
  assert.equal(await panelText('context-timeline-blocks'), '');
  assert.equal(await panelText('context-timeline-live'), '');
  console.log('\nPASS  context timeline: Blocks, Live and Activity tabs, saved blocks and live messages kept apart, a saved turn moves from Live to Blocks');
}

main().catch((error) => {
  console.error(error);
  console.error(serverLog);
  console.error(browserLog);
  process.exitCode = 1;
}).finally(async () => {
  cdp?.close();
  store.close();
  await stop(browser);
  await stop(server);
  fs.rmSync(root, { recursive: true, force: true });
});
