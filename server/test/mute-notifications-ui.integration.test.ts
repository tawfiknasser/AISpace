import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { Cdp, startBrowser, stop, until } from './browser-helpers';

// Muting a session silences only its status-change notifications; other sessions still notify.
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clicp-mute-ui-')));
const serverRoot = path.resolve('.');
const capability = 'mute-ui-test-capability-0000000000000001';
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
  CLI_MANAGER_SESSION_STATE_DIR: path.join(root, 'session-state'),
  COPILOT_APP_DB_PATH: path.join(root, 'copilot-app.db'),
  COPILOT_SESSION_STORE_PATH: path.join(root, 'copilot.db'),
};
Object.assign(process.env, env);

const { closeDb } = require('../src/db/db');
const { createSession, updateSession } = require('../src/nodes/sessions/sessions');
const quiet = createSession({ name: 'Quiet session', cli: 'copilot' });
const loud = createSession({ name: 'Loud session', cli: 'copilot' });
updateSession(loud.id, { position_x: 420, position_y: 0 });
check(quiet.notifications_muted === 0 && loud.notifications_muted === 0, 'sessions start unmuted');
closeDb();

function check(ok: boolean, message: string) { assert.ok(ok, message); }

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
  const base = `http://127.0.0.1:${port}`;
  const api = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`${base}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-CLI-Manager-Capability': capability },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  ({ browser, cdp } = await startBrowser(browserPath, path.join(root, 'browser'), env, (chunk) => { browserLog += chunk; }));
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: `${base}/` });
  const evaluate = <T>(script: string) => cdp!.evaluate<T>(script);
  const card = (id: string) => `document.querySelector('.react-flow__node[data-id="${id}"]')`;
  const muteButton = (id: string) => `${card(id)}?.querySelector('[aria-label$="mute status notifications" i]')`;
  const toasts = () => evaluate<string>(`document.querySelector('[aria-label="Application notifications"]')?.innerText ?? ''`);
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  await until('both cards', () => evaluate(`!!${muteButton(quiet.id)} && !!${muteButton(loud.id)}`));
  assert.equal(await evaluate(`${muteButton(quiet.id)}.getAttribute('aria-label')`), 'Mute status notifications');
  assert.equal(await evaluate(`!!${card(quiet.id)}.querySelector('[data-testid="muted-indicator"]')`), false);

  // The bell sits in the card's top bar, above the action buttons, and shows only while the card is hovered.
  const opacity = (id: string) => evaluate<string>(`getComputedStyle(${muteButton(id)}).opacity`);
  const moveMouse = async (x: number, y: number) => cdp!.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  assert.ok(await evaluate<boolean>(`${muteButton(quiet.id)}.getBoundingClientRect().bottom <= ${card(quiet.id)}.querySelector('[aria-label="Start this session in Copilot CLI"]').getBoundingClientRect().top`), 'bell is in the top bar, not the action row');
  await moveMouse(5, 995);
  await until('bell hidden without hover', async () => (await opacity(quiet.id)) === '0');
  // The map settles its view just after load (the to-do panel opens beside it); hover once the card stays put.
  const where = () => evaluate<string>(`JSON.stringify(${card(quiet.id)}.getBoundingClientRect())`);
  await until('card settled', async () => { const before = await where(); await pause(300); return before === await where(); });
  const box = await evaluate<{ x: number; y: number }>(`(() => { const r = ${card(quiet.id)}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await moveMouse(box.x, box.y);
  await until('bell shown on hover', async () => (await opacity(quiet.id)) === '1');
  assert.equal(await opacity(loud.id), '0', 'hovering one card does not reveal other cards\' bells');
  // Mute from the card's bell button; it is saved on the server.
  await evaluate(`${muteButton(quiet.id)}.click()`);
  await until('quiet card muted', () => evaluate(`${muteButton(quiet.id)}.getAttribute('aria-pressed') === 'true' && !!${card(quiet.id)}.querySelector('[data-testid="muted-indicator"]')`));
  assert.equal(await evaluate(`${muteButton(quiet.id)}.getAttribute('aria-label')`), 'Unmute status notifications');
  await moveMouse(5, 995);
  await pause(400);
  assert.equal(await opacity(quiet.id), '1', 'a muted bell stays visible without hover');
  assert.equal((await api('GET', '/api/sessions')).body.find((item: { id: string }) => item.id === quiet.id).notifications_muted, 1);

  // Both sessions start running: only the unmuted one notifies.
  await api('PATCH', `/api/sessions/${quiet.id}`, { status: 'running' });
  await api('PATCH', `/api/sessions/${loud.id}`, { status: 'running' });
  await until('loud toast', async () => (await toasts()).includes('"Loud session"'));
  await pause(800);
  assert.doesNotMatch(await toasts(), /Quiet session/, 'a muted session shows no status toast');
  await evaluate(`document.querySelector('[aria-label="Notifications"], [aria-label^="Notifications,"]').click()`);
  await until('center open', () => evaluate(`!!document.getElementById('notification-center-panel')`));
  assert.doesNotMatch(await evaluate<string>(`document.getElementById('notification-center-panel').innerText`), /Quiet session/, 'nothing is recorded for a muted session');
  await evaluate(`document.querySelector('[aria-controls="notification-center-panel"]').click()`);

  // Mute straight from the toast: the toast closes and the card shows it is muted.
  await evaluate(`document.querySelector('[aria-label="Mute status notifications for Loud session"]').click()`);
  await until('loud toast gone', async () => !(await toasts()).includes('"Loud session"'));
  await until('loud card muted', () => evaluate(`${muteButton(loud.id)}.getAttribute('aria-pressed') === 'true'`));
  await api('PATCH', `/api/sessions/${loud.id}`, { status: 'idle' });
  await pause(1000);
  assert.doesNotMatch(await toasts(), /Loud session/, 'muting from the toast stops later toasts');

  // Unmute the quiet session: its next change notifies again.
  await evaluate(`${muteButton(quiet.id)}.click()`);
  await until('quiet card unmuted', () => evaluate(`${muteButton(quiet.id)}.getAttribute('aria-pressed') === 'false' && !${card(quiet.id)}.querySelector('[data-testid="muted-indicator"]')`));
  await api('PATCH', `/api/sessions/${quiet.id}`, { status: 'idle' });
  await until('quiet toast after unmute', async () => (await toasts()).includes('"Quiet session"'));

  // Bad values are refused, and the choice survives a reload.
  const bad = await api('PATCH', `/api/sessions/${quiet.id}`, { notifications_muted: 'yes' });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /notifications_muted/);
  await cdp.send('Page.reload');
  await until('cards after reload', () => evaluate(`!!${muteButton(loud.id)} && !!${muteButton(quiet.id)}`));
  assert.equal(await evaluate(`${muteButton(loud.id)}.getAttribute('aria-pressed')`), 'true');
  assert.equal(await evaluate(`${muteButton(quiet.id)}.getAttribute('aria-pressed')`), 'false');

  // Notification level "Warnings and errors": info (running) is dropped, warning (waiting) still shows.
  const openCenter = async () => {
    await evaluate(`document.querySelector('[aria-controls="notification-center-panel"]').click()`);
    await until('center open', () => evaluate(`!!document.getElementById('notification-center-panel')`));
  };
  const levelSelect = `document.querySelector('select[aria-label="Notification level"]')`;
  await openCenter();
  assert.equal(await evaluate(`${levelSelect}.value`), 'info', 'everything is shown by default');
  assert.equal(await evaluate(`[...${levelSelect}.options].map((o) => o.text).join('|')`), 'Everything|Success and up|Warnings and errors|Errors only');
  await evaluate(`(() => { const s = ${levelSelect}; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'warning'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await until('level saved', () => evaluate(`localStorage.getItem('ai-space.notificationLevel') === 'warning'`));
  await evaluate(`document.querySelector('[aria-controls="notification-center-panel"]').click()`);
  await api('PATCH', `/api/sessions/${quiet.id}`, { status: 'running' });
  await pause(1000);
  assert.doesNotMatch(await toasts(), /Session running/, 'info is below the warning level');
  await api('PATCH', `/api/sessions/${quiet.id}`, { status: 'waiting' });
  await until('warning toast', async () => (await toasts()).includes('Session waiting'));
  await openCenter();
  assert.doesNotMatch(await evaluate<string>(`document.getElementById('notification-center-panel').innerText`), /Session running/, 'nothing below the level is recorded');
  await cdp.send('Page.reload');
  await until('cards after second reload', () => evaluate(`!!${muteButton(quiet.id)}`));
  await openCenter();
  assert.equal(await evaluate(`${levelSelect}.value`), 'warning', 'the level survives a reload');
  if (process.env.SCREENSHOT_DIR) {
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(process.env.SCREENSHOT_DIR, 'notification-level.png'), Buffer.from(shot.data, 'base64'));
  }
  console.log('\nPASS  mute notifications: card bell and toast Mute silence one session, others still notify, unmute restores, saved across reload, bad values refused; notification level hides lower levels and is remembered');
}

main().catch((error) => {
  console.error(error);
  console.error(serverLog);
  console.error(browserLog);
  process.exitCode = 1;
}).finally(async () => {
  cdp?.close();
  await stop(browser);
  await stop(server);
  fs.rmSync(root, { recursive: true, force: true });
});
