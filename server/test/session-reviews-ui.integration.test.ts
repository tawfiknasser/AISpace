import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import Database from 'better-sqlite3';
import { Cdp, sleep, startBrowser, stop, until } from './browser-helpers';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clicp-review-ui-')));
const serverRoot = path.resolve('.');
const stateDir = path.join(root, 'session-state');
const copilotId = randomUUID();
const capability = 'review-ui-test-capability-0000000000000001';
const answer = '# Review fixture answer\nUse the first approach.\nKeep the old behavior.';
const browserPath = [
  process.env.CHROME_PATH,
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((candidate): candidate is string => !!candidate && fs.existsSync(candidate));
fs.mkdirSync(path.join(stateDir, copilotId), { recursive: true });
const eventPath = path.join(stateDir, copilotId, 'events.jsonl');
const sourceLog = [
  { id: randomUUID(), type: 'user.message', timestamp: '2026-11-17T10:00:00Z',
    data: { content: 'Discuss the proposed approach.' } },
  { id: randomUUID(), type: 'assistant.message', timestamp: '2026-11-17T10:00:01Z',
    data: { messageId: 'preamble', content: 'I will summarize the approach.' } },
  { id: randomUUID(), type: 'assistant.message', timestamp: '2026-11-17T10:00:02Z',
    data: { messageId: 'final', content: '', toolRequests: [
      { toolCallId: 'completion', name: 'task_complete', arguments: { summary: answer } },
    ] } },
  { id: randomUUID(), type: 'tool.execution_complete', timestamp: '2026-11-17T10:00:03Z',
    data: { toolCallId: 'completion', success: true } },
].map((event) => JSON.stringify(event)).join('\n') + '\n';
fs.writeFileSync(eventPath, sourceLog);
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
  REVIEW_UI_ROOT: root,
};
Object.assign(process.env, env);
const { closeDb } = require('../src/db/db');
const { createSession, getSessionToken } = require('../src/nodes/sessions/sessions');
const session = createSession({ name: 'Answer review demo', cli: 'copilot' });
const sessionToken = getSessionToken(session.id);
assert.ok(sessionToken);
closeDb();
const store = new Database(env.COPILOT_SESSION_STORE_PATH);
store.exec(`
  CREATE TABLE sessions (id TEXT PRIMARY KEY, summary TEXT, cwd TEXT, repository TEXT, branch TEXT, created_at TEXT, updated_at TEXT);
  CREATE TABLE turns (session_id TEXT, turn_index INTEGER, user_message TEXT, assistant_response TEXT, timestamp TEXT);
`);
store.prepare('INSERT INTO sessions VALUES (?, ?, ?, NULL, NULL, ?, ?)')
  .run(copilotId, 'Review fixture', path.join(env.CLI_MANAGER_WORKSPACES_DIR, session.id), '2026-11-17T10:00:00Z', '2026-11-17T10:00:00Z');
store.prepare('INSERT INTO turns VALUES (?, 0, ?, NULL, ?)').run(copilotId, 'Discuss the proposed approach.', '2026-11-17T10:00:10Z');
store.close();
const bin = path.join(root, 'bin');
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, 'copilot'), `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const root = process.env.REVIEW_UI_ROOT;
if (process.argv[2] === 'help') { process.stdout.write('  \`model\`: AI model\\n    - "fixture-model"\\n'); process.exit(0); }
const prompt = process.argv[process.argv.indexOf('-p') + 1];
const targets = prompt.match(/^Target comment IDs: (.+)$/m);
const countPath = path.join(root, targets ? 'discussion-calls' : 'calls');
const count = fs.existsSync(countPath) ? Number(fs.readFileSync(countPath, 'utf8')) + 1 : 1;
fs.writeFileSync(countPath, String(count));
fs.appendFileSync(path.join(root, 'prompts'), prompt + '\\n---\\n');
const output = targets ? JSON.stringify({ replies: JSON.parse(targets[1]).map((commentId, index) => ({
  commentId, text: 'AI discussion ' + count + ', point ' + (index + 1) + ': Here is the explanation.',
})) }) : count === 1
  ? '# Second answer\\nThe rollback owner is the release lead.\\nOld behavior is preserved.'
  : '# Third answer\\nIf rollback fails, the release lead stops the rollout.';
setTimeout(() => process.stdout.write([
  { type: 'assistant.message', data: { content: output, phase: 'final' } },
  { type: 'result', exitCode: 0 },
].map(event => JSON.stringify(event)).join('\\n') + '\\n'), 700);
`, { mode: 0o755 });
env.PATH = bin + path.delimiter + process.env.PATH;

let server: ChildProcess | undefined;
let browser: ChildProcess | undefined;
let cdp: Cdp | undefined;
let serverLog = '';
let browserLog = '';
async function startServer(port = 0) {
  server = spawn(process.execPath, ['dist/index.js'], {
    cwd: serverRoot, env: { ...env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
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
  assert.notEqual(port, 3001);
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/sessions/${session.id}/reviews`)).status, 401);
  ({ browser, cdp } = await startBrowser(browserPath, path.join(root, 'browser'), env, (chunk) => { browserLog += chunk; }));
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  const text = (value: string) => until(value, () => cdp!.evaluate(`document.body.innerText.includes(${JSON.stringify(value)})`));
  const selector = (value: string) => until(value, () => cdp!.evaluate(`!!document.querySelector(${JSON.stringify(value)})`));
  const click = async (value: string) => {
    await selector(value);
    assert.ok(await cdp!.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(value)}); if (el.disabled) return false; el.click(); return true; })()`), `Enabled: ${value}`);
  };
  const clickText = async (value: string) => {
    await until(`button ${value}`, () => cdp!.evaluate(`!![...document.querySelectorAll('button')].find(el => el.textContent.trim() === ${JSON.stringify(value)} && !el.disabled)`));
    await cdp!.evaluate(`[...document.querySelectorAll('button')].find(el => el.textContent.trim() === ${JSON.stringify(value)} && !el.disabled).click()`);
  };
  const type = async (value: string, content: string) => {
    await selector(value);
    await cdp!.evaluate(`document.querySelector(${JSON.stringify(value)}).focus()`);
    await cdp!.send('Input.insertText', { text: content });
  };
  const addComment = async (line: number, content: string) => {
    await click(`[aria-label="Comment on line ${line}"]`);
    await type(`[aria-label="Comment for line ${line}"]`, content);
    await clickText('Add comment');
    await until('comment saved', () => cdp!.evaluate(`![...document.querySelectorAll('textarea')].some(el => el.getAttribute('aria-label')?.startsWith('Comment for line'))`));
    await text(content);
  };
  const clickThread = async (id: string, label: string) => {
    await until(`thread ${label}`, () => cdp!.evaluate(`!![...document.querySelectorAll('[data-review-thread="${id}"] button')].find(el => el.textContent.trim() === ${JSON.stringify(label)} && !el.disabled)`));
    await cdp!.evaluate(`[...document.querySelectorAll('[data-review-thread="${id}"] button')].find(el => el.textContent.trim() === ${JSON.stringify(label)} && !el.disabled).click()`);
  };

  await text('Answer review demo');
  await click('[aria-label="Review answer"]');
  // A closed session that was never linked is found through its workspace folder.
  await clickText('Review latest answer');
  await text('# Review fixture answer');
  await addComment(2, 'Explain why this approach is safer.');
  await addComment(3, 'Name the rollback owner.');
  await type('[aria-label="General feedback"]', 'Use simple words.');
  await clickText('Save draft');
  await until('saved note', () => cdp!.evaluate(`!document.body.innerText.includes('Unsaved changes')`));
  await click('[aria-label="Close review"]');
  await click('[aria-label="Review answer"]');
  await text('2 line comments');
  assert.equal(await cdp.evaluate(`document.querySelector('[aria-label="General feedback"]').value`), 'Use simple words.');
  await cdp.evaluate(`(() => {
    const original = window.fetch;
    window.fetch = (input, init) => {
      if (init?.method === 'POST' && String(input).endsWith('/reviews')) {
        window.fetch = original;
        return Promise.resolve(new Response(JSON.stringify({ error: 'No recorded AI answer is available yet. Finish a turn, then try again.' }),
          { status: 409, headers: { 'Content-Type': 'application/json' } }));
      }
      return original(input, init);
    };
  })()`);
  await clickText('Review latest answer');
  await text('No recorded AI answer is available yet.');
  assert.equal(await cdp.evaluate(`document.body.innerText.includes('Reload saved review')`), false);
  await clickText('Ask AI to reply (2)');
  await text('AI is replying to comments...');
  await text('AI discussion 1, point 1: Here is the explanation.');
  await text('AI discussion 1, point 2: Here is the explanation.');
  assert.equal(await cdp.evaluate(`document.querySelector('[aria-label="Revision"]').options.length`), 1);
  assert.equal(await cdp.evaluate(`Array.from(document.querySelectorAll('[aria-label="Answer with line comments"] .group > span')).map(el => el.textContent).join('\\n')`), answer);
  const threads = await cdp.evaluate<string[]>(`[...document.querySelectorAll('[data-review-thread]')].map(el => el.dataset.reviewThread)`);
  assert.equal(threads.length, 2);
  assert.equal(await cdp.evaluate(`document.querySelector('[data-review-thread="${threads[0]}"]').innerText.includes('Edit')`), false);
  await clickThread(threads[0], 'Resolve');
  await text('1 open');
  await clickThread(threads[1], 'Resolve');
  await text('0 open');
  await clickThread(threads[1], 'Reopen');
  await text('1 open');
  await type('[aria-label="General feedback"]', '\nPreserve the answer.');
  await clickThread(threads[1], 'Reply');
  await type('[aria-label="Comment for line 3"]', 'Can you explain the owner responsibility?');
  await clickText('Add reply');
  await until('follow-up saved', () => cdp!.evaluate(`!document.querySelector('[aria-label="Comment for line 3"]')`));
  assert.match(await cdp.evaluate<string>(`document.querySelector('[aria-label="General feedback"]').value`), /Preserve the answer/);
  await clickText('Ask AI to reply (1)');
  await text('AI discussion 2, point 1: Here is the explanation.');
  assert.equal(await cdp.evaluate(`document.querySelector('[data-review-thread="${threads[0]}"]').innerText.includes('AI discussion 2')`), false);
  assert.equal(await cdp.evaluate(`document.querySelector('[data-review-thread="${threads[1]}"]').innerText.includes('AI discussion 1, point 2')`), true);
  assert.equal(await cdp.evaluate(`document.querySelector('[aria-label="Revision"]').options.length`), 1);
  await click('[aria-label="Close review"]');
  await click('[aria-label="Review answer"]');
  await text('AI discussion 2, point 1: Here is the explanation.');
  await text('Can you explain the owner responsibility?');
  await clickText('Ask for revision');
  await text('AI is revising the answer...');
  await text('# Second answer');
  await cdp.evaluate(`(() => { const el = document.querySelector('[aria-label="Revision"]'); el.value = el.options[0].value; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await text('Name the rollback owner.');
  assert.equal(await cdp.evaluate(`document.querySelector('[aria-label="General feedback"]').disabled`), true);
  await cdp.evaluate(`(() => { const el = document.querySelector('[aria-label="Revision"]'); el.value = el.options[el.options.length - 1].value; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await addComment(2, 'What if rollback fails?');
  await clickText('Ask for revision');
  await text('# Third answer');
  await cdp.evaluate(`(() => { const original = URL.createObjectURL; URL.createObjectURL = (blob) => { blob.text().then(text => { window.reviewMarkdown = text; }); return original(blob); }; })()`);
  await clickText('Markdown');
  await until('Markdown exported', () => cdp!.evaluate(`!!window.reviewMarkdown`));
  const markdown = await cdp.evaluate<string>('window.reviewMarkdown');
  for (const value of ['## Revision 1', '## Revision 2', '## Revision 3', 'Explain why this approach is safer.', 'Name the rollback owner.', 'What if rollback fails?', 'Use simple words.', 'AI discussion 1, point 1', 'AI discussion 2, point 1', 'Can you explain the owner responsibility?', '(Resolved)', '**AI**', '**You**']) {
    assert.ok(markdown.includes(value), `Export includes ${value}`);
  }
  await stop(server);
  await startServer(port);
  await cdp.send('Page.reload');
  await text('Answer review demo');
  await click('[aria-label="Review answer"]');
  await text('# Third answer');
  assert.equal(await cdp.evaluate(`document.querySelector('[aria-label="Revision"]').options.length`), 3);
  await cdp.evaluate(`(() => { const el = document.querySelector('[aria-label="Revision"]'); el.value = el.options[0].value; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await text('AI discussion 2, point 1: Here is the explanation.');
  assert.equal(await cdp.evaluate(`!![...document.querySelectorAll('[data-review-thread] button')].find(el => ['Reply', 'Resolve', 'Reopen'].includes(el.textContent.trim()))`), false);
  const db = new Database(env.CLI_MANAGER_DB_PATH, { readonly: true });
  assert.equal((db.prepare('SELECT copilot_session_id FROM sessions WHERE id = ?').get(session.id) as { copilot_session_id: string }).copilot_session_id, copilotId);
  db.close();
  assert.equal(fs.readFileSync(eventPath, 'utf8'), sourceLog);
  const prompts = fs.readFileSync(path.join(root, 'prompts'), 'utf8');
  assert.ok(prompts.includes('Name the rollback owner.'));
  assert.ok(prompts.includes('What if rollback fails?'));
  console.log('\nPASS  browser review workflow: inline AI replies, follow-ups, resolve/reopen, unchanged answer, saved discussion history, optional revisions, Markdown export, restart persistence, and unchanged original session');

  await click('[aria-label="Close review"]');
  assert.equal(await cdp.evaluate(`document.querySelector('[aria-label="Review answer"]').textContent`), '');
  assert.equal(await cdp.evaluate(`!!document.querySelector('[aria-label="Open this chat in GitHub Copilot"]')`), false);
  const api = async <T>(url: string, value?: unknown, method = 'POST'): Promise<T> => {
    const response = await fetch(`http://127.0.0.1:${port}${url}`, {
      method, headers: { 'X-CLI-Manager-Capability': capability, 'Content-Type': 'application/json' },
      body: value === undefined ? undefined : JSON.stringify(value),
    });
    const body = await response.json();
    assert.ok(response.ok, `${method} ${url}: ${JSON.stringify(body)}`);
    return body as T;
  };
  await cdp.evaluate('window.confirm = () => true');
  const importedContent = '# Browser design\nKeep approval explicit.\nPreserve the review discussion.';
  const importedFile = path.join(root, 'browser-design.md');
  fs.writeFileSync(importedFile, importedContent);
  await click('[aria-label="New Markdown document"]');
  await text('Add Markdown document');
  const documentTree = await cdp.send('DOM.getDocument');
  const fileInput = await cdp.send('DOM.querySelector', { nodeId: documentTree.root.nodeId, selector: '[aria-label="Import Markdown file"]' });
  await cdp.send('DOM.setFileInputFiles', { nodeId: fileInput.nodeId, files: [importedFile] });
  await until('Markdown imported into form', () => cdp!.evaluate(`document.querySelector('[aria-label="Markdown content"]').value === ${JSON.stringify(importedContent)}`));
  await clickText('Add to map');
  await text('Markdown document');
  await until('document saved', () => cdp!.evaluate(`!![...document.querySelectorAll('button')].find(el => el.textContent.trim() === 'Review document' && !el.disabled)`));
  await click('[aria-label="Close Markdown document"]');
  type NodeSession = { id: string; kind: string };
  const records = await api<NodeSession[]>('/api/sessions', undefined, 'GET');
  const documentId = records.find((item) => item.kind === 'document')!.id;
  assert.ok(documentId);
  await selector(`[data-document-node="${documentId}"]`);
  assert.equal(await cdp.evaluate(`!!document.querySelector('[data-document-node="${documentId}"] [aria-label="Markdown document"]')`), true);
  assert.equal(await cdp.evaluate(`!!document.querySelector('[data-document-node="${documentId}"] [aria-label*="Copilot"]')`), false);
  const forbidden = await fetch(`http://127.0.0.1:${port}/api/sessions/${documentId}/terminal`, {
    method: 'POST', headers: { 'X-CLI-Manager-Capability': capability },
  });
  assert.equal(forbidden.status, 409);
  await api(`/api/sessions/${session.id}`, { position_x: 70, position_y: 120 }, 'PATCH');
  await api(`/api/sessions/${documentId}`, { position_x: 620, position_y: 280 }, 'PATCH');
  await click('.react-flow__controls-fitview');
  await sleep(500);
  const handles = await cdp.evaluate<{ x: number; y: number }[]>(`[
    '.react-flow__node[data-id="${session.id}"] .react-flow__handle.source',
    '.react-flow__node[data-id="${documentId}"] .react-flow__handle.target'
  ].map(selector => { const box = document.querySelector(selector).getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...handles[0] });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...handles[0] });
  for (let step = 1; step <= 12; step++) {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved', button: 'left', buttons: 1,
      x: handles[0].x + (handles[1].x - handles[0].x) * step / 12,
      y: handles[0].y + (handles[1].y - handles[0].y) * step / 12,
    });
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...handles[1] });
  await until('session-to-document graph connection saved', async () => {
    const links = await api<Array<{ source_session_id: string; target_session_id: string }>>('/api/context-links', undefined, 'GET');
    return links.some((link) => link.source_session_id === session.id && link.target_session_id === documentId);
  });
  const savedStore = new Database(env.COPILOT_SESSION_STORE_PATH);
  savedStore.prepare('UPDATE turns SET assistant_response = ? WHERE session_id = ?').run(answer, copilotId);
  savedStore.close();
  const blocked = await api<{ session: { id: string } }>('/api/documents', { name: 'Blocked context', content: 'BLOCKED_DESIGN_MARKER' });
  await api('/api/documents', { name: 'Unlinked context', content: 'UNLINKED_DESIGN_MARKER' });
  await api('/api/context-links', { sourceSessionId: blocked.session.id, targetSessionId: documentId, linkType: 'full_history' });
  await api('/api/context-links', { sourceSessionId: blocked.session.id, targetSessionId: documentId, linkType: 'boundary' });
  await api('/api/context-links', { sourceSessionId: documentId, targetSessionId: session.id, linkType: 'full_history' });
  const summarySource = await api<{ session: { id: string } }>('/api/documents', {
    name: 'Preview-only source', content: '# Shared preview\n' + 'x'.repeat(2100) + 'PRIVATE_TAIL_MARKER',
  });
  await api('/api/context-links', { sourceSessionId: summarySource.session.id, targetSessionId: session.id, linkType: 'summary' });
  await api('/api/context-links', {
    sourceSessionId: summarySource.session.id, targetSessionId: session.id, linkType: 'custom',
    customDefinition: { name: 'Design hints', definition: 'Use only the shared preview as design context.' },
  });
  const agentContext = await fetch(`http://127.0.0.1:${port}/api/agent/context`, { headers: { 'X-CLI-Manager-Token': sessionToken } });
  assert.equal(agentContext.status, 200);
  const shared = JSON.stringify(await agentContext.json());
  assert.ok(shared.includes('Keep approval explicit.'));
  assert.ok(shared.includes('# Shared preview'));
  assert.ok(!shared.includes('PRIVATE_TAIL_MARKER'));
  const deniedDocument = await fetch(`http://127.0.0.1:${port}/api/documents/${blocked.session.id}`, { headers: { 'X-CLI-Manager-Token': sessionToken } });
  assert.equal(deniedDocument.status, 401, 'agent tokens cannot bypass graph access through document management');
  await click(`.react-flow__node[data-id="${session.id}"]`);
  await text('Markdown document - version 0');
  await cdp.evaluate(`[...document.querySelectorAll('summary')].find(el => el.textContent === 'Markdown document - version 0').click()`);
  assert.equal(await cdp.evaluate(`document.querySelector('details[open] pre').textContent`), importedContent);

  await click(`[data-document-node="${documentId}"] [aria-label="Review document"]`);
  await clickText('Review current document');
  await text('# Browser design');
  const offset = fs.readFileSync(path.join(root, 'prompts'), 'utf8').length;
  await clickText('Ask AI to review document');
  await text('AI discussion 3, point 1: Here is the explanation.');
  const documentPrompt = fs.readFileSync(path.join(root, 'prompts'), 'utf8').slice(offset);
  assert.ok(documentPrompt.includes('Discuss the proposed approach.'));
  assert.ok(documentPrompt.includes('Review fixture answer'));
  assert.ok(documentPrompt.includes(session.id));
  assert.ok(!documentPrompt.includes('BLOCKED_DESIGN_MARKER'));
  assert.ok(!documentPrompt.includes('UNLINKED_DESIGN_MARKER'));
  await cdp.evaluate(`(() => {
    const original = window.fetch;
    window.fetch = (input, init) => {
      if (init?.method === 'POST' && String(input).endsWith('/file')) {
        const body = JSON.parse(init.body);
        window.fetch = original;
        if (body.open) return original(input, { ...init, body: JSON.stringify({ ...body, open: false }) });
      }
      return original(input, init);
    };
  })()`);
  await clickText('Open in editor');
  await text('review.md');
  type SavedReview = { id: string; rounds: Array<{ id: string; version: number; local_file: { path: string } | null; comments: Array<{ id: string }> }> };
  const reviews = await api<Array<{ id: string }>>(`/api/sessions/${documentId}/reviews`, undefined, 'GET');
  let documentReview = await api<SavedReview>(`/api/sessions/${documentId}/reviews/${reviews[0].id}`, undefined, 'GET');
  const reviewFile = documentReview.rounds[0].local_file!.path;
  const commentId = documentReview.rounds[0].comments[0].id;
  const canonical = fs.readFileSync(reviewFile, 'utf8');
  const slot = new RegExp('(<!-- ag:[a-f0-9-]+:reply-' + commentId + ':start -->\\n)[\\s\\S]*?(\\n<!-- ag:[a-f0-9-]+:reply-' + commentId + ':end -->)');
  assert.ok(slot.test(canonical));
  fs.writeFileSync(reviewFile, canonical.replace(slot, '$1Which decision should I make first?$2'));
  await sleep(900);
  assert.equal(fs.readFileSync(path.join(root, 'discussion-calls'), 'utf8'), '3', 'file saving does not run AI');
  await clickText('Reload from file');
  await text('Which decision should I make first?');
  await clickText('Ask AI to reply (1)');
  await text('AI discussion 4, point 1: Here is the explanation.');
  assert.match(fs.readFileSync(reviewFile, 'utf8'), /AI discussion 4/);
  await clickText('Ask for revision');
  await text('# Third answer');
  await clickText('Use revision as document');
  await until('revision explicitly applied to source document', async () => {
    const current = await api<{ document: { content: string } }>(`/api/documents/${documentId}`, undefined, 'GET');
    return current.document.content.startsWith('# Third answer');
  });
  await click('[aria-label="Close review"]');
  await click(`[data-document-node="${documentId}"] [aria-label="Edit Markdown document"]`);
  await text('Markdown document');
  await until('applied revision visible in document editor', () => cdp!.evaluate(`document.querySelector('[aria-label="Markdown content"]')?.value.startsWith('# Third answer')`));
  await api(`/api/documents/${documentId}/file`, {});
  await click('[aria-label="Close Markdown document"]');
  await click(`[data-document-node="${documentId}"] [aria-label="Edit Markdown document"]`);
  await text('document.md');
  const linked = await api<{ document: { local_file: { path: string } } }>(`/api/documents/${documentId}`, undefined, 'GET');
  fs.writeFileSync(linked.document.local_file.path, '# Locally edited design\nKeep the complete discussion.');
  await clickText('Reload from file');
  await until('local design source reloaded', () => cdp!.evaluate(`document.querySelector('[aria-label="Markdown content"]').value.includes('Locally edited design')`));
  assert.equal(fs.readFileSync(importedFile, 'utf8'), importedContent, 'the imported original is untouched');
  await click('[aria-label="Close Markdown document"]');
  await cdp.evaluate(`(() => {
    const original = window.fetch;
    window.fetch = (input, init) => {
      if ((!init?.method || init.method === 'GET') && String(input) === '/api/documents/${documentId}') {
        window.fetch = original;
        return Promise.resolve(new Response(JSON.stringify({ error: 'Document temporarily unavailable' }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }));
      }
      return original(input, init);
    };
  })()`);
  await click(`[data-document-node="${documentId}"] [aria-label="Edit Markdown document"]`);
  await text('Document temporarily unavailable');
  assert.equal(await cdp.evaluate(`!!document.querySelector('[aria-label="Markdown content"]')`), false, 'failed loading cannot masquerade as an editable empty document');
  await clickText('Reload saved document');
  await until('document load failure recovers', () => cdp!.evaluate(`document.querySelector('[aria-label="Markdown content"]')?.value.includes('Locally edited design')`));
  await click('[aria-label="Close Markdown document"]');
  await cdp.evaluate(`(() => {
    const original = window.fetch;
    window.fetch = (input, init) => {
      if (String(input) === '/api/sessions/${documentId}/linked-context') {
        window.fetch = original;
        return Promise.resolve(new Response(JSON.stringify({ error: 'Relationship context temporarily unavailable' }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }));
      }
      return original(input, init);
    };
  })()`);
  await click(`[data-document-node="${documentId}"] [aria-label="Edit Markdown document"]`);
  await text('Incoming context could not be loaded: Relationship context temporarily unavailable');
  assert.ok(await cdp.evaluate(`document.querySelector('[aria-label="Markdown content"]').value.includes('Locally edited design')`));
  await click('[aria-label="Close Markdown document"]');
  await stop(server);
  await startServer(port);
  await cdp.send('Page.reload');
  await selector(`[data-document-node="${documentId}"]`);
  await click(`[data-document-node="${documentId}"] [aria-label="Review document"]`);
  await text('# Third answer');
  documentReview = await api<SavedReview>(`/api/sessions/${documentId}/reviews/${reviews[0].id}`, undefined, 'GET');
  assert.equal(documentReview.rounds.length, 2);
  assert.equal(documentReview.rounds[0].local_file!.path, reviewFile);
  await text('The document has changed since this review.');
  console.log('\nPASS  browser Markdown workflow: imported graph node, document icon, drag-to-connect, permitted relationship context, blocked/unlinked exclusion, general AI review, local follow-ups, reply write-back, explicit revision apply, local source reload, unchanged original import, and restart persistence');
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
