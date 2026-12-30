import { getClaudeSubagentSummary } from './claude-subagents';
import { getSubagentSummary, type SubagentSummary } from './copilot-events';
import { sessionCli, type SessionCli } from './session-cli';

const READERS: Record<SessionCli, (conversationId: string) => SubagentSummary> = {
  copilot: getSubagentSummary,
  claude: getClaudeSubagentSummary,
};

/** The sub-agents of a session's conversation, from the log its CLI writes. */
export function readSubagentSummary(session: { cli?: SessionCli | null; copilot_session_id: string | null }): SubagentSummary {
  return session.copilot_session_id
    ? READERS[sessionCli(session)](session.copilot_session_id)
    : { live: false, running: 0, completed: 0, failed: 0, subagents: [] };
}
