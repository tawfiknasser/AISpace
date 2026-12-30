import type { PermissionMode, Session, SessionCli } from '../../types';
import { SESSION_CLI_INFO, sessionCliName } from './sessionCli';

export interface PermissionOption {
  value: PermissionMode;
  label: string;
  shortLabel: string;
  /** In the words of the CLI that will run; null while it is not known yet. */
  description: (cli: SessionCli | null) => string;
  risk: 'safe' | 'experimental' | 'elevated' | 'full';
  capabilities: {
    tools: string;
    websites: string;
    outsideWorkspace: string;
  };
}

export const PERMISSION_OPTIONS: PermissionOption[] = [
  {
    value: 'ask',
    label: 'Confirm sensitive actions',
    shortLabel: 'Confirm actions',
    description: (cli) => `${cli ? sessionCliName(cli) : 'The AI'} asks before sensitive commands, edits, websites, or access outside its workspace.`,
    risk: 'safe',
    capabilities: {
      tools: 'Ask first',
      websites: 'Ask first',
      outsideWorkspace: 'Ask first',
    },
  },
  {
    value: 'assisted',
    label: 'Automatic safety review',
    shortLabel: 'Safety review',
    description: () => 'An experimental safety judge evaluates permission requests automatically.',
    risk: 'experimental',
    capabilities: {
      tools: 'Auto-reviewed',
      websites: 'Auto-reviewed',
      outsideWorkspace: 'Auto-reviewed',
    },
  },
  {
    value: 'workspace_tools',
    label: 'Workspace access',
    shortLabel: 'Workspace',
    description: () => 'Commands and edits run without approval; websites, temporary files, and outside paths remain protected.',
    risk: 'elevated',
    capabilities: {
      tools: 'Allowed',
      websites: 'Ask first',
      outsideWorkspace: 'Restricted',
    },
  },
  {
    value: 'workspace_tools_network',
    label: 'Workspace and internet',
    shortLabel: 'Workspace + internet',
    description: () => 'Commands, edits, and websites run without approval; temporary files and outside paths remain protected.',
    risk: 'elevated',
    capabilities: {
      tools: 'Allowed',
      websites: 'Allowed',
      outsideWorkspace: 'Restricted',
    },
  },
  {
    value: 'full_access',
    label: 'Full computer access',
    shortLabel: 'Full access',
    description: (cli) => `${cli ? `Equivalent to ${SESSION_CLI_INFO[cli].fullAccessFlag}: u` : 'U'}nrestricted tools, filesystem paths, and websites.`,
    risk: 'full',
    capabilities: {
      tools: 'Allowed',
      websites: 'Allowed',
      outsideWorkspace: 'Allowed',
    },
  },
];

export function permissionOption(mode: PermissionMode): PermissionOption {
  return PERMISSION_OPTIONS.find((option) => option.value === mode) ?? PERMISSION_OPTIONS[0];
}

export function hasManagedTerminalRuntime(session: Session): boolean {
  return session.copilot_app_managed === 0 &&
    session.terminal_runtime_state !== undefined &&
    session.terminal_runtime_state !== 'inactive';
}

export function hasPendingPermissionChanges(session: Session): boolean {
  if (!hasManagedTerminalRuntime(session) || session.active_permission_mode === null) return false;
  return session.permission_mode !== session.active_permission_mode ||
    session.no_ask_user !== session.active_no_ask_user;
}

export function isSessionLiveForProjectClose(session: Session): boolean {
  return session.status !== 'idle' || hasManagedTerminalRuntime(session);
}
