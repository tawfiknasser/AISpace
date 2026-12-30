import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReviewLines, ReviewRunLog, quoteSelection } from '../src/components/documents/SessionReviewDialog';
import { MarkdownReview } from '../src/components/documents/MarkdownReview';
import { parseReviewBlocks, reviewUnits, unitForLine } from '../src/components/documents/MarkdownView';
import type { ReviewRound, ReviewRun } from '../src/types';

const round: ReviewRound = {
  id: 'round-1', review_id: 'review-1', position: 1,
  content: '# Answer\n\n<script>alert("unsafe")</script>\nLast line.',
  comments: [
    { id: 'one', line: 3, text: 'Please explain <this>.', replies: [
      { id: 'ai-one', role: 'assistant', text: 'AI explanation <escaped>.', created_at: '2026-11-17T10:00:00Z', model: 'fixture-model-1' },
      { id: 'user-two', role: 'user', text: 'My follow-up question.', created_at: '2026-11-17T10:00:01Z' },
    ] },
    { id: 'two', line: 3, text: 'A second open point.', resolved: true },
    { id: 'three', line: 4, text: 'What next?' },
  ],
  note: '', state: 'draft', error: null, version: 0, created_at: '',
};
const render = (editable: boolean) => renderToStaticMarkup(
  <ReviewLines round={round} comments={round.comments} editable={editable}
    onComment={() => {}} onEdit={() => {}} onDelete={() => {}} onReply={() => {}} onResolve={() => {}} />
);
const markup = render(true);
assert.match(markup, /Comment on line 2/);
assert.match(markup, /&lt;script&gt;/);
assert.doesNotMatch(markup, /<script>/);
assert.match(markup, /Please explain &lt;this&gt;/);
assert.ok(markup.indexOf('Please explain') > markup.indexOf('&lt;script&gt;'));
assert.ok(markup.indexOf('A second open point.') < markup.indexOf('Last line.'));
assert.match(markup, /AI explanation &lt;escaped&gt;/);
assert.match(markup, />AI</);
assert.match(markup, />You</);
assert.match(markup, /My follow-up question/);
assert.match(markup, />Resolved</);
assert.match(markup, />Reopen</);
assert.equal((markup.match(/>Reply</g) ?? []).length, 3);
assert.equal((markup.match(/>Edit</g) ?? []).length, 2, 'Original comments with replies cannot be rewritten');
const historical = render(false);
assert.doesNotMatch(historical, />Edit<|>Delete<|>Reply<|>Resolve<|>Reopen<|Add comment on line/);
assert.match(historical, /My follow-up question/);
assert.match(historical, /A second open point/);
assert.match(historical, /disabled=""/);
console.log('\nPASS  review lines preserve anchors, show user/AI threads and resolved points, escape HTML, and lock history');

const authors = [...markup.matchAll(/data-review-author="(user|assistant)"/g)].map((match) => match[1]);
assert.deepEqual(authors, ['user', 'assistant', 'user', 'user', 'user'], 'every message is tagged with its author');
assert.match(markup, /bg-sky-500[\s\S]*bg-violet-500/, 'you and AI use different avatar colors');
assert.match(markup, /fixture-model-1/, 'AI replies show which model wrote them');
console.log('PASS  thread messages have distinct avatars and colors for you and AI, with the AI model');

const run: ReviewRun = {
  id: 'run-1', review_id: 'review-1', round_id: 'round-1', action: 'comments', model: 'fixture-model-1',
  copilot_session_id: 'copilot-session-1', state: 'running', log: '10:00:00 Started replying to comments\n',
  reasoning: 'Weighing <options>', output: '{"replies": [', error: null, started_at: new Date().toISOString(), finished_at: null,
};
const log = renderToStaticMarkup(<ReviewRunLog runs={[run]} selectedId={null} onSelect={() => {}} onClose={() => {}} loading={false} />);
assert.match(log, /Running/);
assert.match(log, /fixture-model-1/);
assert.match(log, /copilot-session-1/);
assert.match(log, /Started replying to comments/);
assert.match(log, /Weighing &lt;options&gt;/);
assert.match(log, /Answer so far/);
const empty = renderToStaticMarkup(<ReviewRunLog runs={[]} selectedId={null} onSelect={() => {}} onClose={() => {}} loading={false} />);
assert.match(empty, /No AI runs yet/);
console.log('PASS  the AI run log shows status, model, Copilot session, progress, thinking, and the streaming answer');

const quietLog = (cli: ReviewRun['cli'], sessionId: string | null) => renderToStaticMarkup(<ReviewRunLog
  runs={[{ ...run, cli, model: null, log: '', copilot_session_id: sessionId }]} selectedId={null} onSelect={() => {}} onClose={() => {}} loading={false} />);
const copilotLog = quietLog(undefined, 'copilot-session-1');
assert.match(copilotLog, /Default \(your Copilot setting\)/);
assert.match(copilotLog, />Copilot session</);
assert.match(copilotLog, /Full event log: ~\/\.copilot\/session-state\/copilot-session-1\/events\.jsonl/);
assert.match(copilotLog, /Waiting for Copilot\.\.\./);
const claudeLog = quietLog('claude', null);
assert.match(claudeLog, /Default \(your Claude setting\)/);
assert.match(claudeLog, /Waiting for Claude\.\.\./);
assert.match(claudeLog, /Not saved/, 'Claude keeps no session for a review');
assert.doesNotMatch(claudeLog, /Copilot|Starting|\.copilot/);
console.log('PASS  the AI run log uses the name and the log path of the CLI that ran');

const doc = [
  '# Plan', //1
  '', //2
  'First paragraph', //3
  'continues here <img src=x onerror=alert(1)> [bad](javascript:alert(1)) [good](https://example.com).', //4
  '', //5
  '- item one', //6
  '- item two', //7
  '  - nested item', //8
  '', //9
  '| A | B |', //10
  '|---|---|', //11
  '| r1 | x |', //12
  '| r2 | y |', //13
  '', //14
  '```ts', //15
  'const a = 1;', //16
  'run(a);', //17
  '```', //18
  '', //19
  '<script>alert("x")</script>', //20
].join('\n');
const blocks = parseReviewBlocks(doc);
const units = reviewUnits(blocks);
assert.deepEqual(blocks.map((block) => [block.kind, block.unit.start, block.unit.end]),
  [['block', 1, 1], ['block', 3, 4], ['list', 6, 8], ['table', 10, 13], ['code', 15, 18], ['block', 20, 20]]);
assert.deepEqual(units.map((unit) => unit.start), [1, 3, 6, 7, 8, 10, 15, 17, 20], 'list items at any depth and code lines are commentable');
assert.deepEqual(blocks[3].kind === 'table' && blocks[3].rows, [10, 12, 13], 'each table row knows its source line');
assert.equal(unitForLine(units, 4)?.start, 3, 'a comment inside a paragraph goes under that paragraph');
assert.equal(unitForLine(units, 5)?.start, 3, 'a comment on a blank line goes under the block above it');
assert.equal(unitForLine(units, 13)?.start, 10, 'a comment on a table row goes under the table');
assert.equal(unitForLine(units, 18)?.start, 17, 'the closing fence belongs to the last code line');
assert.equal(parseReviewBlocks('a\r\nb\r\n\r\n- c').map((block) => block.unit.start).join(), '1,4', 'Windows line endings keep line numbers');
const nestedSame = reviewUnits(parseReviewBlocks('- Tests\n  - Tests\n- other'));
assert.deepEqual(nestedSame.map((unit) => unit.start), [1, 2, 3], 'a nested item with the same text as its parent keeps its own line');
assert.deepEqual(reviewUnits(parseReviewBlocks('- para\n\n  more text\n\n  - nested\n  - n2\n\n- x')).map((unit) => unit.start), [1, 5, 6, 8]);
assert.deepEqual(reviewUnits(parseReviewBlocks('1. a\n   text - a\n   - a')).map((unit) => unit.start), [1, 3]);
assert.deepEqual(reviewUnits(parseReviewBlocks('- - a\n- b')).map((unit) => unit.start), [1, 2], 'a list nested on its parent line is one unit');
const nestedMarkup = renderToStaticMarkup(<MarkdownReview round={{ content: '- - a\n- b' }} editable comments={[{ id: 'n1', line: 1, text: 'Once' }]}
  onComment={() => {}} onEdit={() => {}} onDelete={() => {}} />);
assert.equal((nestedMarkup.match(/data-review-thread="n1"/g) ?? []).length, 1, 'a thread is shown exactly once');
console.log('PASS  formatted blocks map back to source lines for comments');

const formatted = renderToStaticMarkup(<MarkdownReview round={{ content: doc }} editable
  comments={[
    { id: 'c1', line: 4, text: 'Tighten **this**.', replies: [{ id: 'r1', role: 'assistant', text: 'Done `ok`', created_at: '' }] },
    { id: 'c2', line: 12, text: 'Row note' },
    { id: 'c3', line: 8, text: 'Nested note', resolved: true },
  ]}
  onComment={() => {}} onEdit={() => {}} onDelete={() => {}} onReply={() => {}} onResolve={() => {}}
  composer={{ line: 16 }} composerNode={<form data-test-composer="" />} />);
assert.match(formatted, /<h1[^>]*>Plan<\/h1>/);
assert.match(formatted, /<strong[^>]*>this<\/strong>/, 'comments render as Markdown in the formatted view');
assert.match(formatted, /<code[^>]*>ok<\/code>/);
assert.doesNotMatch(formatted, /<script|<img[^>]*onerror|="javascript:/i, 'raw HTML and script links never become live');
assert.match(formatted, /&lt;img src=x onerror=alert\(1\)&gt;/, 'raw HTML is shown as text');
assert.match(formatted, /&lt;script&gt;/);
assert.match(formatted, /href="https:\/\/example.com"[^>]*rel="noopener noreferrer"/);
const image = renderToStaticMarkup(<MarkdownReview round={{ content: '![chart](https://evil.example/x?d=secret)' }} editable={false} comments={[]}
  onComment={() => {}} onEdit={() => {}} onDelete={() => {}} />);
assert.doesNotMatch(image, /<img/, 'remote images are never loaded automatically');
assert.match(image, /\[image: chart\]/);
const position = (text: string) => formatted.indexOf(text);
assert.ok(position('continues here') < position('Tighten') && position('Tighten') < position('item one'), 'thread sits under its paragraph');
assert.ok(position('nested item') < position('Nested note') && position('Nested note') < position('<table'), 'thread sits under the nested item');
assert.ok(position('r2') < position('Row note') && position('Row note') < position('const a = 1;'), 'row thread sits under the table');
assert.ok(position('const a = 1;') < position('data-test-composer') && position('data-test-composer') < position('run(a);'), 'the new comment form opens under the clicked code line');
assert.match(formatted, /Discussion on line 12 · \| r1 \| x \|/, 'threads quote the source line they refer to');
assert.match(formatted, /Add comment on line 13/);
const locked = renderToStaticMarkup(<MarkdownReview round={{ content: doc }} editable={false} comments={[{ id: 'c1', line: 3, text: 'Old' }]}
  onComment={() => {}} onEdit={() => {}} onDelete={() => {}} />);
assert.doesNotMatch(locked, /Add comment on line|>Reply<|>Delete</, 'older revisions are read-only');
assert.match(locked, /Old/);
assert.equal(quoteSelection('line one\nline two'), '> line one\n> line two\n\n');
assert.equal(quoteSelection('   '), '');
const tasks = renderToStaticMarkup(<MarkdownReview round={{ content: '- [ ] open task\n- [x] done task' }} editable={false} comments={[]}
  onComment={() => {}} onEdit={() => {}} onDelete={() => {}} />);
assert.equal((tasks.match(/type="checkbox"/g) ?? []).length, 2, 'task list items show checkboxes');
assert.doesNotMatch(tasks, /\[ \]|\[x\]/, 'task markers are not shown as text');
console.log('PASS  formatted review renders Markdown safely, places threads and the comment form under the right block, and locks history');

const widthOf = (wide?: boolean) => renderToStaticMarkup(<MarkdownReview round={{ content: '# Title\n\ntext' }} editable={false} comments={[]}
  wide={wide} onComment={() => {}} onEdit={() => {}} onDelete={() => {}} />);
assert.match(widthOf(true), /max-w-none/, 'wide view fills the pane');
assert.doesNotMatch(widthOf(true), /max-w-3xl/, 'wide view drops the reading column cap');
assert.match(widthOf(), /max-w-3xl/, 'narrow reading column stays available');
console.log('PASS  formatted review can fill the full width or keep a narrow reading column');
