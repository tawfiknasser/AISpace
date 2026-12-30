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

/** Where each CLI looks for skills, in a session's workspace and in a repository. */
export const SKILLS_DIR: Record<SessionCli, string> = { copilot: '.github/skills', claude: '.claude/skills' };

export function isSessionCli(value: unknown): value is SessionCli {
  return typeof value === 'string' && (SESSION_CLIS as readonly string[]).includes(value);
}

/** The session's CLI; sessions saved before the choice existed run Copilot. */
export function sessionCli(session: { cli?: SessionCli | null } | null | undefined): SessionCli {
  return session?.cli ?? 'copilot';
}

/** Why the CLI's process could not start, in words that say what to do. */
export function cliStartError(cli: SessionCli | null | undefined, error: NodeJS.ErrnoException): string {
  const { label, name, command } = SESSION_CLI_NAMES[cli ?? 'copilot'];
  return error.code === 'ENOENT'
    ? `Could not start ${name}: install ${label} and make sure \`${command}\` is on the PATH AI Space runs with.`
    : `Could not start ${name}: ${error.message}`;
}

/** The CLI's name inside a sentence, for messages about one session. */
export function cliName(cli: SessionCli | null | undefined): string {
  return SESSION_CLI_NAMES[cli ?? 'copilot'].name;
}
