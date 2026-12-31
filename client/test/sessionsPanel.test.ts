import { useStore } from '../src/lib/state/store';
import type { Session } from '../src/types';

let failed = 0;
let total = 0;

function check(name: string, ok: boolean) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

const initialState = useStore.getInitialState();
const session: Session = {
  id: 'session-1',
  name: 'Session',
  status: 'idle',
  shell: '/bin/zsh',
  copilot_session_id: null,
  terminal_window_id: null,
  container_id: null,
  tab_id: 'project-1',
  position_x: 0,
  position_y: 0,
  created_at: '',
  updated_at: '',
  agents: [],
};

const unrelatedUpdates: [string, () => void][] = [
  ['loading sessions', () => useStore.getState().setSessions([session])],
  ['refreshing tabs', () => useStore.getState().setTabs([])],
  ['switching tabs', () => useStore.getState().setActiveTab('project-1')],
  ['selecting a session', () => useStore.getState().setActiveSession(session.id)],
  ['focusing a session', () => useStore.getState().focusSession(session.id)],
  ['updating session status', () => useStore.getState().updateSession({ ...session, status: 'running' })],
  ['opening Agent Flow', () => useStore.getState().setShowFlowPanel(true)],
  ['opening project settings', () => useStore.getState().setShowTabSettings(true)],
  ['changing filters', () => useStore.getState().setFilters({ search: 'Session' })],
  ['resetting filters', () => useStore.getState().resetFilters()],
  ['changing grouping', () => useStore.getState().setGrouping('status')],
  ['removing a session', () => useStore.getState().removeSession(session.id)],
];

function checkUnrelatedUpdates(open: boolean) {
  for (const [name, update] of unrelatedUpdates) {
    update();
    check(
      `${name} preserves the ${open ? 'expanded' : 'collapsed'} sessions panel`,
      useStore.getState().sessionsPanelOpen === open
    );
  }
}

check('a fresh application starts with the sessions panel collapsed',
  useStore.getState().sessionsPanelOpen === false);
checkUnrelatedUpdates(false);

useStore.getState().setSessionsPanelOpen(true);
check('the sessions panel can be explicitly expanded',
  useStore.getState().sessionsPanelOpen === true);
checkUnrelatedUpdates(true);
check('manual expansion does not change the fresh-start default',
  useStore.getInitialState().sessionsPanelOpen === false);

useStore.getState().setSessionsPanelOpen(false);
check('the sessions panel can be explicitly collapsed again',
  useStore.getState().sessionsPanelOpen === false);
checkUnrelatedUpdates(false);

useStore.getState().openMessages('session-1');
check('opening messages shows the Messages tab of the left panel for that session',
  useStore.getState().sessionsPanelOpen && useStore.getState().sessionsPanelTab === 'messages'
  && useStore.getState().messagesSessionId === 'session-1');

useStore.setState(initialState, true);

console.log(`\n${total - failed}/${total} sessions-panel checks passed`);
if (failed > 0) process.exit(1);
