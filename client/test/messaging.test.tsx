import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlowProvider } from '@xyflow/react';
import { useStore } from '../src/lib/state/store';
import MessagesPanel from '../src/components/panels/MessagesPanel';
import SessionNode from '../src/components/nodes/SessionNode';
import { promptLanded, systemNotice } from '../src/components/sessions/SessionChat';
import {
  canEditMessage, canRetryMessage, channelPending, channelsForTab, hasMessaging, mailboxFor, mixColor, teamFlagsFor, unreadForUser,
  visibleMessages,
} from '../src/lib/sessions/messagingView';
import type { MessageChannel, MessageHub, MessagingState, Session, SessionMessage } from '../src/types';

let passed = 0;
function check(name: string, test: () => void) {
  test();
  passed++;
  console.log(`  PASS  ${name}`);
}

const session = (id: string, name: string, tab = 'tab-1'): Session => ({
  id, name, tab_id: tab, kind: 'session', status: 'idle', agents: [], plugins: [],
  position_x: 0, position_y: 0, copilot_session_id: null, container_id: null,
} as unknown as Session);

const channel = (id: string, source: string, target: string, extra: Partial<MessageChannel> = {}): MessageChannel => ({
  id, tab_id: 'tab-1', source_session_id: source, target_session_id: target, direction: 'two_way', paused: 0,
  created_by_session_id: null, created_at: '2026-01-01T00:00:00Z', ...extra,
});

let seq = 0;
const message = (from: string | null, to: string | null, status: SessionMessage['status'], extra: Partial<SessionMessage> = {}): SessionMessage => ({
  id: `m${++seq}`, tab_id: 'tab-1', channel_id: 'c1', from_session_id: from, from_name: from ?? 'You',
  to_session_id: to, to_name: to ?? 'You', body: `body ${seq}`, body_length: `body ${seq}`.length,
  reply_to_id: null, hop: 0, status, delivery_id: null, error: null,
  created_at: `2026-01-01T00:00:${String(seq).padStart(2, '0')}Z`, updated_at: '2026-01-01T00:00:00Z', ...extra,
});

const messaging: MessagingState = {
  paused: false,
  channels: [channel('c1', 'a', 'b'), channel('c2', 'b', 'c', { direction: 'one_way', paused: 1 }), channel('cx', 'a', 'x', { tab_id: 'tab-2' })],
  messages: [
    message('a', 'b', 'queued'),
    message('a', 'b', 'held', { hop: 13 }),
    message('a', 'b', 'failed', { error: 'boom' }),
    message('b', 'a', 'answered'),
    message('a', 'b', 'delivered', { delivery_id: 'd1' }),
    message('b', null, 'delivered', { channel_id: null, body: 'For you', body_length: 2000 }),
    message(null, 'c', 'read', { channel_id: null }),
    message(null, 'c', 'queued', { channel_id: null }),
    message('x', 'y', 'queued', { tab_id: 'tab-2', channel_id: 'cx' }),
  ],
  deliveries: [{ id: 'd1', session_id: 'b', status: 'running', hop: 0, output: null, error: null, started_at: '', completed_at: null }],
  waiting: { c: 'Permission mode is "ask"; it will read its inbox itself.' },
  maxHops: 12,
  listening: ['a'],
};
const tab = new Set(['a', 'b', 'c']);

check('mailbox counts pending, held and failed messages and a running delivery', () => {
  assert.deepEqual(mailboxFor(messaging, 'b'), { pending: 3, held: 1, failed: 1, delivering: true, waitingReason: null, listening: false });
  assert.equal(mailboxFor(messaging, 'a').pending, 0);
  assert.equal(mailboxFor(messaging, 'a').listening, true);
  assert.equal(mailboxFor({ ...messaging, listening: undefined }, 'a').listening, false);
  assert.match(mailboxFor(messaging, 'c').waitingReason ?? '', /ask/);
  assert.equal(mailboxFor(null, 'a').pending, 0);
});

check('only sessions with connections or messages show a mailbox', () => {
  assert.equal(hasMessaging(messaging, 'c'), true);
  assert.equal(hasMessaging(messaging, 'z'), false);
});

check('connections are limited to the project and count their waiting messages', () => {
  assert.deepEqual(channelsForTab(messaging, 'tab-1', tab).map((c) => c.id), ['c1', 'c2']);
  assert.equal(channelPending(messaging, messaging.channels[0]), 3);
});

check('the user inbox counts unread replies from this project only', () => {
  assert.equal(unreadForUser(messaging, tab), 1);
  assert.equal(unreadForUser(messaging, new Set(['x'])), 0);
});

check('messages are newest first and scoped to a session', () => {
  const all = visibleMessages(messaging, tab, null);
  assert.equal(all.length, 8);
  assert.equal(all[0].to_session_id, 'c');
  assert.deepEqual(visibleMessages(messaging, tab, 'c').map((m) => m.status), ['queued', 'read']);
});

check('only undelivered session messages can be edited or retried', () => {
  const [queued, held, failed, answered, , toUser] = messaging.messages;
  assert.deepEqual([queued, held, failed, answered, toUser].map(canEditMessage), [true, true, true, false, false]);
  assert.deepEqual([queued, held, failed, answered, toUser].map(canRetryMessage), [false, true, true, false, false]);
});

useStore.setState({
  activeTabId: 'tab-1',
  sessions: [session('a', 'Alpha'), session('b', 'Beta'), { ...session('c', 'Gamma'), permission_mode: 'ask' } as Session,
    session('x', 'Other', 'tab-2')],
  messaging,
  messagesSessionId: 'b',
  sessionsPanelTab: 'messages',
  collapsedRightPanels: {},
});
// Server rendering reads the store's initial state, so seed that with the fixture.
Object.assign(useStore.getInitialState(), useStore.getState());

check('the Messages panel shows the scoped conversation, connections and actions', () => {
  const html = renderToStaticMarkup(<MessagesPanel />);
  assert.match(html, /aria-label="Messages"/);
  assert.match(html, /Connections \(2\)/);
  assert.equal(html.match(/>Reading</g)?.length, 1, 'only the message being read shows as Reading');
  assert.match(html, /aria-label="Stop reading"/);
  assert.match(html, />more</, 'long bodies can be expanded');
  assert.match(html, /boom/, 'failure reasons are shown');
  assert.match(html, /Hop 13/);
  assert.doesNotMatch(html, /Other/, 'sessions from other projects are not listed');
  assert.match(html, /<option value="b" selected="">Beta<\/option>/);
});

check('stuck sessions explain why and ask-mode ones offer an explicit fix', () => {
  useStore.setState({ messagesSessionId: null });
  Object.assign(useStore.getInitialState(), useStore.getState());
  const html = renderToStaticMarkup(<MessagesPanel />);
  assert.equal(html.match(/data-waiting-session=/g)?.length, 1);
  assert.match(html, /Gamma<\/span> has 1 waiting/);
  assert.match(html, />Allow background replies</);
});

check('a session card shows a small mailbox with its waiting count', () => {
  const html = renderToStaticMarkup(
    <ReactFlowProvider>
      {React.createElement(SessionNode as any, { id: 'b', data: { session: session('b', 'Beta') } })}
    </ReactFlowProvider>
  );
  assert.match(html, /aria-label="Messages for Beta: 3 waiting"/);
  const none = renderToStaticMarkup(
    <ReactFlowProvider>
      {React.createElement(SessionNode as any, { id: 'z', data: { session: session('z', 'Zed') } })}
    </ReactFlowProvider>
  );
  assert.doesNotMatch(none, /Messages for/);
});

const team = (id: string, name: string, color: string | null, members: Array<[string, string, MessageHub['members'][number]['state']?]>, extra: Partial<MessageHub> = {}): MessageHub => ({
  id, name, color, is_team: true, status: 'open', lead_session_id: members[0]?.[0] ?? null, created_at: `2026-01-0${id.length}T00:00:00Z`,
  members: members.map(([session_id, role, state = 'active']) => ({ session_id, role, state, name: session_id, muted: false, done_vote: false, busy: false, joined_at: '', instructions: '' })),
  ...extra,
} as unknown as MessageHub);

check('team colors mix into the card surface', () => {
  assert.equal(mixColor('#ff0000', 1), '#ff0000');
  assert.equal(mixColor('#ff0000', 0), '#161b22');
  assert.equal(mixColor('#000000', 0.5, '#ffffff'), '#808080');
  assert.equal(mixColor('bad', 1), '#8b949e');
});

check('a session gets one flag per team it is in, in the team color', () => {
  const hubs = [
    team('t2', 'Docs team', '#22c55e', [['a', 'Lead'], ['b', 'Writer', 'stopped']]),
    team('t', 'Web team', '#f43f5e', [['c', 'Lead'], ['b', 'Tester']]),
    team('t33', 'Old team', null, [['b', 'Helper']], { status: 'closed' }),
    { ...team('h', 'Chat', null, [['b', '']]), is_team: false },
  ];
  const state = { ...messaging, hubs };
  assert.deepEqual(teamFlagsFor(state, 'b'), [
    { hubId: 't', name: 'Web team', color: '#f43f5e', role: 'Tester', lead: false, inactive: false },
    { hubId: 't2', name: 'Docs team', color: '#22c55e', role: 'Writer', lead: false, inactive: true },
    { hubId: 't33', name: 'Old team', color: '#c084fc', role: 'Helper', lead: true, inactive: true },
  ]);
  assert.equal(teamFlagsFor(state, 'a')[0].lead, true);
  assert.deepEqual(teamFlagsFor(state, 'z'), []);
  assert.deepEqual(teamFlagsFor(null, 'b'), []);

  useStore.setState({ messaging: state });
  Object.assign(useStore.getInitialState(), useStore.getState());
  const card = (id: string) => renderToStaticMarkup(
    <ReactFlowProvider>
      {React.createElement(SessionNode as any, { id, data: { session: session(id, id) } })}
    </ReactFlowProvider>
  );
  const html = card('b');
  assert.equal(html.match(/data-team-flag="/g)?.length, 3);
  assert.match(html, /aria-label="Team Web team · Tester\. Open the team\."/);
  assert.doesNotMatch(html, /fill:#f43f5e/, 'tabs show the team name, no flag icon');
  assert.match(html, new RegExp(`background-color:${mixColor('#f43f5e', 0.22)}`), 'the tab is tinted with the team color');
  assert.equal(html.match(/data-team-lead/g)?.length, 1, 'a crown only on the team b leads');
  assert.match(html, /aria-label="Team Docs team · Writer · ended\. Open the team\."/);
  assert.match(card('a'), /aria-label="Team Docs team · lead\. Open the team\."/);
  assert.match(card('a'), /data-team-lead/, 'the lead gets a crown');
  assert.doesNotMatch(card('z'), /data-team-flags/);
  useStore.setState({ messaging: { ...messaging, hubs: Array.from({ length: 7 }, (_, i) => team(`t${'x'.repeat(i)}`, `Team ${i}`, '#3b82f6', [['b', 'x']])) } });
  Object.assign(useStore.getInitialState(), useStore.getState());
  const many = card('b');
  assert.equal(many.match(/data-team-flag="/g)?.length, 3);
  assert.match(many, />\+(<!-- -->)?4</);
});

check('chat: a running chat turn is not counted as reading messages', () => {
  const base = { id: 'd1', session_id: 'b', hop: 0, output: null, error: null, started_at: '2026-01-01T00:00:00Z', completed_at: null } as const;
  const state = { paused: false, channels: [], messages: [], hubs: [], waiting: {}, listening: [],
    deliveries: [{ ...base, status: 'running', kind: 'chat' }] } as unknown as MessagingState;
  assert.equal(mailboxFor(state, 'b').delivering, false);
  assert.equal(mailboxFor({ ...state, deliveries: [{ ...base, status: 'running', kind: 'messages' }] } as MessagingState, 'b').delivering, true);
});

check('chat: AI Space prompts become notices, and a one-line terminal prompt still matches', () => {
  assert.equal(systemNotice('[AI Space messages] You have 2 new messages'), 'AI Space delivered messages');
  assert.equal(systemNotice('[AI Space] You have a new message'), 'AI Space reminder');
  assert.equal(systemNotice('Hello'), null);
  const sentAt = Date.parse('2026-01-01T10:00:00Z');
  const typed = [{ id: 'u', role: 'user' as const, content: 'line one line two', timestamp: '2026-01-01T10:00:03Z', state: 'recorded' as const, truncated: false }];
  assert.equal(promptLanded(typed, 'line one\nline two', sentAt), true);
  assert.equal(promptLanded(typed, 'line one\nline two', sentAt + 60_000), false, 'an older identical prompt does not count');
});

console.log(`\n${passed} passed`);
