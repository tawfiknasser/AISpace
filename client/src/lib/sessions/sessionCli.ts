import type { SessionCli } from '../../types';

interface SessionCliInfo {
  /** Product name, for choices and setup help. */
  label: string;
  /** The same without its maker, for short texts. */
  shortLabel: string;
  /** Name inside a sentence: "Claude is still working". */
  name: string;
  /** The program people type in a terminal. */
  command: string;
  description: string;
  /** Whether it can run on other connected computers. */
  remote: boolean;
  /** Reasoning efforts its command line accepts; which ones work depends on the model. */
  reasoningEfforts: string[];
  /** Whether it can pick the model itself ("auto"). */
  autoModel: boolean;
  /** The flag that turns off every permission check. */
  fullAccessFlag: string;
  /** What one AI request costs: "Each request may use AI credits." */
  requestCost: string;
  /** The full event log of an AI review run; null when the CLI does not save those runs. */
  reviewEventLog: ((id: string) => string) | null;
}

/** Everything the interface says about each CLI. Never write a CLI's name directly in a component. */
export const SESSION_CLI_INFO: Record<SessionCli, SessionCliInfo> = {
  copilot: {
    label: 'GitHub Copilot CLI',
    shortLabel: 'Copilot CLI',
    name: 'Copilot',
    command: 'copilot',
    description: 'Also runs on other connected computers.',
    remote: true,
    reasoningEfforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    autoModel: true,
    fullAccessFlag: '--yolo',
    requestCost: 'may use AI credits',
    reviewEventLog: (id) => `~/.copilot/session-state/${id}/events.jsonl`,
  },
  claude: {
    label: 'Claude Code',
    shortLabel: 'Claude Code',
    name: 'Claude',
    command: 'claude',
    description: 'Runs on this computer. Install it and sign in first.',
    remote: false,
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    autoModel: false,
    fullAccessFlag: '--dangerously-skip-permissions',
    requestCost: 'counts toward your Claude usage',
    reviewEventLog: null,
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
