import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlowProvider } from '@xyflow/react';
import { useStore } from '../src/lib/state/store';
import MachinesPanel, { PairingSteps, RemoteAccessCard } from '../src/components/panels/MachinesPanel';
import SessionMachinePicker from '../src/components/sessions/SessionMachinePicker';
import SessionNode from '../src/components/nodes/SessionNode';
import SessionsPanel from '../src/components/panels/SessionsPanel';
import CreateSessionDialog from '../src/components/dialogs/CreateSessionDialog';
import { handleWebSocketMessage } from '../src/hooks/useWebSocket';
import type { Machine, RemoteAccessStatus, Session } from '../src/types';

let passed = 0;
function check(name: string, test: () => void) {
  test();
  passed++;
  console.log(`  PASS  ${name}`);
}

const session = (id: string, name: string, machineId: string | null = null): Session => ({
  id, name, tab_id: 'tab-1', kind: 'session', status: 'idle', agents: [], plugins: [], machine_id: machineId,
  position_x: 0, position_y: 0, copilot_session_id: null, container_id: null,
} as unknown as Session);

const machine = (id: string, name: string, extra: Partial<Machine> = {}): Machine => ({
  id, name, online: false, last_seen_at: null, created_at: '2026-01-01T00:00:00Z', info: {},
  running: 0, queued: 0, sessions: 0, ...extra,
});

const status = (extra: Partial<RemoteAccessStatus> = {}): RemoteAccessStatus => ({
  installed: true, version: '1.0', signedIn: true, user: 'me@example.com', signIn: null, enabled: false,
  tunnelId: null, url: null, hosting: 'off', error: null, gatewayPort: 3002, ...extra,
});

const seed = (state: Partial<ReturnType<typeof useStore.getState>>) => {
  useStore.setState(state);
  Object.assign(useStore.getInitialState(), useStore.getState());
};

const win = machine('m1', 'Windows box', {
  online: true, sessions: 2, running: 1,
  info: { platform: 'win32', hostname: 'WINBOX', copilot: '1.0.0' },
});
const linux = machine('m2', 'Build server', { last_seen_at: new Date(Date.now() - 2 * 3600_000).toISOString(), info: { platform: 'linux' } });

check('realtime snapshots and machine updates fill the store', () => {
  seed({ machines: [] });
  useStore.getState().applyRealtimeSnapshot({
    sessions: [], agents: [], contextLinks: [], customDefinitions: [], containers: [], tabs: [], skills: [], repos: [],
    projectTemplates: [], flows: [], subagents: {}, machines: [win],
  });
  assert.deepEqual(useStore.getState().machines.map((m) => m.id), ['m1']);
  handleWebSocketMessage({ type: 'machines:updated', machines: [win, linux] } as never);
  assert.deepEqual(useStore.getState().machines.map((m) => m.id), ['m1', 'm2']);
  useStore.getState().openMachines();
  assert.equal(useStore.getState().activeRightPanel, 'machines');
});

check('the Machines panel lists machines with state, OS and work', () => {
  seed({ machines: [win, linux], activeRightPanel: 'machines', collapsedRightPanels: {} });
  const html = renderToStaticMarkup(<MachinesPanel />);
  assert.match(html, /aria-label="Machine Windows box"/);
  assert.match(html, /Online · Windows \(WINBOX\)/);
  assert.match(html, /2 sessions · 1 running/);
  assert.match(html, /Offline · last seen 2 h ago · Linux/);
  assert.match(html, /Copilot CLI not found there/, 'a machine without Copilot is flagged');
  assert.match(html, />Add machine</);
});

check('remote access shows install, sign-in and on/off states', () => {
  const noop = () => {};
  const render = (value: RemoteAccessStatus) =>
    renderToStaticMarkup(<RemoteAccessCard status={value} onStatus={noop} onError={noop} />);
  assert.match(render(status({ installed: false })), /brew install --cask devtunnel/);
  assert.match(render(status({ signedIn: false })), />Sign in with Microsoft</);
  assert.match(render(status({ signedIn: false, signIn: { message: 'Enter the code', url: 'https://microsoft.com/devicelogin', code: 'ABC123' } })), /ABC123/);
  const on = render(status({ enabled: true, hosting: 'on' }));
  assert.match(on, /checked=""/);
  assert.match(on, /Private tunnel/);
  assert.match(render(status({ enabled: true, hosting: 'error', error: 'Tunnel failed' })), /Tunnel failed/);
});

check('pairing steps show the command and warn when it only works locally', () => {
  const pairing = { code: 'x', url: 'http://127.0.0.1:3002', local: true, commands: { unix: 'curl unix-cmd', windows: 'iwr windows-cmd' } };
  const html = renderToStaticMarkup(<PairingSteps name="Windows box" pairing={pairing} onDone={() => {}} />);
  assert.match(html, /iwr windows-cmd/, 'Windows command is shown first');
  assert.match(html, /only works on this computer/);
  assert.doesNotMatch(renderToStaticMarkup(<PairingSteps name="x" pairing={{ ...pairing, local: false }} onDone={() => {}} />), /only works on this computer/);
});

check('a session can pick where it runs', () => {
  seed({ machines: [win, linux] });
  const local = renderToStaticMarkup(<SessionMachinePicker session={session('a', 'Alpha')} />);
  assert.match(local, /<option value="" selected="">This computer<\/option>/);
  assert.match(local, /Windows box · online · Windows/);
  const remote = renderToStaticMarkup(<SessionMachinePicker session={session('a', 'Alpha', 'm1')} />);
  assert.match(remote, /<option value="m1" selected="">/);
  assert.match(remote, /start this session on that machine/);
  assert.match(renderToStaticMarkup(<SessionMachinePicker session={session('a', 'Alpha', 'gone')} />), /Removed machine/);
});

check('creating a session offers where it runs', () => {
  seed({ machines: [win, linux] });
  const html = renderToStaticMarkup(<CreateSessionDialog defaultName="New" onClose={() => {}} />);
  assert.match(html, /aria-label="Runs on"/);
  assert.match(html, /<option value="" selected="">This computer<\/option>/);
  assert.match(html, /Windows box · online · Windows/);
  assert.match(html, /Build server · offline · Linux/);
  assert.doesNotMatch(html, /First prompt/, 'the first prompt appears only after picking a machine');
  seed({ machines: [] });
  const none = renderToStaticMarkup(<CreateSessionDialog defaultName="New" onClose={() => {}} />);
  assert.doesNotMatch(none, /aria-label="Runs on"/);
  assert.match(none, /Runs on this computer\.[\s\S]*Connect another computer/);
});

check('a session that confirms sensitive actions explains why it cannot go remote', () => {
  seed({ machines: [win] });
  const asking = { ...session('s9', 'Asker'), permission_mode: 'ask' } as Session;
  const html = renderToStaticMarkup(<SessionMachinePicker session={asking} />);
  assert.match(html, /<option value="m1" disabled="">Windows box/);
  assert.match(html, /first change its permission level/);
  const allowed = renderToStaticMarkup(<SessionMachinePicker session={{ ...asking, permission_mode: 'workspace_tools' } as Session} />);
  assert.doesNotMatch(allowed, /disabled=""/);
  const claude = renderToStaticMarkup(<SessionMachinePicker session={{ ...asking, permission_mode: 'workspace_tools', cli: 'claude' } as Session} />);
  assert.match(claude, /<option value="m1" disabled="">Windows box/);
  assert.match(claude, /Claude Code sessions run on this computer only\./);
});

check('a remote session card carries a clear Remote flag and opens its terminal on the machine', () => {
  seed({ machines: [{ ...win, terminals: ['e'] }, { ...linux, online: false }], sessions: [session('a', 'Alpha', 'm1'), session('b', 'Beta'), session('c', 'Gamma', 'm2'), session('d', 'Delta', 'gone')] });
  const card = (s: Session) => renderToStaticMarkup(
    <ReactFlowProvider>{React.createElement(SessionNode as any, { id: s.id, data: { session: s } })}</ReactFlowProvider>,
  );
  const remote = card(session('a', 'Alpha', 'm1'));
  assert.match(remote, /aria-label="Runs on Windows box, online"/);
  assert.match(remote, />Remote<\/span>[\s\S]*Windows box · Windows[\s\S]*online/);
  assert.match(remote, /border-sky-500/);
  assert.match(remote, /aria-label="Open in a Copilot terminal on Windows box"/);
  assert.doesNotMatch(remote, /Copilot CLI|data-remote-terminal/, 'no local terminal action and no open badge');
  const open = card(session('e', 'Echo', 'm1'));
  assert.match(open, /data-remote-terminal[^>]*>[\s\S]*terminal open/);
  assert.match(open, /aria-label="Close its Copilot terminal on Windows box"/);
  assert.match(card(session('c', 'Gamma', 'm2')), /Build server · Linux[\s\S]*offline/);
  assert.match(card(session('d', 'Delta', 'gone')), /machine removed[\s\S]*removed/);
  const local = card(session('b', 'Beta'));
  assert.doesNotMatch(local, /data-remote-flag|Runs on|border-sky/);
  assert.match(local, /Copilot CLI/);
  seed({ sessionsPanelOpen: true, activeTabId: 'tab-1' });
  const list = renderToStaticMarkup(<SessionsPanel />);
  assert.match(list, /title="Remote session on Windows box"[^>]*>Remote</);
  assert.equal((list.match(/>Remote</g) ?? []).length, 3, 'only the three remote sessions are tagged');
});

console.log(`\n${passed} machines UI checks passed`);
