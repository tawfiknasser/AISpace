/** What AI Space can and cannot do yet for sessions that run Claude Code. */

/** Short names Claude Code accepts for the latest model of each family. */
export const CLAUDE_MODEL_ALIASES = ['opus', 'sonnet', 'haiku', 'fable'];

export function isClaudeModel(value: string): boolean {
  return CLAUDE_MODEL_ALIASES.includes(value) || /^claude-[\w.-]+$/.test(value);
}

export const CLAUDE_REMOTE_UNSUPPORTED =
  'Claude Code sessions run on this computer only for now. Pick "This computer", or use GitHub Copilot CLI for this session.';

export const CLI_LOCKED =
  'The CLI can only be changed before the session starts its first conversation. Fork it or create a new session to use another CLI.';
