import type { SessionCli } from '../../types';

interface SessionCliInfo {
  /** Product name, for choices and setup help. */
  label: string;
  /** Name inside a sentence: "Claude is still working". */
  name: string;
  /** The program people type in a terminal. */
  command: string;
  description: string;
}

/** Everything the interface says about each CLI. Never write a CLI's name directly in a component. */
export const SESSION_CLI_INFO: Record<SessionCli, SessionCliInfo> = {
  copilot: {
    label: 'GitHub Copilot CLI',
    name: 'Copilot',
    command: 'copilot',
    description: 'Also runs on other connected computers.',
  },
  claude: {
    label: 'Claude Code',
    name: 'Claude',
    command: 'claude',
    description: 'Runs on this computer. Install it and sign in first.',
  },
};

export const SESSION_CLI_OPTIONS = (Object.keys(SESSION_CLI_INFO) as SessionCli[])
  .map((value) => ({ value, ...SESSION_CLI_INFO[value] }));

/** Product name: "Claude Code". */
export function sessionCliLabel(cli: SessionCli | undefined | null): string {
  return SESSION_CLI_INFO[cli ?? 'copilot'].label;
}

/** Name inside a sentence: "Claude". */
export function sessionCliName(cli: SessionCli | undefined | null): string {
  return SESSION_CLI_INFO[cli ?? 'copilot'].name;
}
