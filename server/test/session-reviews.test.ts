import './copilot-installed';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import Database from 'better-sqlite3';
import type { Review, ReviewExecutor, ReviewRound } from '../src/reviews/session-reviews';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clicp-review-test-')));
const stateDir = path.join(root, 'session-state');
const copilotId = randomUUID();
fs.mkdirSync(path.join(stateDir, copilotId), { recursive: true });
process.env.HOME = root;
process.env.COPILOT_HOME = path.join(root, '.copilot');
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'app.db');
process.env.COPILOT_SESSION_STORE_PATH = path.join(root, 'copilot.db');
process.env.CLI_MANAGER_SESSION_STATE_DIR = stateDir;
const store = new Database(process.env.COPILOT_SESSION_STORE_PATH);
store.exec(`
  CREATE TABLE sessions (id TEXT PRIMARY KEY);
  CREATE TABLE turns (session_id TEXT, turn_index INTEGER, user_message TEXT, assistant_response TEXT, timestamp TEXT);
`);
store.prepare('INSERT INTO sessions VALUES (?)').run(copilotId);
store.prepare('INSERT INTO turns VALUES (?, 0, ?, ?, ?)')
  .run(copilotId, 'Explain the approach', '# Initial answer\nUse the first approach.\nKeep the old behavior.', '2026-11-17T10:00:00Z');

const { getDb, closeDb } = require('../src/db/db');
const { createSession } = require('../src/nodes/sessions/sessions');
const {
  createReview, getReview, saveReviewDraft, startReviewIteration, recoverSessionReviews,
  reviewMarkdown, executeReview, sessionReviewsRouter, startReviewReplies, updateReviewThread, cancelSessionReviews,
} = require('../src/reviews/session-reviews') as typeof import('../src/reviews/session-reviews');
const session = createSession('Review fixture');
const other = createSession('Unrelated fixture');
getDb().prepare('UPDATE sessions SET copilot_session_id = ?, status = ? WHERE id = ?')
  .run(copilotId, 'running', session.id);
const originalSession = getDb().prepare('SELECT * FROM sessions WHERE id = ?').get(session.id);
const eventPath = path.join(stateDir, copilotId, 'events.jsonl');
fs.writeFileSync(eventPath, '');

let count = 0;
const draft = (round: ReviewRound, text = 'Why this approach?') => ({
  version: round.version,
  comments: [{ id: randomUUID(), line: 2, text }],
  note: 'Keep the explanation short.',
});
async function check(name: string, run: () => void | Promise<void>) {
  await run();
  console.log(`  PASS  ${name}`);
  count++;
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function finished(id: string): Promise<Review> {
  for (let i = 0; i < 100; i++) {
    const review = getReview(session.id, id);
    if (review.rounds.every((round) => round.state !== 'running')) return review;
    await wait(20);
  }
  throw new Error('Review did not finish');
}

async function main() {
  let review = await createReview(session.id);
  await check('captures saved output exactly, allows a fresh review without overwriting earlier reviews, and scopes ownership', async () => {
    assert.equal(review.rounds[0].content, '# Initial answer\nUse the first approach.\nKeep the old behavior.');
    assert.equal(review.question, 'Explain the approach');
    assert.notEqual((await createReview(session.id)).id, review.id);
    assert.throws(() => getReview(other.id, review.id), /not found in this session/);
    await assert.rejects(() => createReview(other.id), /Start or link/);
    getDb().prepare("UPDATE sessions SET terminal_runtime_state = 'waiting' WHERE id = ?").run(other.id);
    await assert.rejects(() => createReview(other.id), /Copilot is still connecting/);
    getDb().prepare("UPDATE sessions SET terminal_runtime_state = 'inactive' WHERE id = ?").run(other.id);
  });
  await check('saves several anchored comments, rejects invalid lines and stale drafts, and survives reopening the database', () => {
    const original = review.rounds[0];
    const value = draft(original);
    value.comments.push({ id: randomUUID(), line: 3, text: 'Which behavior?' });
    review = saveReviewDraft(session.id, review.id, original.id, value);
    assert.equal(review.rounds[0].comments.length, 2);
    assert.throws(() => saveReviewDraft(session.id, review.id, original.id, value), /changed elsewhere/);
    assert.throws(() => saveReviewDraft(session.id, review.id, original.id, {
      ...draft(review.rounds[0]), comments: [{ id: 'outside', line: 40, text: 'Bad line' }],
    }), /valid line/);
    assert.throws(() => saveReviewDraft(session.id, review.id, original.id, {
      ...draft(review.rounds[0]), comments: [{ id: 'dup', line: 1, text: 'One' }, { id: 'dup', line: 2, text: 'Two' }],
    }), /unique ID/);
    const reopened = new Database(process.env.CLI_MANAGER_DB_PATH!, { readonly: true });
    const persisted = reopened.prepare('SELECT comments FROM session_review_rounds WHERE id = ?')
      .get(original.id) as { comments: string };
    assert.equal(JSON.parse(persisted.comments)[1].text, 'Which behavior?');
    reopened.close();
    review = getReview(session.id, review.id);
    assert.equal(review.rounds[0].comments[1].line, 3);
    assert.equal(review.rounds[0].note, 'Keep the explanation short.');
  });
  await check('AI replies to several inline threads, skips resolved points, and preserves the exact answer without a revision', async () => {
    let discussion = await createReview(session.id);
    const original = discussion.rounds[0];
    const comments = [
      { id: 'first', line: 2, text: 'Why this approach?' },
      { id: 'second', line: 3, text: 'Which behavior stays?' },
      { id: 'resolved', line: 1, text: 'Already clear.' },
    ];
    getDb().prepare('UPDATE session_review_rounds SET comments = ? WHERE id = ?').run(JSON.stringify(comments), original.id);
    discussion = getReview(session.id, discussion.id);
    assert.deepEqual(discussion.rounds[0].comments[0].replies, [], 'Legacy saved comments gain empty discussion history');
    discussion = updateReviewThread(session.id, discussion.id, original.id, 'resolved', {
      ...discussion.rounds[0], resolved: true, note: 'Keep my unsaved guidance.',
    }, 'resolve');
    let prompt = '';
    const started = startReviewReplies(session.id, discussion.id, original.id, discussion.rounds[0], async (value) => {
      prompt = value;
      return JSON.stringify({ replies: [
        { commentId: 'second', text: 'Existing behavior is kept.' },
        { commentId: 'first', text: 'It is easier to roll back.' },
      ] });
    });
    assert.equal(started.rounds[0].active_action, 'comments');
    assert.throws(() => updateReviewThread(session.id, discussion.id, original.id, 'first', {
      ...started.rounds[0], text: 'Too early',
    }, 'reply'), /already submitted/);
    discussion = await finished(discussion.id);
    const round = discussion.rounds[0];
    assert.equal(discussion.rounds.length, 1);
    assert.equal(round.content, original.content);
    assert.equal(round.active_action, null);
    assert.equal(round.state, 'draft');
    assert.equal(round.note, 'Keep my unsaved guidance.');
    assert.match(prompt, /Target comment IDs: \["first","second"\]/);
    assert.match(prompt, /do not rewrite the whole answer/);
    assert.deepEqual(round.comments.map((comment) => comment.replies?.map((reply) => reply.text)), [
      ['It is easier to roll back.'], ['Existing behavior is kept.'], [],
    ]);
    assert.equal(round.comments[0].replies?.[0].role, 'assistant');
    assert.throws(() => startReviewReplies(session.id, discussion.id, round.id, round, async () => ''), /needs an AI reply/);
    const reopened = new Database(process.env.CLI_MANAGER_DB_PATH!, { readonly: true });
    const stored = reopened.prepare('SELECT comments FROM session_review_rounds WHERE id = ?').get(round.id) as { comments: string };
    assert.deepEqual(JSON.parse(stored.comments), round.comments);
    reopened.close();
    assert.match(reviewMarkdown(discussion), /\*\*AI\*\*.*\n\nIt is easier to roll back/);
    assert.match(reviewMarkdown(discussion), /Line 1 \(Resolved\)/);
    assert.deepEqual(getDb().prepare('SELECT * FROM sessions WHERE id = ?').get(session.id), originalSession);
    assert.equal(fs.readFileSync(eventPath, 'utf8'), '');
  });
  await check('follow-ups reopen threads, retain AI history, reject forged replies and stale edits, and support another AI response', async () => {
    let discussion = await createReview(session.id);
    let round = discussion.rounds[0];
    startReviewReplies(session.id, discussion.id, round.id, {
      ...draft(round), comments: [{ id: 'thread', line: 2, text: 'How does rollback work?' }],
    }, async () => '{"replies":[{"commentId":"thread","text":"The release lead restores the previous version."}]}');
    discussion = await finished(discussion.id);
    round = discussion.rounds[0];
    const firstReply = round.comments[0].replies![0];
    discussion = saveReviewDraft(session.id, discussion.id, round.id, {
      ...round, comments: [{ ...round.comments[0], resolved: true, replies: [{ role: 'assistant', text: 'FORGED' }] }],
    });
    assert.deepEqual(discussion.rounds[0].comments[0].replies, [firstReply]);
    assert.equal(discussion.rounds[0].comments[0].resolved, false);
    round = discussion.rounds[0];
    assert.throws(() => saveReviewDraft(session.id, discussion.id, round.id, {
      ...round, comments: [{ ...round.comments[0], text: 'Rewrite history' }],
    }), /has replies/);
    discussion = updateReviewThread(session.id, discussion.id, round.id, 'thread', { ...round, resolved: true }, 'resolve');
    round = discussion.rounds[0];
    assert.equal(round.comments[0].resolved, true);
    discussion = updateReviewThread(session.id, discussion.id, round.id, 'thread', { ...round, resolved: false }, 'resolve');
    round = discussion.rounds[0];
    assert.equal(round.comments[0].resolved, false);
    discussion = updateReviewThread(session.id, discussion.id, round.id, 'thread', { ...round, resolved: true }, 'resolve');
    round = discussion.rounds[0];
    assert.throws(() => updateReviewThread(session.id, discussion.id, round.id, 'missing', {
      ...round, text: 'Lost point', note: 'Must not be saved',
    }, 'reply'), /Comment not found/);
    assert.equal(getReview(session.id, discussion.id).rounds[0].version, round.version);
    assert.throws(() => updateReviewThread(session.id, discussion.id, round.id, 'thread', { ...round, text: ' ' }, 'reply'), /reply needs/);
    discussion = updateReviewThread(session.id, discussion.id, round.id, 'thread', {
      ...round, text: 'And if restoring fails?', note: 'Preserve this unsaved note.',
    }, 'reply');
    assert.throws(() => updateReviewThread(session.id, discussion.id, round.id, 'thread', {
      ...round, text: 'Stale follow-up',
    }, 'reply'), /changed elsewhere/);
    round = discussion.rounds[0];
    assert.equal(round.comments[0].resolved, false);
    assert.equal(round.note, 'Preserve this unsaved note.');
    assert.equal(round.comments[0].replies![1].role, 'user');
    startReviewReplies(session.id, discussion.id, round.id, round, async (prompt) => {
      assert.match(prompt, /And if restoring fails/);
      assert.match(prompt, /The release lead restores the previous version/);
      return '{"replies":[{"commentId":"thread","text":"Stop the rollout and escalate to the release lead."}]}';
    });
    discussion = await finished(discussion.id);
    assert.equal(discussion.rounds.length, 1);
    assert.deepEqual(discussion.rounds[0].comments[0].replies?.map((reply) => reply.role), ['assistant', 'user', 'assistant']);
    assert.deepEqual(discussion.rounds[0].comments[0].replies![0], firstReply);
    assert.match(reviewMarkdown(discussion), /\*\*You\*\*.*\n\nAnd if restoring fails/);
  });
  await check('malformed, incomplete, duplicate, or mismatched AI replies fail atomically and cancelled discussions remain retryable', async () => {
    let discussion = await createReview(session.id);
    discussion = saveReviewDraft(session.id, discussion.id, discussion.rounds[0].id, {
      ...draft(discussion.rounds[0]),
      comments: [{ id: 'one', line: 2, text: 'First question' }, { id: 'two', line: 3, text: 'Second question' }],
    });
    for (const invalid of [
      'not JSON', '{"replies":null}', '{"replies":[{"commentId":"one","text":"Missing second"}]}',
      '{"replies":[{"commentId":"one","text":"Valid first"},{"commentId":"one","text":"Duplicate"}]}',
      '{"replies":[{"commentId":"one","text":"Valid first"},{"commentId":"unknown","text":"Wrong ID"}]}',
      '{"replies":[{"commentId":"one","text":"Valid first"},{"commentId":"two","text":" "}]}',
    ]) {
      const round = discussion.rounds[0];
      startReviewReplies(session.id, discussion.id, round.id, round, async () => invalid);
      discussion = await finished(discussion.id);
      assert.equal(discussion.rounds[0].state, 'failed');
      assert.equal(discussion.rounds[0].active_action, null);
      assert.match(discussion.rounds[0].error!, /No replies were applied/);
      assert.ok(discussion.rounds[0].comments.every((comment) => !comment.replies?.length));
      assert.equal(discussion.rounds.length, 1);
    }
    let round = discussion.rounds[0];
    startReviewReplies(session.id, discussion.id, round.id, round, (_prompt, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('Discussion cancelled')), { once: true });
    }));
    cancelSessionReviews(session.id);
    discussion = await finished(discussion.id);
    assert.equal(discussion.rounds[0].state, 'failed');
    assert.equal(discussion.rounds[0].active_action, null);
    round = discussion.rounds[0];
    startReviewReplies(session.id, discussion.id, round.id, round, async () =>
      '{"replies":[{"commentId":"one","text":"First reply"},{"commentId":"two","text":"Second reply"}]}');
    discussion = await finished(discussion.id);
    assert.equal(discussion.rounds[0].state, 'draft');
    assert.ok(discussion.rounds[0].comments.every((comment) => comment.replies?.length === 1));
  });
  await check('two AI revision rounds preserve feedback, use history, reject double submission, and never touch the original session', async () => {
    const prompts: string[] = [];
    let release!: (text: string) => void;
    const executor: ReviewExecutor = (prompt) => {
      prompts.push(prompt);
      return new Promise((resolve) => { release = resolve; });
    };
    const original = review.rounds[0];
    startReviewIteration(session.id, review.id, original.id, draft(original), executor);
    assert.throws(() => startReviewIteration(session.id, review.id, original.id, draft(original), executor), /changed elsewhere/);
    release('# Second answer\nThe approach is safer.\nOld behavior stays.');
    review = await finished(review.id);
    assert.equal(review.rounds[0].state, 'submitted');
    assert.equal(review.rounds[1].position, 2);
    assert.deepEqual(review.rounds[1].comments, []);
    assert.match(prompts[0], /Line 2/);
    assert.match(prompts[0], /> Use the first approach\./);
    startReviewIteration(session.id, review.id, review.rounds[1].id, draft(review.rounds[1], 'Explain why it is safer.'), async (prompt) => {
      prompts.push(prompt);
      return '# Third answer\nIt validates inputs before use.';
    });
    review = await finished(review.id);
    assert.equal(review.rounds.length, 3);
    assert.match(prompts[1], /Why this approach\?/);
    assert.match(prompts[1], /Explain why it is safer/);
    assert.equal(review.rounds[2].content, '# Third answer\nIt validates inputs before use.');
    assert.deepEqual(getDb().prepare('SELECT * FROM sessions WHERE id = ?').get(session.id), originalSession);
    assert.equal(fs.readFileSync(eventPath, 'utf8'), '');
    const markdown = reviewMarkdown(review);
    for (const text of ['## Original request', '## Revision 1', '## Revision 2', '## Revision 3', '#### Line 2', 'Why this approach?']) {
      assert.ok(markdown.includes(text), text);
    }
  });
  await check('failed execution retains drafts and is retryable; restarts recover interrupted iterations', async () => {
    let round = review.rounds[2];
    startReviewIteration(session.id, review.id, round.id, draft(round), async () => { throw new Error('fixture offline'); });
    review = await finished(review.id);
    round = review.rounds[2];
    assert.equal(round.state, 'failed');
    assert.equal(round.error, 'fixture offline');
    assert.equal(round.comments[0].text, 'Why this approach?');
    getDb().prepare("UPDATE session_review_rounds SET state = 'running' WHERE id = ?").run(round.id);
    recoverSessionReviews();
    review = getReview(session.id, review.id);
    assert.equal(review.rounds[2].state, 'failed');
    assert.match(review.rounds[2].error!, /server restarted/);
    startReviewIteration(session.id, review.id, round.id, draft(review.rounds[2]), async () => 'Recovered answer\nDetails.');
    review = await finished(review.id);
    assert.equal(review.rounds[3].content, 'Recovered answer\nDetails.');
  });
  await check('prefers fresh recorded output over stale saved history and refuses streaming/truncated output', async () => {
    const events = [
      { id: randomUUID(), type: 'user.message', data: { content: 'New question' } },
      { id: randomUUID(), type: 'assistant.message', data: { content: 'Fresh answer\nFresh detail.' } },
    ];
    const write = () => fs.writeFileSync(eventPath, events.map((event) => JSON.stringify(event)).join('\n') + '\n');
    write();
    const fresh = await createReview(session.id);
    assert.equal(fresh.rounds[0].content, 'Fresh answer\nFresh detail.');
    assert.equal(fresh.question, 'New question');
    events.push({ id: randomUUID(), type: 'user.message', data: { content: 'One more question' } });
    write();
    await assert.rejects(() => createReview(session.id), /Wait for a complete/);
    fs.appendFileSync(eventPath, JSON.stringify({
      id: randomUUID(), type: 'assistant.message_delta', data: { messageId: 'stream', deltaContent: 'Still writing' },
    }) + '\n');
    await assert.rejects(() => createReview(session.id), /Wait for a complete/);
    fs.appendFileSync(eventPath, JSON.stringify({
      id: randomUUID(), type: 'assistant.message', data: { messageId: 'stream', content: 'x'.repeat(70 * 1024) },
    }) + '\n');
    await assert.rejects(() => createReview(session.id), /64 KB review limit/);
    fs.writeFileSync(eventPath, '');
  });
  await check('old unmatched event fragments cannot replace a newer saved answer, and malformed tails never silently select stale text', async () => {
    fs.writeFileSync(eventPath, [
      { id: randomUUID(), type: 'user.message', timestamp: '2026-11-17T09:00:00Z', data: { content: 'Old question' } },
      { id: randomUUID(), type: 'assistant.message', timestamp: '2026-11-17T09:00:01Z', data: { content: 'Old unmatched commentary' } },
    ].map((event) => JSON.stringify(event)).join('\n') + '\n');
    assert.equal((await createReview(session.id)).rounds[0].content, '# Initial answer\nUse the first approach.\nKeep the old behavior.');
    fs.appendFileSync(eventPath, '{"type":');
    await assert.rejects(() => createReview(session.id), /incomplete or unreadable/);
    fs.writeFileSync(eventPath, '');
  });
  await check('reads the visible answer when tool-only messages follow it, including successful autopilot completion summaries', async () => {
    const write = (events: object[]) => fs.writeFileSync(eventPath,
      events.map((event) => JSON.stringify(event)).join('\n') + '\n');
    const user = { id: randomUUID(), type: 'user.message', timestamp: '2026-11-17T10:01:00Z', data: { content: 'Explain the result.' } };
    const answer = { id: randomUUID(), type: 'assistant.message', timestamp: '2026-11-17T10:01:01Z',
      data: { messageId: 'visible-answer', content: '# Visible final answer\nThe result is ready.' } };
    const toolOnly = { id: randomUUID(), type: 'assistant.message', timestamp: '2026-11-17T10:01:02Z',
      data: { messageId: 'tool-only', content: '', toolRequests: [
        { toolCallId: 'ordinary-tool', name: 'bash', arguments: { command: 'NEVER_USE_TOOL_ARGUMENTS' } },
      ] } };
    write([user, answer, toolOnly]);
    assert.equal((await createReview(session.id)).rounds[0].content, answer.data.content);
    store.prepare('INSERT INTO turns VALUES (?, 1, ?, NULL, ?)').run(copilotId, user.data.content, '2026-11-17T10:01:10Z');
    assert.equal((await createReview(session.id)).rounds[0].content, answer.data.content,
      'A saved completion timestamp must not hide a recorded answer from the same prompt');
    const completion = { id: randomUUID(), type: 'assistant.message',
      data: { messageId: 'completion-message', content: '', toolRequests: [
        { toolCallId: 'completion-call', name: 'task_complete', arguments: { summary: '# Completed answer\nAll requested points are addressed.' } },
      ] } };
    const success = { id: randomUUID(), type: 'tool.execution_complete',
      data: { toolCallId: 'completion-call', success: true, result: { content: 'NEVER_USE_GENERIC_TOOL_OUTPUT' } } };
    write([user, answer, completion, success]);
    assert.equal((await createReview(session.id)).rounds[0].content, '# Completed answer\nAll requested points are addressed.');
    write([user, answer, completion, { ...success, data: { ...success.data, success: false } }]);
    assert.equal((await createReview(session.id)).rounds[0].content, answer.data.content);
    write([user, answer, { ...completion, data: { ...completion.data, parentToolCallId: 'nested-agent' } }, success]);
    assert.equal((await createReview(session.id)).rounds[0].content, answer.data.content);
    write([user, answer, completion, success,
      { id: randomUUID(), type: 'user.message', data: { content: 'A new unanswered question.' } }, toolOnly]);
    await assert.rejects(() => createReview(session.id), /Wait for a complete/);
    fs.writeFileSync(eventPath, '');
    store.prepare('DELETE FROM turns WHERE session_id = ? AND turn_index = 1').run(copilotId);
  });
  await check('review HTTP routes validate ownership, persist drafts, cancel runs, and download Markdown', async () => {
    const executor: ReviewExecutor = (prompt, signal) => {
      if (prompt.includes('Target comment IDs:')) return Promise.resolve('{"replies":[{"commentId":"http-thread","text":"HTTP discussion reply"}]}');
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('fixture cancelled')), { once: true });
      });
    };
    const app = express();
    app.use(express.json());
    let bindingAttempts = 0;
    app.use('/api/sessions/:id/reviews', sessionReviewsRouter(executor, (id) => {
      bindingAttempts++;
      if (id === other.id) {
        getDb().prepare('UPDATE sessions SET copilot_session_id = ? WHERE id = ?').run(copilotId, id);
      }
    }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/api/sessions/${session.id}/reviews`;
    try {
      const list = await (await fetch(base)).json();
      assert.ok(list.some((item: { id: string }) => item.id === review.id));
      assert.equal((await fetch(base.replace(session.id, other.id) + '/' + review.id)).status, 404);
      assert.equal((await fetch(base + '/missing')).status, 404);
      assert.equal(bindingAttempts, 0, 'Reading reviews must not change bindings');
      const connected = await fetch(base.replace(session.id, other.id), { method: 'POST' });
      assert.equal(connected.status, 201);
      assert.equal((await connected.json()).copilot_session_id, copilotId);
      assert.equal(bindingAttempts, 1, 'Starting a review resolves an opened CLI session before loading its answer');
      let threaded = await createReview(session.id);
      let threadRound = threaded.rounds[0];
      const threadUrl = `${base}/${threaded.id}/rounds/${threadRound.id}`;
      const post = (url: string, value: unknown) => fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
      });
      const saved = await fetch(threadUrl, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
          ...draft(threadRound), comments: [{ id: 'http-thread', line: 2, text: 'HTTP question' }],
        }),
      });
      assert.equal(saved.status, 200);
      threaded = await saved.json() as Review;
      threadRound = threaded.rounds[0];
      assert.equal((await post(`${threadUrl}/comments/http-thread/reply`, { ...threadRound, text: 'HTTP follow-up' })).status, 200);
      assert.equal((await post(`${threadUrl}/comments/http-thread/resolve`, { ...threadRound, resolved: true })).status, 409);
      threadRound = getReview(session.id, threaded.id).rounds[0];
      assert.equal((await post(`${threadUrl}/comments/http-thread/resolve`, { ...threadRound, resolved: true })).status, 200);
      threadRound = getReview(session.id, threaded.id).rounds[0];
      assert.equal((await post(`${threadUrl}/discuss`, threadRound)).status, 400, 'Resolved comments are not submitted');
      assert.equal((await post(`${threadUrl}/comments/http-thread/resolve`, { ...threadRound, resolved: false })).status, 200);
      threadRound = getReview(session.id, threaded.id).rounds[0];
      assert.equal((await post(`${threadUrl}/comments/http-thread/unknown`, threadRound)).status, 404);
      assert.equal((await post(`${threadUrl.replace(session.id, other.id)}/discuss`, threadRound)).status, 404);
      assert.equal((await post(`${threadUrl}/discuss`, threadRound)).status, 202);
      threaded = await finished(threaded.id);
      assert.equal(threaded.rounds[0].comments[0].replies?.[1].text, 'HTTP discussion reply');
      const round = review.rounds[3];
      const response = await fetch(`${base}/${review.id}/rounds/${round.id}/iterate`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft(round)),
      });
      assert.equal(response.status, 202);
      assert.equal((await response.json()).rounds[3].state, 'running');
      assert.equal((await fetch(`${base}/${review.id}/cancel`, { method: 'POST' })).status, 200);
      review = await finished(review.id);
      assert.equal(review.rounds[3].state, 'failed');
      const markdown = await fetch(`${base}/${review.id}/markdown`);
      assert.match(markdown.headers.get('content-disposition')!, /\.md/);
      assert.match(await markdown.text(), /fixture cancelled/);
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
  });
  await check('the chosen model reaches the AI, live progress is logged, the node shows activity, and relationship context is bounded', async () => {
    const { listReviewRuns } = require('../src/reviews/session-reviews') as typeof import('../src/reviews/session-reviews');
    const { getSession } = require('../src/nodes/sessions/sessions');
    const discussion = await createReview(session.id);
    const round = discussion.rounds[0];
    const commentId = randomUUID();
    const value = { version: round.version, comments: [{ id: commentId, line: 2, text: 'Is this safe?' }], note: '', model: 'claude-haiku-4.5' };
    assert.throws(() => startReviewReplies(session.id, discussion.id, round.id, { ...value, model: 'not a model!' }, async () => ''), /valid AI model/);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let seen: { model?: string; prompt?: string } = {};
    startReviewReplies(session.id, discussion.id, round.id, value, async (prompt, _signal, options) => {
      seen = { model: options?.model, prompt };
      options?.onProgress?.({ kind: 'session', copilotSessionId: 'copilot-run-1', model: 'claude-haiku-4.5' });
      options?.onProgress?.({ kind: 'reasoning', text: 'Considering safety' });
      options?.onProgress?.({ kind: 'output', text: '{"replies"' });
      await gate;
      return '```json\n' + JSON.stringify({ replies: [{ commentId, text: 'Yes, it is reversible.' }] }) + '\n```';
    }, JSON.stringify({ incoming_relationships: ['x'.repeat(400 * 1024)] }));
    assert.equal(seen.model, 'claude-haiku-4.5');
    assert.ok(seen.prompt!.length <= 256 * 1024, 'large relationship context is trimmed, not rejected');
    assert.match(seen.prompt!, /graph relationships[\s\S]*Relationship context truncated/);
    assert.equal(getSession(session.id).review_activity.model, 'claude-haiku-4.5');
    release();
    const done = await finished(discussion.id);
    const reply = done.rounds[0].comments[0].replies!.at(-1)!;
    assert.equal(reply.text, 'Yes, it is reversible.');
    assert.equal(reply.model, 'claude-haiku-4.5');
    assert.equal(getSession(session.id).review_activity, null);
    const [run] = listReviewRuns(session.id, discussion.id);
    assert.equal(run.state, 'succeeded');
    assert.equal(run.copilot_session_id, 'copilot-run-1');
    assert.equal(run.reasoning, 'Considering safety');
    assert.equal(run.output, '{"replies"');
    assert.match(run.log, /Copilot session copilot-run-1[\s\S]*Finished/);
    assert.throws(() => listReviewRuns(other.id, discussion.id), /not found in this session/);
  });
  await check('real process adapter disables tools, uses a separate directory, strips control capability, and reports CLI errors/cancellation', async () => {
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'copilot'), `#!/usr/bin/env node
const fs = require('fs');
fs.writeFileSync(process.env.REVIEW_TEST_CAPTURE, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), capability: process.env.CLI_MANAGER_CAPABILITY_TOKEN }));
if (process.env.REVIEW_TEST_MODE === 'fail') { process.stderr.write('fixture CLI failed'); process.exitCode = 7; }
else if (process.env.REVIEW_TEST_MODE === 'hang') setInterval(() => {}, 1000);
else if (process.env.REVIEW_TEST_MODE === 'drip' || process.env.REVIEW_TEST_MODE === 'slow') {
  const line = (event) => process.stdout.write(JSON.stringify(event) + '\\n');
  let ticks = 0;
  const timer = setInterval(() => {
    line({ type: 'assistant.message_delta', data: { deltaContent: '.' }, ephemeral: true });
    if (process.env.REVIEW_TEST_MODE === 'slow' && ++ticks === 8) {
      clearInterval(timer);
      line({ type: 'assistant.message', data: { content: 'Slow but finished', phase: 'final' } });
      line({ type: 'result', exitCode: 0 });
    }
  }, 50);
}
else if (process.env.REVIEW_TEST_MODE === 'invalid') process.stdout.write('Not machine-readable JSONL');
else {
  const content = process.env.REVIEW_TEST_MODE === 'structured'
    ? JSON.stringify({ replies: [{ commentId: 'long', text: 'A long JSON reply '.repeat(15) }] })
    : '# Adapter answer\\nFinal text.';
  const events = [
    { type: 'session.start', data: { sessionId: 'fixture-session', selectedModel: 'fixture-model' } },
    { type: 'assistant.message_delta', data: { deltaContent: 'Partial ' }, ephemeral: true },
    { type: 'session.info', data: { content: 'NEVER_USE_SETUP_TEXT' } },
    { type: 'assistant.message', data: { content: 'Earlier commentary' } },
    { type: 'assistant.message', data: { content, phase: 'final' } },
    { type: 'assistant.message', data: { content: 'NEVER_USE_NESTED_TEXT', parentToolCallId: 'nested' } },
    { type: 'assistant.message', data: { content: '' } },
  ];
  if (process.env.REVIEW_TEST_MODE !== 'incomplete') events.push({ type: 'result', exitCode: 0 });
  process.stdout.write(events.map(event => JSON.stringify(event)).join('\\n') + '\\n');
}
`, { mode: 0o755 });
    const oldPath = process.env.PATH;
    process.env.PATH = bin + path.delimiter + oldPath;
    process.env.REVIEW_TEST_CAPTURE = path.join(root, 'capture.json');
    process.env.CLI_MANAGER_CAPABILITY_TOKEN = 'do-not-pass-this-control-capability';
    try {
      const progress: unknown[] = [];
      assert.equal(await executeReview('Review fixture', new AbortController().signal, {
        model: 'fixture-model', onProgress: (item) => progress.push(item),
      }), '# Adapter answer\nFinal text.');
      const captured = JSON.parse(fs.readFileSync(process.env.REVIEW_TEST_CAPTURE, 'utf8'));
      assert.equal(captured.args[captured.args.indexOf('--model') + 1], 'fixture-model');
      assert.equal(captured.args[captured.args.indexOf('--stream') + 1], 'on');
      assert.deepEqual(progress.slice(0, 2), [
        { kind: 'session', copilotSessionId: 'fixture-session', model: 'fixture-model' },
        { kind: 'output', text: 'Partial ' },
      ]);
      assert.equal(captured.capability, undefined);
      assert.ok(captured.args.includes('--no-custom-instructions'));
      assert.ok(captured.args.includes('--available-tools'));
      assert.ok(captured.args.includes('--deny-tool'));
      assert.equal(captured.args[captured.args.indexOf('--output-format') + 1], 'json');
      assert.ok(!captured.args.includes('--resume'));
      assert.deepEqual(captured.args.slice(captured.args.indexOf('--deny-tool') + 1, captured.args.indexOf('--available-tools')),
        ['shell', 'write', 'read', 'memory']);
      assert.ok(!fs.existsSync(captured.cwd));
      process.env.REVIEW_TEST_MODE = 'structured';
      const structured = JSON.parse(await executeReview('Structured response', new AbortController().signal));
      assert.equal(structured.replies[0].text, 'A long JSON reply '.repeat(15));
      process.env.REVIEW_TEST_MODE = 'invalid';
      await assert.rejects(() => executeReview('Invalid output', new AbortController().signal), /invalid machine-readable/);
      process.env.REVIEW_TEST_MODE = 'incomplete';
      await assert.rejects(() => executeReview('Incomplete output', new AbortController().signal), /completed assistant answer/);
      process.env.REVIEW_TEST_MODE = 'fail';
      await assert.rejects(() => executeReview('Failure', new AbortController().signal), /fixture CLI failed/);
      process.env.REVIEW_TEST_MODE = 'hang';
      const controller = new AbortController();
      const job = executeReview('Cancellation', controller.signal);
      setTimeout(() => controller.abort(), 150);
      await assert.rejects(() => job, /cancelled/);
      const quiet = executeReview('Silent', new AbortController().signal, { idleTimeoutMs: 150 });
      await assert.rejects(() => quiet, /sent nothing/);
      process.env.REVIEW_TEST_MODE = 'slow';
      assert.equal(await executeReview('Slow but active', new AbortController().signal, { idleTimeoutMs: 200 }), 'Slow but finished');
      process.env.REVIEW_TEST_MODE = 'drip';
      await assert.rejects(() => executeReview('Never ends', new AbortController().signal, { idleTimeoutMs: 200, maxRuntimeMs: 500 }), /limit/);
    } finally {
      process.env.PATH = oldPath;
      delete process.env.REVIEW_TEST_MODE;
      delete process.env.CLI_MANAGER_CAPABILITY_TOKEN;
    }
  });
  await check('a Claude session is reviewed by Claude, without tools or saved history, and its run says so', async () => {
    const { listReviewRuns, listReviewModels } = require('../src/reviews/session-reviews') as typeof import('../src/reviews/session-reviews');
    const bin = path.join(root, 'claude-bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'claude'), `#!/usr/bin/env node
const fs = require('fs');
const prompt = fs.readFileSync(0, 'utf8');
fs.writeFileSync(process.env.REVIEW_TEST_CAPTURE, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), prompt, capability: process.env.CLI_MANAGER_CAPABILITY_TOKEN }));
const mode = process.env.REVIEW_TEST_MODE;
const line = (event) => process.stdout.write(JSON.stringify(event) + '\\n');
const delta = (value) => line({ type: 'stream_event', event: { type: 'content_block_delta', delta: value } });
if (mode === 'hang') setInterval(() => {}, 1000);
else if (mode === 'invalid') process.stdout.write('Not machine-readable\\n');
else {
  line({ type: 'system', subtype: 'init', session_id: 'not-saved', model: 'claude-fixture', tools: [] });
  delta({ type: 'thinking_delta', thinking: 'Weighing it' });
  delta({ type: 'text_delta', text: '# Claude ' });
  delta({ type: 'text_delta', text: 'answer' });
  line({ type: 'assistant', message: { content: [{ type: 'text', text: '# Claude answer' }] } });
  if (mode === 'signed-out') { line({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' }); process.exitCode = 1; }
  else if (mode !== 'incomplete') line({ type: 'result', subtype: 'success', is_error: false, result: '# Claude answer', duration_ms: 2100 });
}
`, { mode: 0o755 });
    const oldPath = process.env.PATH;
    process.env.PATH = bin + path.delimiter + oldPath;
    process.env.REVIEW_TEST_CAPTURE = path.join(root, 'claude-capture.json');
    process.env.CLI_MANAGER_CAPABILITY_TOKEN = 'do-not-pass-this-control-capability';
    getDb().prepare("UPDATE sessions SET cli = 'claude' WHERE id = ?").run(session.id);
    const run = (prompt = 'Review fixture', options = {}, signal = new AbortController().signal) => executeReview(prompt, signal, { cli: 'claude', ...options });
    try {
      const progress: unknown[] = [];
      assert.equal(await run('Long prompt', { model: 'claude-opus-4.5', onProgress: (item: unknown) => progress.push(item) }), '# Claude answer');
      const captured = JSON.parse(fs.readFileSync(process.env.REVIEW_TEST_CAPTURE, 'utf8'));
      assert.equal(captured.prompt, 'Long prompt');
      assert.ok(!captured.args.includes('Long prompt'));
      assert.equal(captured.args[captured.args.indexOf('--tools') + 1], '', 'no tools at all');
      for (const flag of ['--safe-mode', '--strict-mcp-config', '--no-session-persistence']) assert.ok(captured.args.includes(flag), flag);
      assert.ok(!captured.args.includes('--resume'));
      assert.equal(captured.args[captured.args.indexOf('--model') + 1], 'claude-opus-4-5');
      assert.equal(captured.capability, undefined);
      assert.ok(!fs.existsSync(captured.cwd));
      assert.deepEqual(progress, [
        { kind: 'session', copilotSessionId: null, model: 'claude-fixture' },
        { kind: 'reasoning', text: 'Weighing it' },
        { kind: 'output', text: '# Claude ' }, { kind: 'output', text: 'answer' },
        { kind: 'status', text: 'Claude finished · 2s' },
      ]);
      process.env.REVIEW_TEST_MODE = 'signed-out';
      await assert.rejects(() => run(), /Not logged in/);
      process.env.REVIEW_TEST_MODE = 'invalid';
      await assert.rejects(() => run(), /Claude returned invalid machine-readable/);
      process.env.REVIEW_TEST_MODE = 'incomplete';
      await assert.rejects(() => run(), /Claude stopped before finishing/);
      process.env.REVIEW_TEST_MODE = 'hang';
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 150);
      await assert.rejects(() => run('Cancel', {}, controller.signal), /cancelled/);
      await assert.rejects(() => run('Silent', { idleTimeoutMs: 150 }), /Claude sent nothing/);
      delete process.env.REVIEW_TEST_MODE;

      assert.deepEqual(await listReviewModels('claude'), ['opus', 'sonnet', 'haiku', 'fable']);
      const discussion = await createReview(session.id);
      const round = discussion.rounds[0];
      assert.throws(() => startReviewIteration(session.id, discussion.id, round.id, { ...draft(round), model: 'gpt-5' }), /Claude Code does not offer/);
      startReviewIteration(session.id, discussion.id, round.id, { ...draft(round), model: 'opus' });
      const done = await finished(discussion.id);
      assert.equal(done.rounds[1].content, '# Claude answer');
      const [recorded] = listReviewRuns(session.id, discussion.id);
      assert.equal(recorded.cli, 'claude');
      assert.equal(recorded.copilot_session_id, null);
      assert.equal(recorded.model, 'claude-fixture');
      assert.match(recorded.log, /Claude started · model claude-fixture/);
      assert.doesNotMatch(recorded.log, /Copilot/);
      assert.equal(listReviewRuns(session.id, review.id)[0].cli, 'copilot', 'runs of Copilot sessions stay Copilot');
    } finally {
      process.env.PATH = oldPath;
      delete process.env.REVIEW_TEST_MODE;
      delete process.env.CLI_MANAGER_CAPABILITY_TOKEN;
      getDb().prepare("UPDATE sessions SET cli = 'copilot' WHERE id = ?").run(session.id);
    }
  });
  console.log(`\n${count} review checks passed.`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => {
  closeDb();
  store.close();
  fs.rmSync(root, { recursive: true, force: true });
});
