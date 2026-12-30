import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { Cdp, sleep, startBrowser, stop, until } from './browser-helpers';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-subagent-ui-')));
const stateDir = path.join(root, 'session-state');
const capability = 'subagent-ui-test-capability-00000000001';
const browserPath = [
  process.env.CHROME_PATH,
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((candidate): candidate is string => !!candidate && fs.existsSync(candidate));
const env = {
  ...process.env, HOME: path.join(root, 'home'), PORT: '0',
  CLI_MANAGER_HOST: '127.0.0.1', CLI_MANAGER_ALLOWED_ORIGINS: '',
  CLI_MANAGER_DB_PATH: path.join(root, 'app.db'),
  CLI_MANAGER_FLOW_DIR: path.join(root, 'flows'),
  CLI_MANAGER_WORKSPACES_DIR: path.join(root, 'workspaces'),
  CLI_MANAGER_CAPABILITY_TOKEN: capability,
  CLI_MANAGER_SESSION_STATE_DIR: stateDir,
  COPILOT_APP_DB_PATH: path.join(root, 'copilot-app.db'),
  COPILOT_SESSION_STORE_PATH: path.join(root, 'copilot.db'),
};
Object.assign(process.env, env);
const { closeDb } = require('../src/db/db');
const { createSession, updateSession } = require('../src/nodes/sessions/sessions');
const { createTab } = require('../src/projects/tabs');
const tab = createTab('Sub-agent map demo');
const hiddenTab = createTab('Other project');
const coordinator = createSession({ name: 'Canvas coordinator', posX: 100, posY: 100, tabId: tab.id, cli: 'copilot' });
const hidden = createSession({ name: 'Hidden coordinator', posX: 100, posY: 100, tabId: hiddenTab.id, cli: 'copilot' });
const graphCopilotId = randomUUID();
const hiddenCopilotId = randomUUID();
updateSession(coordinator.id, { copilot_session_id: graphCopilotId });
updateSession(hidden.id, { copilot_session_id: hiddenCopilotId });
closeDb();
const task = (callId: string, name: string, parentToolCallId: string | null) => ({
  type: 'tool.execution_start', timestamp: '2026-11-30T12:00:00Z',
  data: { toolCallId: callId, toolName: 'task', parentToolCallId,
    arguments: { name, agent_type: 'general-purpose', mode: 'background' } },
});
const completeTask = (callId: string, success: boolean, content: string) => ({
  type: 'tool.execution_complete', timestamp: '2026-11-30T12:01:00Z',
  data: { toolCallId: callId, success, result: { content } },
});
const graphDir = path.join(stateDir, graphCopilotId);
const graphLog = path.join(graphDir, 'events.jsonl');
fs.mkdirSync(graphDir, { recursive: true });
fs.writeFileSync(graphLog, [
  task('map-worker', 'Map worker', null),
  task('map-nested', 'Map nested check', 'map-worker'),
  task('map-uncertain', 'Map uncertain parent', 'unrecorded-parent'),
].map((event) => JSON.stringify(event)).join('\n') + '\n');
fs.writeFileSync(path.join(graphDir, `inuse.${process.pid}.lock`), 'fixture');
fs.mkdirSync(path.join(stateDir, hiddenCopilotId), { recursive: true });
fs.writeFileSync(path.join(stateDir, hiddenCopilotId, 'events.jsonl'), [
  task('hidden', 'Other project worker', null), completeTask('hidden', true, 'Other project result'),
].map((event) => JSON.stringify(event)).join('\n') + '\n');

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
async function main() {
  assert.ok(browserPath, 'Set CHROME_PATH to run the sub-agent browser integration check');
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
  assert.notEqual(new URL(base).port, '3001');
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
  await text(tab.name);
  await cdp.evaluate(`[...document.querySelectorAll('span')].find(el => el.textContent === ${JSON.stringify(tab.name)}).click()`);
  await selector('[aria-label="Show sub-agents on graph"][aria-pressed="false"]');
  await selector('[aria-label="Sub-agents in session card"]');
  assert.equal(await cdp.evaluate(`document.querySelectorAll('.react-flow__node-subagent').length`), 0);
  await click('[aria-label="Show sub-agents on graph"]');
  await click('.react-flow__controls-fitview');
  await selector('[aria-label^="Inspect sub-agent Map worker, running"]');
  await selector('[aria-label^="Inspect sub-agent Map nested check, running"]');
  assert.equal(await cdp.evaluate(`document.querySelectorAll('.react-flow__node-subagent').length`), 4);
  assert.ok(await cdp.evaluate(`[...document.querySelectorAll('.react-flow__node-subagent')].every(node => {
    const button = node.querySelector('button');
    return node.offsetWidth <= 124 && node.offsetHeight <= 32 &&
      button.offsetWidth <= 124 && button.offsetHeight <= 32 &&
      button.title.includes(button.textContent.trim());
  })`), 'sub-agents render as small boxes with full names available on hover');
  assert.ok(await cdp.evaluate(`[...document.querySelectorAll('.react-flow__node-subagent button')].every(button =>
    !!button.querySelector('[data-subagent-status]') && !button.querySelector('svg')
  )`), 'quiet status dots replace spinning or outlined icons');
  assert.equal(await cdp.evaluate(`document.querySelectorAll('.react-flow__edge.animated').length`), 0);
  assert.equal(await cdp.evaluate(`document.querySelectorAll('.react-flow__node-session').length`), 1);
  assert.equal(await cdp.evaluate(`!!document.querySelector('[aria-label="Sub-agents in session card"]')`), false);
  assert.equal(await cdp.evaluate(`!!document.querySelector('[aria-label^="Inspect sub-agent Other project worker,"]')`), false);
  await until('unverified ancestry rendered as dashed amber edges', () => cdp!.evaluate(`[...document.querySelectorAll('.react-flow__edge-path')].some(path => {
    const style = getComputedStyle(path);
    return style.stroke === 'rgb(251, 191, 36)' && style.strokeDasharray !== 'none';
  })`));
  const recordsBefore = await api<Array<{ id: string }>>('/api/sessions');
  const linksBefore = await api<Array<{ id: string }>>('/api/context-links');
  await screenshot('subagent-overview');
  await click('[aria-label^="Inspect sub-agent Map nested check, running"]');
  await selector('[aria-label="Sub-agent activity details"]');
  await text('Parent: Map worker');
  await until('selected worker ancestry is highlighted', () => cdp!.evaluate(
    `[...document.querySelectorAll('.react-flow__edge-path')].filter(path => getComputedStyle(path).stroke === 'rgb(147, 197, 253)').length === 2`
  ));
  await until('unrelated branches recede while inspecting a worker', () => cdp!.evaluate(`[...document.querySelectorAll('.react-flow__node-subagent button')].some(button =>
    Number(getComputedStyle(button).opacity) < 0.5
  )`));
  await screenshot('subagent-focused');
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
  await click('[aria-label="Show sub-agents on graph"]');
  await until('activity hidden', () => cdp!.evaluate(`document.querySelectorAll('.react-flow__node-subagent').length === 0`));
  await selector('[aria-label="Sub-agents in session card"]');
  assert.equal(await cdp.evaluate(`!!document.querySelector('[aria-label="Sub-agent activity details"]')`), false);
  await click('[aria-label="Show sub-agents on graph"]');
  await selector('[aria-label^="Inspect sub-agent Map nested check, running"]');
  assert.equal(await cdp.evaluate(`!!document.querySelector('[aria-label="Sub-agents in session card"]')`), false);
  fs.appendFileSync(graphLog, [
    completeTask('map-nested', true, 'Nested map result is verified.'),
    completeTask('map-worker', false, 'Worker reported a meaningful failure.'),
  ].map((event) => JSON.stringify(event)).join('\n') + '\n');
  await selector('[aria-label^="Inspect sub-agent Map nested check, completed"]');
  await selector('[aria-label^="Inspect sub-agent Map worker, failed"]');
  await text('Nested map result is verified.');
  await click('[aria-label="Close sub-agent details"]');
  await until('closing details restores every activity chip', () => cdp!.evaluate(
    `[...document.querySelectorAll('.react-flow__node-subagent button')].every(button => Number(getComputedStyle(button).opacity) === 1)`
  ));
  await click('.react-flow__controls-fitview');
  await sleep(350);
  const graphBoxes = () => cdp!.evaluate<Array<{ x: number; y: number }>>(`[
    '.react-flow__node[data-id="${coordinator.id}"]',
    '.react-flow__node-subagent:has([aria-label^="Inspect sub-agent Map nested check,"])'
  ].map(selector => { const rect = document.querySelector(selector).getBoundingClientRect(); return { x: rect.x, y: rect.y }; })`);
  const beforeMove = await graphBoxes();
  const point = await cdp.evaluate<{ x: number; y: number }>(`(() => {
    const rect = document.querySelector('.react-flow__node[data-id="${coordinator.id}"] .font-semibold').getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  })()`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
  for (let step = 1; step <= 8; step++) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'left', buttons: 1, x: point.x + step * 12, y: point.y + step * 7 });
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: point.x + 96, y: point.y + 56 });
  await until('parent movement saved', async () => {
    const saved = (await api<Array<{ id: string; position_x: number }>>('/api/sessions')).find((session) => session.id === coordinator.id)!;
    return saved.position_x !== 100;
  });
  await sleep(150);
  const afterMove = await graphBoxes();
  assert.ok(Math.abs((afterMove[0].x - beforeMove[0].x) - (afterMove[1].x - beforeMove[1].x)) < 2, 'sub-agent follows parent horizontally');
  assert.ok(Math.abs((afterMove[0].y - beforeMove[0].y) - (afterMove[1].y - beforeMove[1].y)) < 2, 'sub-agent follows parent vertically');
  assert.deepEqual((await api<Array<{ id: string }>>('/api/sessions')).map((item) => item.id).sort(), recordsBefore.map((item) => item.id).sort());
  assert.deepEqual((await api<Array<{ id: string }>>('/api/context-links')).map((item) => item.id).sort(), linksBefore.map((item) => item.id).sort());
  await cdp.send('Page.reload');
  await selector('[aria-label="Show sub-agents on graph"][aria-pressed="false"]');
  assert.equal(await cdp.evaluate(`document.querySelectorAll('.react-flow__node-subagent').length`), 0);
  await click('[aria-label="Show sub-agents on graph"]');
  await selector('[aria-label^="Inspect sub-agent Map nested check, completed"]');
  await selector('[aria-label^="Inspect sub-agent Map worker, failed"]');
  fs.appendFileSync(graphLog, Array.from({ length: 12 }, (_, index) =>
    JSON.stringify(task(`map-extra-${index}`, `Map extra ${index}`, null))
  ).join('\n') + '\n');
  await until('all workers remain visible in a narrow outline', () => cdp!.evaluate(`(() => {
    const nodes = [...document.querySelectorAll('.react-flow__node-subagent')];
    if (nodes.length !== 16) return false;
    const boxes = nodes.map(node => node.getBoundingClientRect());
    return Math.max(...boxes.map(box => box.right)) - Math.min(...boxes.map(box => box.left)) <= boxes[0].width * 2 &&
      boxes.every((box, index) => !index || box.top >= boxes[index - 1].bottom);
  })()`));
  await click('.react-flow__controls-fitview');
  await sleep(350);
  await screenshot('subagent-wide-outline');
  await until('outline connections follow their remeasured side ports', () => cdp!.evaluate(`(() => {
    const node = document.querySelector('.react-flow__node-subagent:has([aria-label^="Inspect sub-agent Map extra 0,"])');
    const port = node?.querySelector('.react-flow__handle-left.target')?.getBoundingClientRect();
    const edge = [...document.querySelectorAll('.react-flow__edge')].find(edge => edge.getAttribute('aria-label')?.includes('Map extra 0'));
    const path = edge?.querySelector('.react-flow__edge-path');
    if (!port || !path) return false;
    const end = path.getPointAtLength(path.getTotalLength());
    const point = new DOMPoint(end.x, end.y).matrixTransform(path.getScreenCTM());
    return Math.hypot(point.x - port.x, point.y - port.y - port.height / 2) < 2;
  })()`));
  assert.ok(!/Parent node .*not found|Couldn't create edge/.test(browserLog), 'canvas nodes and edges always have their recorded parents');
  console.log('PASS  main-canvas sub-agents: nested/unverified ancestry, tab isolation, inspector, deletion protection, show/hide, live outcomes/results, parent drag, unchanged saved graph, and reload recovery');
}
main().catch(async (error) => {
  console.error(error);
  if (cdp) {
    console.error(await cdp.evaluate('document.body?.innerText').catch(() => 'Browser unavailable'));
    console.error(await cdp.evaluate(`(() => {
      const node = document.querySelector('.react-flow__node-session');
      const name = node?.querySelector('.font-semibold')?.getBoundingClientRect();
      return { rect: node?.getBoundingClientRect().toJSON(), name: name?.toJSON(),
        target: name && document.elementFromPoint(name.x + name.width / 2, name.y + name.height / 2)?.outerHTML,
        viewport: document.querySelector('.react-flow__viewport')?.getAttribute('style') };
    })()`).catch(() => 'Geometry unavailable'));
  }
  console.error(serverLog);
  console.error(browserLog);
  process.exitCode = 1;
}).finally(async () => {
  cdp?.close();
  await stop(browser);
  await stop(server);
  fs.rmSync(root, { recursive: true, force: true });
});
