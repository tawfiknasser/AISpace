import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { Cdp, canvasSettled, sleep, startBrowser, stop, until } from './browser-helpers';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-messaging-ui-')));
const capability = 'messaging-ui-test-capability-000000000001';
const bin = path.join(root, 'bin');
const launchLog = path.join(root, 'wakes.jsonl');
const baseFile = path.join(root, 'base-url');
const browserPath = [
  process.env.CHROME_PATH,
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((candidate): candidate is string => !!candidate && fs.existsSync(candidate));
fs.mkdirSync(path.join(root, 'home', '.copilot'), { recursive: true });
fs.mkdirSync(bin);
fs.copyFileSync(path.join(__dirname, 'fixtures/messaging-copilot.cjs'), path.join(bin, 'copilot'));
fs.chmodSync(path.join(bin, 'copilot'), 0o755);
fs.writeFileSync(launchLog, '');
const env = {
  ...process.env, HOME: path.join(root, 'home'), PORT: '0',
  CLI_MANAGER_HOST: '127.0.0.1', CLI_MANAGER_ALLOWED_ORIGINS: '',
  CLI_MANAGER_DB_PATH: path.join(root, 'app.db'),
  CLI_MANAGER_FLOW_DIR: path.join(root, 'flows'),
  CLI_MANAGER_WORKSPACES_DIR: path.join(root, 'workspaces'),
  CLI_MANAGER_CAPABILITY_TOKEN: capability,
  CLI_MANAGER_SESSION_STATE_DIR: path.join(root, 'home', '.copilot', 'session-state'),
  COPILOT_APP_DB_PATH: path.join(root, 'copilot-app.db'),
  COPILOT_SESSION_STORE_PATH: path.join(root, 'copilot.db'),
  PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
  MESSAGING_TEST_LAUNCH_LOG: launchLog,
  MESSAGING_TEST_BASE_FILE: baseFile,
};
Object.assign(process.env, env);
const { closeDb } = require('../src/db/db');
const { createSession, getSessionToken } = require('../src/nodes/sessions/sessions');
const { createTab } = require('../src/projects/tabs');
const tab = createTab('Messaging demo');
const alpha = createSession('Alpha', 100, 100, tab.id);
const beta = createSession('Beta', 520, 100, tab.id);
const alphaToken: string = getSessionToken(alpha.id);
closeDb();

let server: ChildProcess | undefined;
let browser: ChildProcess | undefined;
let cdp: Cdp | undefined;
let serverLog = '';
let browserLog = '';
let base = '';
async function api<T>(url: string): Promise<T> {
  const response = await fetch(`${base}${url}`, { headers: { 'X-CLI-Manager-Capability': capability } });
  assert.ok(response.ok, `GET ${url}: ${response.status}`);
  return response.json() as Promise<T>;
}
type Messaging = {
  channels: Array<{ id: string; source_session_id: string; target_session_id: string; direction: string }>;
  messages: Array<{ from_session_id: string | null; to_session_id: string | null; status: string; body: string }>;
};

async function main() {
  assert.ok(browserPath, 'Set CHROME_PATH to run the messaging browser integration check');
  server = spawn(process.execPath, ['dist/index.js'], { cwd: process.cwd(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  base = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server startup timed out: ${serverLog}`)), 10000);
    const read = (chunk: Buffer) => {
      serverLog += String(chunk);
      const match = serverLog.match(/AI Space server running on (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    };
    server!.stdout!.on('data', read);
    server!.stderr!.on('data', read);
    server!.once('error', (error) => { clearTimeout(timer); reject(error); });
    server!.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Server exit ${code}: ${serverLog}`)); });
  });
  fs.writeFileSync(baseFile, base);
  ({ browser, cdp } = await startBrowser(browserPath, path.join(root, 'browser'), env, (chunk) => { browserLog += chunk; }));
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: base });
  const text = (value: string) => until(value, () => cdp!.evaluate(`document.body?.innerText.includes(${JSON.stringify(value)}) ?? false`));
  const selector = (value: string) => until(value, () => cdp!.evaluate(`!!document.querySelector(${JSON.stringify(value)})`));
  const click = async (value: string) => {
    await selector(value);
    await cdp!.evaluate(`document.querySelector(${JSON.stringify(value)}).click()`);
  };
  const screenshot = async (name: string) => {
    const directory = process.env.AI_SPACE_UI_SCREENSHOT_DIR;
    if (!directory) return;
    const { data } = await cdp!.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(directory, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const centre = (css: string) => cdp!.evaluate(`(() => {
    const box = document.querySelector(${JSON.stringify(css)}).getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  })()`) as Promise<{ x: number; y: number }>;
  const setField = (css: string, value: string) => cdp!.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(css)});
    const proto = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    return true;
  })()`);

  await text(tab.name);
  await cdp.evaluate(`[...document.querySelectorAll('span')].find(el => el.textContent === ${JSON.stringify(tab.name)}).click()`);
  await selector(`.react-flow__node[data-id="${beta.id}"]`);
  assert.equal(await cdp.evaluate(`!!document.querySelector('[aria-label^="Messages for"]')`), false,
    'sessions without messaging show no mailbox');

  // Draw a Messaging connection from Alpha to Beta, once the first zoom-to-fit is over
  await canvasSettled(cdp);
  await click('button[aria-pressed="false"][title^="Let two sessions send each other messages"]');
  await selector('button[aria-pressed="true"][title^="Let two sessions send each other messages"]');
  const from = await centre(`.react-flow__node[data-id="${alpha.id}"] .react-flow__handle-right`);
  const to = await centre(`.react-flow__node[data-id="${beta.id}"] .react-flow__handle-left`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 });
  for (let step = 1; step <= 10; step++) {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved', x: from.x + ((to.x - from.x) * step) / 10, y: from.y + ((to.y - from.y) * step) / 10, button: 'left', buttons: 1,
    });
    await sleep(20);
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 });
  await selector('[aria-label="Two-way messaging connection"]');
  const afterDraw = await api<Messaging>('/api/messaging');
  assert.equal(afterDraw.channels.length, 1);
  assert.equal(afterDraw.channels[0].source_session_id, alpha.id);
  assert.equal(afterDraw.channels[0].target_session_id, beta.id);
  assert.equal((await api<unknown[]>('/api/context-links')).length, 0, 'messaging never creates a context-sharing link');
  await until('the connection is a thin violet dashed line', () => cdp!.evaluate(`(() => {
    const path = document.querySelector('[aria-label="Two-way messaging connection"] .react-flow__edge-path');
    const style = path && getComputedStyle(path);
    return !!style && style.stroke === 'rgb(167, 139, 250)' && style.strokeDasharray !== 'none' && parseFloat(style.strokeWidth) <= 2;
  })()`));
  await selector(`[aria-label="Messages for Beta"]`);
  assert.ok(await cdp.evaluate(`document.querySelector('[aria-label="Messages for Beta"]').offsetHeight <= 16`),
    'the card mailbox stays small');
  // A session whose terminal runs a message listener shows an ear on its mailbox.
  const listening = new AbortController();
  const held = fetch(`${base}/api/agent/messages/wait?listener=ui-test-1`, {
    headers: { 'X-CLI-Manager-Token': alphaToken }, signal: listening.signal,
  }).catch(() => null);
  await selector('[aria-label="Messages for Alpha, listening"] [data-testid="listening-indicator"]');
  assert.match(await cdp.evaluate(`document.querySelector('[aria-label="Messages for Alpha, listening"]').title`), /Listening/);
  listening.abort();
  await held;

  // Send a message as the user; Beta wakes in the background and replies
  await click('button[aria-label="Messages"]');
  await selector('[data-messages-panel]');
  await setField('[aria-label="Send to"]', beta.id);
  await setField('[aria-label="Message"]', 'MSG_TEST_REPLY please confirm');
  await until('send is enabled', () => cdp!.evaluate(`!document.querySelector('[aria-label="Send (⌘/Ctrl+Enter)"]').disabled`));
  await click('[aria-label="Send (⌘/Ctrl+Enter)"]');
  // New sessions confirm sensitive actions, so they are never woken unattended
  // until the user explicitly allows it.
  await selector(`[data-waiting-session="${beta.id}"]`);
  await text('Confirm sensitive actions');
  assert.equal(fs.readFileSync(launchLog, 'utf8'), '', 'an ask-mode session is not woken');
  await cdp.evaluate(`[...document.querySelectorAll('[data-waiting-session] button')].find(b => b.textContent === 'Allow background replies').click()`);
  await text('pong for');
  assert.equal((await api<Array<{ id: string; permission_mode: string }>>('/api/sessions'))
    .find((session) => session.id === beta.id)?.permission_mode, 'assisted');
  await until('waiting notice clears', () => cdp!.evaluate(`!document.querySelector('[data-waiting-session]')`));
  await until('original shows as answered', () => cdp!.evaluate(
    `[...document.querySelectorAll('[data-message-id]')].some(row => row.innerText.includes('please confirm') && /answered/i.test(row.innerText))`));
  const wakes = fs.readFileSync(launchLog, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  assert.equal(wakes.length, 1, 'one background wake');
  assert.ok(wakes[0].args.some((arg: string) => arg.startsWith('--session-id=')));
  assert.ok(wakes[0].args.includes('--assisted-approval'), 'the wake uses the safety-review policy');
  assert.equal(wakes[0].cwd, path.join(root, 'workspaces', beta.id));
  await until('the open panel marks replies to the user as read', async () => {
    const state = await api<Messaging>('/api/messaging');
    return state.messages.some((m) => m.to_session_id === null && m.status === 'read');
  });
  await screenshot('messaging-panel');

  // The edge pill opens the receiver's messages
  await click('[role="tablist"][aria-label="Left panel"] [role="tab"]:first-child');
  await until('the Sessions tab is back', () => cdp!.evaluate(`!document.querySelector('[data-messages-panel]')`));
  await click('[aria-label^="Messages on this connection"]');
  await until('panel scoped to Beta', () => cdp!.evaluate(
    `document.querySelector('[aria-label="Show messages for"]')?.value === ${JSON.stringify(beta.id)}`));

  // One arrow is a two-way connection: the edge shows ⇄ and there is no one-way switch
  assert.equal(await cdp!.evaluate(`!!document.querySelector('[aria-label^="Messages on this connection"] [data-two-way]')`), true);
  assert.equal(await cdp!.evaluate(`!!document.querySelector('[data-messages-panel] [aria-label="Make one-way"]')`), false);
  assert.equal(await cdp!.evaluate(`!!document.querySelector('[data-messages-panel] [aria-label="two-way"]')`), true);
  await click('[data-messages-panel] [aria-label="Remove connection"]');
  await until('connection removed from the canvas', () => cdp!.evaluate(
    `!document.querySelector('[aria-label$="messaging connection"]')`));
  assert.equal((await api<Messaging>('/api/messaging')).channels.length, 0);
  assert.ok(!/Couldn't create edge/.test(browserLog));
  console.log('PASS  messaging UI: draw connection, thin edge, card mailbox, send as user, ask-mode hold + explicit allow, background wake + reply, read receipts, edge pill, two-way mark, removal');
}
main().catch(async (error) => {
  console.error(error);
  if (cdp) console.error(await cdp.evaluate('document.body?.innerText').catch(() => 'Browser unavailable'));
  if (cdp) console.error('Panel:', await cdp.evaluate(`document.querySelector('[data-panel]')?.outerHTML.slice(0, 3000) ?? 'none'`).catch(() => '?'));
  if (base) console.error('Messaging:', JSON.stringify(await api('/api/messaging').catch((e) => String(e))));
  console.error(serverLog);
  console.error(browserLog);
  process.exitCode = 1;
}).finally(async () => {
  cdp?.close();
  await stop(browser);
  await stop(server);
  fs.rmSync(root, { recursive: true, force: true });
});
