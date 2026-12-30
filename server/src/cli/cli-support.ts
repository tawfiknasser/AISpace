/** What AI Space can and cannot do yet for sessions that run Claude Code. */

import type { SessionCli } from './session-cli';

/** Short names Claude Code accepts for the latest model of each family. */
export const CLAUDE_MODEL_ALIASES = ['opus', 'sonnet', 'haiku', 'fable'];

export function isClaudeModel(value: string): boolean {
  return CLAUDE_MODEL_ALIASES.includes(value) || /^claude-[\w.-]+$/.test(value);
}

/** The CLI that sessions on other machines and in codespaces run. */
export const REMOTE_CLI: SessionCli = 'copilot';

export const CLAUDE_REMOTE_UNSUPPORTED =
  'Claude Code sessions run on this computer only for now. Pick "This computer", or use GitHub Copilot CLI for this session.';

export const CLI_LOCKED =
  'The CLI can only be changed before the session starts its first conversation. Fork it or create a new session to use another CLI.';
