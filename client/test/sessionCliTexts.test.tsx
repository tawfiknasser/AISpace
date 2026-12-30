import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlowProvider } from '@xyflow/react';
import SessionNode from '../src/components/nodes/SessionNode';
import AgentPanel from '../src/components/panels/AgentPanel';
import SessionContextPanel from '../src/components/panels/SessionContextPanel';
import SessionsPanel from '../src/components/panels/SessionsPanel';
import { TodoForm } from '../src/components/panels/TodoPanel';
import ConversationLiveMessages from '../src/components/sessions/ConversationLiveMessages';
import { ActivitySnapshot } from '../src/components/sessions/SessionActivityView';
import SessionCliPicker from '../src/components/sessions/SessionCliPicker';
import { loadDefaultCli } from '../src/hooks/useCli';
import { emptyTodoDraft } from '../src/lib/projects/todos';
import { resumeCommand } from '../src/lib/projects/scheduledAgents';
import type { ActivityEvent, SessionActivity } from '../src/lib/sessions/sessionActivity';
import { useStore } from '../src/lib/state/store';
import type { LiveConversation, Session, SessionCli } from '../src/types';

let checks = 0;
async function check(name: string, run: () => void | Promise<void>) {
  await run();
  checks++;
  console.log(`  PASS  ${name}`);
}

const session = (extra: Partial<Session> = {}): Session => ({
  id: 's1', name: 'Alpha', tab_id: 'tab-1', kind: 'session', status: 'idle', agents: [], plugins: [], machine_id: null,
  position_x: 0, position_y: 0, copilot_session_id: null, container_id: null, permission_mode: 'workspace_tools', ...extra,
} as unknown as Session);
const linked = { copilot_session_id: '12345678-aaaa', branch: 'main', branch_source: 'copilot' } as Partial<Session>;
const seed = (state: Partial<ReturnType<typeof useStore.getState>>) => {
  useStore.setState(state);
  Object.assign(useStore.getInitialState(), useStore.getState());
};
const show = (current: Session, element: React.ReactElement, live = false) => {
  seed({
    sessions: [current], activeSessionId: current.id, activeTabId: 'tab-1', showAgentPanel: true, sessionsPanelOpen: true,
    subagents: live ? { [current.id]: { live: true, running: 0, violations: [], subagents: [] } as any } : {},
  });
  return renderToStaticMarkup(<ReactFlowProvider>{element}</ReactFlowProvider>);
};
const card = (current: Session, live = false) => show(current, React.createElement(SessionNode as any, { id: current.id, data: { session: current } }), live);
const COPILOT_CLIS = [undefined, 'copilot'] as (SessionCli | undefined)[];

await check('a session card names its own CLI', () => {
  for (const cli of COPILOT_CLIS) {
    const html = card(session({ ...linked, cli }), true);
    assert.match(html, />Copilot live</);
    assert.match(html, /title="Branch recorded by Copilot"/);
    assert.match(html, /aria-label="Open this chat in Copilot CLI"/);
    assert.doesNotMatch(html, /cli-badge/, 'Copilot cards stay as they were');
    assert.match(card(session({ cli })), /aria-label="Start this session in Copilot CLI"/);
  }
  const claude = card(session({ ...linked, cli: 'claude' }));
  assert.match(claude, />Claude linked</);
  assert.match(claude, /title="Branch recorded by Claude"/);
  assert.match(claude, /aria-label="Open this chat in Claude Code"/);
  assert.match(claude, /title="This session runs Claude Code instead of GitHub Copilot CLI\."/);
  assert.match(card(session({ cli: 'claude' })), /aria-label="Start this session in Claude Code"/);
});

await check('the sessions list names the CLI of each row, and its filter covers every CLI', () => {
  const copilot = show(session(linked), <SessionsPanel />, true);
  assert.match(copilot, /title="Branch recorded by Copilot"/);
  assert.match(copilot, /title="Copilot attached"/);
  assert.match(copilot, /AI attached only/);
  const claude = show(session({ ...linked, cli: 'claude' }), <SessionsPanel />, true);
  assert.match(claude, /title="Branch recorded by Claude"/);
  assert.match(claude, /title="Claude attached"/);
  assert.doesNotMatch(claude, /Copilot/);
});

await check('the session manager links Copilot conversations by hand and says that Claude ones link by themselves', () => {
  const copilot = show(session(), <AgentPanel />);
  assert.match(copilot, />Copilot Session</);
  assert.match(copilot, /Link Copilot Session/);
  assert.match(show(session(linked), <AgentPanel />), /aria-label="Unlink the Copilot session"/);
  const claude = show(session({ cli: 'claude' }), <AgentPanel />);
  assert.match(claude, />Claude Session</);
  assert.match(claude, /Links by itself when Claude first runs/);
  assert.doesNotMatch(claude, /Copilot/);
  assert.match(show(session({ ...linked, cli: 'claude' }), <AgentPanel />), /aria-label="Unlink the Claude session"/);
});

await check('the session panel talks about the session\'s own CLI', () => {
  // Sessions open on Chat; a document opens on the overview.
  const overview = (current: Session) => show({ ...current, kind: 'document' }, <SessionContextPanel />);
  const copilot = overview(session());
  assert.match(copilot, /have a bound Copilot conversation yet/);
  assert.match(copilot, />Copilot work</);
  assert.match(copilot, /Link one from the Session Manager/);
  assert.match(copilot, /Status, agents, Copilot work, usage and sub-agents/);
  const claude = overview(session({ cli: 'claude' }));
  assert.match(claude, /have a bound Claude conversation yet/);
  assert.match(claude, />Claude work</);
  assert.match(claude, /No Claude session is bound yet\. What it has been doing shows here once it runs\./);
  assert.match(claude, /Status, agents, Claude work, usage and sub-agents/);
  assert.doesNotMatch(claude, /Copilot (work|conversation|session)|Link one from/);
});

await check('live messages and activity name the CLI that wrote them', () => {
  const live = {
    scope: 'selected_session', status: 'available', reason: null, partial: false, truncated: false, warnings: [],
    messages: [{ id: 'm', role: 'assistant', content: 'Hi', state: 'recorded', timestamp: null, truncated: false }],
  } as unknown as LiveConversation;
  const author = (cli?: SessionCli) => renderToStaticMarkup(<ConversationLiveMessages live={live} cli={cli} />);
  assert.match(author(), /Copilot · Recorded live/);
  assert.match(author('claude'), /Claude · Recorded live/);

  const activity = (source: ActivityEvent['source']) => ({
    linked: true, status: 'available', partial: false, truncated: false, warnings: [], privacyNotice: '',
    limits: { maxEvents: 1, maxReadBytes: 1048576, maxFieldChars: 1, maxDetailBytes: 1024 },
    events: [{ id: 'e', sequence: 1, source, kind: 'turn', timestamp: '2026-01-01T12:00:00Z', title: 'Turn', detail: '', state: 'completed', toolName: null }],
  }) as unknown as SessionActivity;
  const events = (cli: SessionCli, source: ActivityEvent['source'] = cli) => renderToStaticMarkup(<ActivitySnapshot activity={activity(source)} cli={cli} />);
  assert.match(events('copilot'), /Copilot event stream/);
  assert.match(events('copilot'), /bounded Copilot read window/);
  assert.match(events('claude'), /Claude event stream/);
  assert.match(events('claude'), /bounded Claude read window/);
  assert.match(events('claude', 'manager'), />AI Space</);
  assert.doesNotMatch(events('claude', 'manager'), /event stream/);

  const timeline = fs.readFileSync(new URL('../src/components/sessions/ContextTimeline.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(timeline, /\bCopilot\b/, 'the saved conversation takes the name from the session');
  assert.match(timeline, /<ConversationLiveMessages live=\{live\} cli=\{session\.cli\} \/>/);
});

await check('the CLI picker gives setup help for Claude and no outdated limits', () => {
  const picker = (extra: Partial<Session>) => renderToStaticMarkup(<SessionCliPicker session={session(extra)} />);
  assert.match(picker({}), />You can change this until the first conversation starts\.</);
  const claude = picker({ cli: 'claude' });
  assert.match(claude, /Install it and sign in first\. You can change this until the first conversation starts\./);
  assert.doesNotMatch(claude, /in the background|flows/);
  assert.match(picker({ machine_id: 'm1' }), /<option value="claude" disabled="">/);
  assert.match(picker({ captain: true }), /aria-label="Session CLI"/, 'the Captain can choose too');
  assert.match(picker({ copilot_app_managed: 1 }), /Copilot App sessions always run GitHub Copilot CLI\./);
});

await check('a to-do prompt says which CLI will open', async () => {
  const useDefault = async (cli: SessionCli) => {
    // The answer also carries the local capability, which the first request asks for.
    (globalThis as any).fetch = async () => new Response(JSON.stringify({
      capability: 'test-capability', header: 'X-CLI-Manager-Capability',
      realtimeProtocol: 'cli-manager.realtime.v1', realtimeCapabilityPrefix: 'cli-manager.capability.',
      cli, claudeModel: null,
    }), { headers: { 'Content-Type': 'application/json' } });
    await loadDefaultCli();
  };
  const form = (machineId: string | null) => renderToStaticMarkup(<TodoForm submitLabel="Add" onSubmit={async () => {}}
    initial={{ ...emptyTodoDraft('tab-1', null), action: 'prompt', machineId }} />);
  await useDefault('copilot');
  assert.match(form(null), /a terminal opens with Copilot already working on it/);
  await useDefault('claude');
  assert.match(form(null), /a terminal opens with Claude already working on it/);
  assert.match(form('m1'), /a terminal opens with Copilot already working on it/, 'other machines run Copilot');
});

await check('a scheduled run is continued with the CLI that ran it', () => {
  const run = { copilotSessionId: 'abc', cwd: '/tmp/my work' };
  assert.equal(resumeCommand(run), 'cd "/tmp/my work" && copilot --resume abc');
  assert.equal(resumeCommand({ ...run, cli: 'claude' }), 'cd "/tmp/my work" && claude --resume abc');
  assert.equal(resumeCommand({ ...run, copilotSessionId: null }), null);
});

console.log(`\n${checks} session CLI text checks passed`);
