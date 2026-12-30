import './copilot-installed';
import fs from 'fs';
import os from 'os';
import path from 'path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-nudge-'));
process.env.CLI_MANAGER_DB_PATH = path.join(TMP, 'test.db');
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(TMP, 'workspaces');
process.env.CLI_MANAGER_NUDGE_DELAY_SECONDS = '1';
process.env.CLI_MANAGER_NUDGE_TICK_SECONDS = '3600';

const { closeDb } = require('../src/db/db');
const { createSession, getSession, markSessionTerminalObserved, markSessionTerminalStarted } = require('../src/nodes/sessions/sessions');
const { createChannel, initMessaging, nudgeIdleTerminals, readInbox, sendMessage, stopMessaging, wakeBlocker } = require('../src/teamwork/messaging');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const typed: Array<{ id: string; text: string }> = [];
  let answer: 'typed' | 'not-idle' = 'not-idle';
  initMessaging({
    onChange: () => {},
    onSessionChanged: () => {},
    findCopilotSession: () => null,
    bindCopilotSession: () => {},
    nudgeTerminal: async (session: { id: string }, text: string) => {
      typed.push({ id: session.id, text });
      return answer;
    },
  });

  const alpha = createSession('Alpha', 0, 0);
  const beta = createSession('Beta', 300, 0);
  createChannel({ sourceSessionId: alpha.id, targetSessionId: beta.id });
  const open = markSessionTerminalStarted(beta.id, undefined, { windowId: 77 });

  sendMessage({ fromSessionId: alpha.id, to: beta.id, body: 'Please check the build' });
  nudgeIdleTerminals();
  await sleep(50);
  check('no reminder before the delay', typed.length === 0);

  await sleep(1100);
  markSessionTerminalObserved(beta.id, open.terminal_launch_generation, 'waiting');
  check('the session explains it will be reminded', /types a reminder/.test(wakeBlocker(getSession(beta.id)) ?? ''));
  nudgeIdleTerminals();
  await sleep(50);
  check('an idle terminal is reminded after the delay', typed.length === 1 && typed[0].id === beta.id);
  check('the reminder names the sender and the inbox',
    /new message from "Alpha"/.test(typed[0]?.text ?? '') && typed[0]?.text.includes('GET /api/agent/messages') && !typed[0]?.text.includes('\n'));

  nudgeIdleTerminals();
  await sleep(50);
  check('a busy terminal (draft or dialog) is tried again later', typed.length === 2);

  answer = 'typed';
  nudgeIdleTerminals();
  await sleep(50);
  check('typed once', typed.length === 3);
  nudgeIdleTerminals();
  await sleep(50);
  check('the same messages are not reminded again', typed.length === 3);

  sendMessage({ fromSessionId: alpha.id, to: beta.id, body: 'One more thing' });
  await sleep(1100);
  nudgeIdleTerminals();
  await sleep(50);
  check('new messages wait for the per-session gap', typed.length === 3);

  readInbox(beta.id);
  const gamma = createSession('Gamma', 600, 0);
  createChannel({ sourceSessionId: alpha.id, targetSessionId: gamma.id });
  sendMessage({ fromSessionId: alpha.id, to: gamma.id, body: 'Hello' });
  await sleep(1100);
  nudgeIdleTerminals();
  await sleep(50);
  check('a session with no open terminal is not reminded', typed.length === 3);

  // Claude's input box cannot be read safely, so nothing is typed into it or promised.
  const delta = createSession({ name: 'Delta', cli: 'claude' });
  createChannel({ sourceSessionId: alpha.id, targetSessionId: delta.id });
  markSessionTerminalObserved(delta.id, markSessionTerminalStarted(delta.id, undefined, { windowId: 78 }).terminal_launch_generation, 'waiting');
  sendMessage({ fromSessionId: alpha.id, to: delta.id, body: 'Hello' });
  await sleep(1100);
  nudgeIdleTerminals();
  await sleep(50);
  check('a Claude terminal is not typed into', typed.length === 3);
  check('and the session says when it reads the message', /checks its inbox or after you close it/.test(wakeBlocker(getSession(delta.id)) ?? ''));

  stopMessaging();
  closeDb();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${total - failed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
