import React from 'react';
import fs from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import CreateSessionDialog from '../src/components/dialogs/CreateSessionDialog';
import {
  hasManagedTerminalRuntime,
  hasPendingPermissionChanges,
  isSessionLiveForProjectClose,
  permissionOption,
  PERMISSION_OPTIONS,
} from '../src/lib/sessions/sessionPermissions';
import { hasPendingPluginChanges } from '../src/lib/sessions/sessionPlugins';
import type { Session } from '../src/types';

let failed = 0;
let total = 0;
function check(name: string, ok: boolean) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

const session = (overrides: Partial<Session> = {}): Session => ({
  id: 'session-1',
  name: 'Worker',
  status: 'idle',
  shell: '/bin/zsh',
  copilot_session_id: null,
  copilot_workspace_id: null,
  copilot_app_managed: 0,
  terminal_window_id: null,
  terminal_runtime_state: 'inactive',
  terminal_launch_generation: 0,
  terminal_launch_started_at: null,
  terminal_runtime_id: null,
  terminal_process_id: null,
  terminal_process_started_at: null,
  permission_mode: 'ask',
  no_ask_user: 0,
  active_permission_mode: null,
  active_no_ask_user: null,
  container_id: null,
  tab_id: null,
  branch: null,
  branch_source: null,
  branch_repository: null,
  branch_repo_path: null,
  position_x: 0,
  position_y: 0,
  created_at: '',
  updated_at: '',
  agents: [],
  plugins: [],
  active_plugins: null,
  ...overrides,
});

check('all five permission presets are presented', PERMISSION_OPTIONS.length === 5);
check('full access names the flag of the CLI that runs',
  permissionOption('full_access').description('copilot').includes('--yolo')
  && permissionOption('full_access').description('claude').includes('--dangerously-skip-permissions'));
check('idle sessions never report pending launch changes',
  !hasPendingPermissionChanges(session({ permission_mode: 'full_access' })));
check('flow status alone never masquerades as an active native permission launch',
  !hasPendingPermissionChanges(session({
    status: 'running',
    permission_mode: 'workspace_tools',
    active_permission_mode: 'ask',
    active_no_ask_user: 0,
    terminal_runtime_state: 'inactive',
  })));
check('matching active settings are not pending',
  !hasPendingPermissionChanges(session({
    status: 'running',
    terminal_runtime_state: 'waiting',
    active_permission_mode: 'ask',
    active_no_ask_user: 0,
  })));
check('permission changes during a run are pending',
  hasPendingPermissionChanges(session({
    status: 'running',
    terminal_runtime_state: 'running',
    permission_mode: 'workspace_tools',
    active_permission_mode: 'ask',
    active_no_ask_user: 0,
  })));
check('working-style changes during a run are pending',
  hasPendingPermissionChanges(session({
    status: 'waiting',
    terminal_runtime_state: 'waiting',
    no_ask_user: 1,
    active_permission_mode: 'ask',
    active_no_ask_user: 0,
  })));
check('native runtime truth remains live even if a stale generic status says idle',
  hasManagedTerminalRuntime(session({
    status: 'idle',
    terminal_runtime_state: 'waiting',
  })));
check('project close uses the same runtime truth as permission display',
  isSessionLiveForProjectClose(session({
    status: 'idle',
    terminal_runtime_state: 'starting',
  })));
check('externally managed sessions never expose native active permissions',
  !hasManagedTerminalRuntime(session({
    copilot_app_managed: 1,
    terminal_runtime_state: 'running',
  })) &&
  !hasPendingPermissionChanges(session({
    copilot_app_managed: 1,
    terminal_runtime_state: 'running',
    permission_mode: 'full_access',
    active_permission_mode: 'ask',
    active_no_ask_user: 0,
  })));

const teamPlugin = { key: 'src/team-tools', source_id: 'src', name: 'team-tools' };
check('plugins on a closed terminal are not pending',
  !hasPendingPluginChanges(session({ plugins: [teamPlugin] })));
check('plugins launched as attached are not pending',
  !hasPendingPluginChanges(session({ terminal_runtime_state: 'running', plugins: [teamPlugin], active_plugins: ['src/team-tools'] })));
check('attaching a plugin to a running terminal needs a restart',
  hasPendingPluginChanges(session({ terminal_runtime_state: 'running', plugins: [teamPlugin], active_plugins: [] })));
check('detaching a plugin from a running terminal needs a restart',
  hasPendingPluginChanges(session({ terminal_runtime_state: 'running', plugins: [], active_plugins: ['src/team-tools'] })));
const pluginLibrary = [{
  id: 'src', kind: 'git' as const, name: 'hub', location: '', ref: null, checkout_path: '',
  last_synced_at: null, last_error: null, created_at: '',
  plugins: [{ key: 'src/team-tools', source_id: 'src', name: 'team-tools', description: null, version: null, path: '', skills: [] }],
}];
check('an attached plugin missing from the library does not keep a restart notice',
  !hasPendingPluginChanges(session({
    terminal_runtime_state: 'running',
    plugins: [teamPlugin, { key: 'src/gone', source_id: 'src', name: 'gone' }],
    active_plugins: ['src/team-tools'],
  }), pluginLibrary));
check('Copilot-app-managed sessions never show a plugin restart notice',
  !hasPendingPluginChanges(session({ copilot_app_managed: 1, terminal_runtime_state: 'running', plugins: [teamPlugin], active_plugins: [] })));

const createDialogMarkup = renderToStaticMarkup(React.createElement(
  CreateSessionDialog,
  { defaultName: 'Session 4', tabId: 'project-tab', onClose: () => undefined }
));
check('create dialog presents working style independently from every permission preset',
  createDialogMarkup.includes('Working style')
  && createDialogMarkup.includes('Interactive')
  && createDialogMarkup.includes('Independent')
  && PERMISSION_OPTIONS.every((option) => createDialogMarkup.includes(option.label)));

const toolbarSource = fs.readFileSync(
  new URL('../src/components/graph/Toolbar.tsx', import.meta.url),
  'utf8'
);
check('toolbar opens the permission dialog in the active project',
  toolbarSource.includes('<CreateSessionDialog')
  && toolbarSource.includes('tabId={activeTabId ?? undefined}')
  && toolbarSource.includes('defaultName={`Session ${tabSessions.length + 1}`}'));

const createDialogSource = fs.readFileSync(
  new URL('../src/components/dialogs/CreateSessionDialog.tsx', import.meta.url),
  'utf8'
);
check('full access creation requires an explicit risk confirmation',
  createDialogSource.includes("permissionMode !== 'full_access' || fullAccessConfirmed")
  && createDialogSource.includes('I understand this session can modify files anywhere'));

const contextPanelSource = fs.readFileSync(
  new URL('../src/components/panels/SessionContextPanel.tsx', import.meta.url),
  'utf8'
);
check('mirrored Copilot App sessions are labeled and permission controls are disabled',
  contextPanelSource.includes('Externally managed by GitHub Copilot')
  && contextPanelSource.includes('permissionSaving || externallyManaged')
  && contextPanelSource.includes('AI Space cannot enforce permission edits'));
check('workspace presets explain that temporary files stay protected',
  permissionOption('workspace_tools').description('copilot').includes('temporary files')
  && permissionOption('workspace_tools_network').description('copilot').includes('temporary files'));

console.log(`\n${total - failed}/${total} permission UI checks passed`);
process.exit(failed === 0 ? 0 : 1);
