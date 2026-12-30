import './copilot-installed';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { randomUUID } from 'crypto';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-chat-'));
process.env.CLI_MANAGER_DB_PATH = path.join(TMP, 'test.db');
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(TMP, 'workspaces');
process.env.CLI_MANAGER_SESSION_STATE_DIR = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-chat-state-')));
process.env.CLI_MANAGER_NUDGE_TICK_SECONDS = '3600';

const { closeDb, getDb } = require('../src/db/db');
const { createSession, getSession, updateSession } = require('../src/nodes/sessions/sessions');
const {
  cancelSessionDelivery, chatBlocker, createChannel, initMessaging, latestChatTurn, sendMessage,
  startChatTurn, stopMessaging, validChatPrompt, wakeBlocker,
} = require('../src/teamwork/messaging');
const { readChatMessages } = require('../src/cli/conversation-timeline');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function throws(run: () => void): { message: string; status?: number } | null {
  try { run(); return null; } catch (error: any) { return { message: error.message, status: error.status }; }
}

interface Run { sessionId: string; args: string[]; signal: AbortSignal; finish: (output: string) => void }

async function main() {
  const runs: Run[] = [];
  initMessaging({
    onChange: () => {},
    onSessionChanged: () => {},
    findCopilotSession: () => null,
    bindCopilotSession: () => {},
    executor: (execution: { sessionId: string; args: string[]; signal: AbortSignal }) => new Promise<string>((resolve, reject) => {
      runs.push({ ...execution, finish: resolve });
      execution.signal.addEventListener('abort', () => reject(new Error('aborted')));
    }),
  });

  const alpha = createSession('Alpha', 0, 0);
  const beta = createSession('Beta', 300, 0);
  updateSession(beta.id, { permission_mode: 'workspace_tools_network' });
  createChannel({ sourceSessionId: alpha.id, targetSessionId: beta.id });

  check('an idle session can chat in the background', chatBlocker(getSession(beta.id)) === null);
  check('an empty prompt is refused', /Write a prompt/.test(throws(() => validChatPrompt('   '))?.message ?? ''));
  check('a huge prompt is refused with 413', throws(() => validChatPrompt('x'.repeat(20_001)))?.status === 413);

  const prompt = 'Summarize the build\nand list failures';
  const turn = startChatTurn(getSession(beta.id), `  ${prompt}  `);
  await sleep(20);
  check('the turn is saved as a chat turn with its prompt', turn.kind === 'chat' && turn.prompt === prompt
    && latestChatTurn(beta.id)?.id === turn.id);
  const args = runs[0]?.args ?? [];
  check('Copilot gets the prompt verbatim in the session conversation',
    runs.length === 1 && args[args.indexOf('-p') + 1] === prompt && args.some((arg) => arg.startsWith('--session-id=')));
  check('the session shows as running', getSession(beta.id).status === 'running');
  check('a second prompt waits for the first', chatBlocker(getSession(beta.id)) === 'Still answering your last prompt.'
    && throws(() => startChatTurn(getSession(beta.id), 'again'))?.status === 409);

  sendMessage({ fromSessionId: alpha.id, to: beta.id, body: 'Ping from Alpha' });
  await sleep(50);
  check('messages wait while it answers a chat prompt', runs.length === 1
    && /Answering your chat prompt/.test(wakeBlocker(getSession(beta.id)) ?? ''));

  runs[0].finish('Done');
  for (let i = 0; i < 50 && runs.length < 2; i++) await sleep(20);
  check('the finished turn is saved', latestChatTurn(beta.id)?.status === 'completed');
  check('queued messages are delivered after the chat turn',
    runs.length === 2 && (runs[1].args[runs[1].args.indexOf('-p') + 1] ?? '').startsWith('[AI Space messages]'));
  const messagesDelivery = getDb().prepare("SELECT kind FROM message_deliveries WHERE session_id = ? ORDER BY started_at DESC LIMIT 1").get(beta.id);
  check('message deliveries keep their own kind', messagesDelivery?.kind === 'messages');
  check('chat waits while messages are read', /Reading its messages/.test(chatBlocker(getSession(beta.id)) ?? ''));
  runs[1].finish('Read');
  for (let i = 0; i < 50 && getSession(beta.id).status !== 'idle'; i++) await sleep(20);

  startChatTurn(getSession(beta.id), 'Long task');
  await sleep(20);
  check('Stop cancels a running chat turn', cancelSessionDelivery(beta.id, 'Stopped by you.')
    && latestChatTurn(beta.id)?.status === 'cancelled' && runs[2]?.signal.aborted === true);

  updateSession(alpha.id, { permission_mode: 'ask' });
  check('"Confirm sensitive actions" sessions cannot run in the background',
    /Confirm sensitive actions/.test(chatBlocker(getSession(alpha.id)) ?? ''));

  const id = randomUUID();
  const dir = path.join(process.env.CLI_MANAGER_SESSION_STATE_DIR!, id);
  fs.mkdirSync(dir, { recursive: true });
  const event = (type: string, content: string, at: string) => JSON.stringify({ id: randomUUID(), type, timestamp: at, data: { content } });
  fs.writeFileSync(path.join(dir, 'events.jsonl'), [
    event('user.message', 'Hello there', '2026-12-18T10:00:00Z'),
    event('assistant.message', '', '2026-12-18T10:00:01Z'),
    event('assistant.message', 'Hi! **Ready.**', '2026-12-18T10:00:02Z'),
  ].join('\n') + '\n');
  const chat = await readChatMessages(id);
  check('the chat reads the conversation oldest first and skips empty steps',
    chat.status === 'available' && !chat.earlier && chat.messages.length === 2
    && chat.messages[0].role === 'user' && chat.messages[0].content === 'Hello there'
    && chat.messages[1].role === 'assistant' && chat.messages[1].content === 'Hi! **Ready.**');
  const missing = await readChatMessages(randomUUID());
  check('a conversation with no log has no messages', missing.messages.length === 0);

  stopMessaging();
  closeDb();
  console.log(`\n${total - failed}/${total} session chat checks passed`);
  if (failed) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
