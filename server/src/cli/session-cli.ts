/** The coding CLIs a session can run, and what AI Space calls them. */

export const SESSION_CLIS = ['copilot', 'claude'] as const;
export type SessionCli = typeof SESSION_CLIS[number];

export interface SessionCliNames {
  /** Product name, for choices and setup help. */
  label: string;
  /** Name inside a sentence: "Copilot is still working". */
  name: string;
  /** The program on PATH. */
  command: string;
}

export const SESSION_CLI_NAMES: Record<SessionCli, SessionCliNames> = {
  copilot: { label: 'GitHub Copilot CLI', name: 'Copilot', command: 'copilot' },
  claude: { label: 'Claude Code', name: 'Claude', command: 'claude' },
};

export function isSessionCli(value: unknown): value is SessionCli {
  return typeof value === 'string' && (SESSION_CLIS as readonly string[]).includes(value);
}

/** The session's CLI; sessions saved before the choice existed run Copilot. */
export function sessionCli(session: { cli?: SessionCli | null } | null | undefined): SessionCli {
  return session?.cli ?? 'copilot';
}

/** The CLI's name inside a sentence, for messages about one session. */
export function cliName(cli: SessionCli | null | undefined): string {
  return SESSION_CLI_NAMES[cli ?? 'copilot'].name;
}
