/**
 * Claude transcripts read while they grow: appended, half-written and replaced
 * files, interrupted turns, background work and fork cutoffs. Every transcript
 * here is invented.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-transcript-'));
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'test.db');
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(root, 'workspaces');
process.env.CLAUDE_CONFIG_DIR = path.join(root, 'claude');
process.env.COPILOT_HOME = path.join(root, 'copilot');

const { TranscriptTail, claudeTaskNotification } = require('../src/cli/claude-transcript') as typeof import('../src/cli/claude-transcript');
const { claudeHistoryStore, isClaudeTurnRunning, readClaudeProgress } = require('../src/cli/claude-history') as typeof import('../src/cli/claude-history');
const { getCopilotSessionMaxTurnIndex } = require('../src/cli/copilot-store') as typeof import('../src/cli/copilot-store');

const folder = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', '-tmp-ws');
fs.mkdirSync(folder, { recursive: true });

let made = 0;
function conversation() {
  const id = `11111111-2222-4333-8444-${String(made++).padStart(12, '0')}`;
  const file = path.join(folder, `${id}.jsonl`);
  return { id, file, add: (...entries: unknown[]) => fs.appendFileSync(file, entries.map((entry) => `${JSON.stringify(entry)}\n`).join('')) };
}
const at = '2026-01-01T00:00:00.000Z';
const user = (content: unknown, extra = {}) => ({ type: 'user', uuid: `u${made++}`, timestamp: at, message: { role: 'user', content }, ...extra });
const assistant = (id: string, block: unknown, stop_reason: string | null = 'end_turn') => (
  { type: 'assistant', uuid: `a${made++}`, timestamp: at, message: { id, role: 'assistant', content: [block], stop_reason } });
const text = (value: string) => ({ type: 'text', text: value });
const turnsOf = (id: string) => (claudeHistoryStore(id)!.prepare('SELECT * FROM turns ORDER BY turn_index').all() as any[])
  .map((turn) => [turn.turn_index, turn.user_message, turn.assistant_response]);

const tests: Array<[string, () => void]> = [
  ['hands over only new lines, and waits for a half-written one', () => {
    const file = path.join(root, 'tail.jsonl');
    const tail = new TranscriptTail();
    let lines: string[] = [];
    let restarts = 0;
    const read = () => { lines = []; tail.read(file, (line) => lines.push(line), () => { restarts += 1; }); return lines; };
    assert.equal(tail.read(file, () => {}, () => {}), null, 'a missing file');
    fs.writeFileSync(file, '{"a":1}\n{"b":2}\n');
    assert.deepEqual(read(), ['{"a":1}', '{"b":2}']);
    assert.deepEqual(read(), []);

    // The break falls inside a two-byte character.
    const next = Buffer.from('{"c":"é"}');
    const middle = next.indexOf(0xc3) + 1;
    fs.appendFileSync(file, next.subarray(0, middle));
    assert.deepEqual(read(), []);
    assert.equal(tail.incomplete, true);
    fs.appendFileSync(file, next.subarray(middle));
    assert.deepEqual(read(), ['{"c":"é"}'], 'a whole last line counts before its line break');
    fs.appendFileSync(file, '\n{"d":4}\n');
    assert.deepEqual(read(), ['{"d":4}'], 'and is not read twice');
    assert.equal(restarts, 0);

    fs.writeFileSync(file, '{"e":5}\n');
    assert.deepEqual(read(), ['{"e":5}'], 'a shorter file starts over');
    fs.writeFileSync(file, '{"f":6}\n{"g":7}\n');
    assert.deepEqual(read(), ['{"f":6}', '{"g":7}'], 'so does a rewritten one that is longer');
    fs.writeFileSync(`${file}.new`, '{"f":6}\n{"g":7}\n{"h":8}\n');
    fs.renameSync(`${file}.new`, file);
    assert.equal(read().length, 3, 'and one put in its place');
    assert.equal(restarts, 3);
  }],

  ['reads lines longer than one chunk', () => {
    const file = path.join(root, 'long.jsonl');
    const long = JSON.stringify({ text: 'x'.repeat(3 << 20) });
    fs.writeFileSync(file, `${long}\n{"after":1}\n`);
    const sizes: number[] = [];
    new TranscriptTail().read(file, (line) => sizes.push(line.length), () => {});
    assert.deepEqual(sizes, [long.length, 11]);
  }],

  ['history follows a growing and a replaced transcript', () => {
    const { id, file, add } = conversation();
    add(user('First'), assistant('m1', text('One.')), user('Second'));
    assert.deepEqual(turnsOf(id), [[0, 'First', 'One.'], [1, 'Second', null]]);
    add(assistant('m2', text('Two,'), 'tool_use'), assistant('m2', text('three.')), user('Third'));
    assert.deepEqual(turnsOf(id), [[0, 'First', 'One.'], [1, 'Second', 'Two,\n\nthree.'], [2, 'Third', null]]);
    fs.writeFileSync(file, `${JSON.stringify(user('Other'))}\n`);
    assert.deepEqual(turnsOf(id), [[0, 'Other', null]]);
  }],

  ['a fork cutoff keeps pointing at the same turn while the conversation goes on', () => {
    const { id, add } = conversation();
    add(user('First'), assistant('m1', text('One.')));
    const cutoff = getCopilotSessionMaxTurnIndex(id);
    assert.equal(cutoff, 0);
    add(
      user('<task-notification>\n<tool-use-id>toolu_1</tool-use-id>\n<status>completed</status>\n<summary>Done</summary>\n</task-notification>'),
      assistant('m2', text('The background work is done.')),
    );
    assert.deepEqual(turnsOf(id).filter(([index]) => index <= cutoff!), [[0, 'First', 'One.']]);
    assert.deepEqual(turnsOf(id)[1], [1, null, 'The background work is done.'], 'nobody typed the notification');
  }],

  ['an interrupted turn is over', () => {
    const tool = { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'sleep 60' } };
    const result = { type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: 'Stopped' };
    const one = conversation();
    one.add(user('Go'), assistant('m1', tool, 'tool_use'));
    assert.equal(isClaudeTurnRunning(one.id), true);
    one.add(user([result, text('[Request interrupted by user for tool use]')]));
    assert.equal(isClaudeTurnRunning(one.id), false, 'the result and the interruption in one entry');
    const two = conversation();
    two.add(user('Go'), assistant('m1', tool, 'tool_use'), user([result]), user([text('[Request interrupted by user]')]));
    assert.equal(isClaudeTurnRunning(two.id), false);
    two.add(user('Again'));
    assert.equal(isClaudeTurnRunning(two.id), true);
  }],

  ['a turn waiting on a working sub-agent is not stale', () => {
    const { id, file, add } = conversation();
    add(user('Go'), assistant('m1', { type: 'tool_use', id: 'toolu_1', name: 'Agent', input: {} }, 'tool_use'));
    const old = new Date(Date.now() - 20 * 60_000);
    fs.utimesSync(file, old, old);
    assert.equal(isClaudeTurnRunning(id), false);
    fs.mkdirSync(path.join(folder, id, 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(folder, id, 'subagents', 'agent-a1.jsonl'), '{}\n');
    assert.equal(isClaudeTurnRunning(id), true);
  }],

  ['progress holds the newest finished answer and never thinking', () => {
    const { id, add } = conversation();
    add(user('Why?'), assistant('m1', { type: 'thinking', thinking: 'SECRET-THOUGHT' }), assistant('m1', text('Because.')));
    const done = readClaudeProgress(id)!;
    assert.deepEqual(done.answer, { content: 'Because.', question: 'Why?', latest: true });
    assert.equal(done.working, false);
    assert.ok(!JSON.stringify(done).includes('SECRET-THOUGHT'));
    add(user('And now?'), assistant('m2', text('Let me look.'), 'tool_use'));
    const next = readClaudeProgress(id)!;
    assert.deepEqual(next.messages.map((message) => message.content), ['And now?', 'Let me look.']);
    assert.equal(next.answer!.latest, false);
    add({ ...assistant('m3', text('API Error: 500')), isApiErrorMessage: true });
    assert.equal(readClaudeProgress(id)!.answer!.content, 'Because.', 'an API error is not an answer');
  }],

  ['reads a notification around a result with tags of its own', () => {
    const note = claudeTaskNotification('<task-notification>\n<tool-use-id>toolu_9</tool-use-id>\n<status>failed</status>\n<summary>Broke</summary>\n<result>a <status>completed</status> </result> b</result>\n</task-notification>')!;
    assert.deepEqual(note, { toolCallId: 'toolu_9', failed: true, summary: 'Broke', result: 'a <status>completed</status> </result> b' });
    assert.equal(claudeTaskNotification('Hello'), null);
  }],
];

try {
  for (const [name, run] of tests) { run(); console.log(`  PASS  ${name}`); }
  console.log('claude-transcript tests passed');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
