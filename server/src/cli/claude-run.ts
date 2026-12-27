/** Background Claude Code runs (`claude -p`): arguments and output. */
import {
  buildClaudePermissionArgs, buildCopilotPluginArgs, type CopilotPermissionSettings,
} from '../nodes/sessions/terminal-status';
import { claudeConversationExists } from './claude-history';

const MAX_OUTPUT = 512 * 1024;
const MAX_EVENT_LINE = 16 * 1024 * 1024;

export interface ClaudeBackgroundOptions {
  prompt: string;
  /** The conversation to start or continue; null lets Claude pick a new id. */
  conversationId: string | null;
  permissions: CopilotPermissionSettings;
  agentSlug?: string | null;
  pluginDirs?: readonly string[];
  modelArgs?: readonly string[];
  /** `stream-json` for turns AI Space follows live, `text` for flow steps that keep only the answer. */
  output?: 'stream-json' | 'text';
}

/**
 * Nobody can approve anything in the background, and Claude refuses whatever
 * would need a prompt. "Workspace access" therefore runs under Claude's own
 * automatic review (its edits-only mode would refuse every command), with the
 * web tools off unless the session's level includes the internet.
 */
function backgroundPermissionArgs(permissions: CopilotPermissionSettings): string[] {
  const workspace = permissions.mode === 'workspace_tools' || permissions.mode === 'workspace_tools_network';
  const args = buildClaudePermissionArgs(
    workspace ? { ...permissions, mode: 'assisted' } : permissions, { nonInteractive: true },
  );
  if (permissions.mode === 'workspace_tools' && !(permissions.allowedUrls?.length)) args.push('--disallowedTools', 'WebFetch', 'WebSearch');
  return args;
}

export function projectFolderNote(dirs: readonly string[]): string | null {
  if (!dirs.length) return null;
  return `The project you work on is in: ${dirs.map((dir) => JSON.stringify(dir)).join(', ')}. ` +
    'Your current folder is only your AI Space workspace. Before working on the project, read the CLAUDE.md in its folder if there is one.';
}

export function buildClaudeBackgroundArgs(options: ClaudeBackgroundOptions): string[] {
  const { conversationId } = options;
  const resume = claudeConversationExists(conversationId, true);
  const note = projectFolderNote(options.permissions.allowedPaths ?? []);
  return [
    '-p',
    ...(options.output === 'text' ? ['--output-format', 'text'] : ['--output-format', 'stream-json', '--verbose']),
    ...(conversationId ? [resume ? '--resume' : '--session-id', conversationId] : []),
    ...(options.agentSlug && !resume ? ['--agent', options.agentSlug] : []),
    ...buildCopilotPluginArgs(options.pluginDirs ?? []),
    ...(options.modelArgs ?? []),
    ...(note ? ['--append-system-prompt', note] : []),
    ...backgroundPermissionArgs(options.permissions),
    '--', options.prompt,
  ];
}

/** Reads Claude's stream-json events and keeps the final answer. */
export function createClaudeOutputReader(onActivity: (text: string) => void, onSession: (id: string) => void) {
  let pending = '';
  let result: any = null;
  const handle = (line: string) => {
    if (!line.trim()) return;
    let event: any;
    try { event = JSON.parse(line); } catch { return; }
    if (!event || typeof event !== 'object') return;
    if (event.type === 'system' && event.subtype === 'init' && typeof event.session_id === 'string') onSession(event.session_id);
    if (event.type === 'assistant' && !event.parent_tool_use_id && Array.isArray(event.message?.content)) {
      for (const block of event.message.content) {
        if (block?.type !== 'tool_use') continue;
        const input = block.input ?? {};
        const detail = [input.description, input.command, input.file_path, input.pattern, input.query].find((value) => typeof value === 'string');
        onActivity(`${block.name}${detail ? `: ${detail}` : ''}`.slice(0, 200));
      }
    }
    if (event.type === 'result') result = event;
  };
  return {
    push(chunk: string) {
      pending += chunk;
      let index: number;
      while ((index = pending.indexOf('\n')) >= 0) {
        handle(pending.slice(0, index));
        pending = pending.slice(index + 1);
      }
      if (pending.length > MAX_EVENT_LINE) throw new Error('A single Claude event exceeded 16 MB.');
    },
    end(): string {
      handle(pending);
      pending = '';
      if (!result) throw new Error('Claude stopped before finishing.');
      const text = typeof result.result === 'string' ? result.result.trim() : '';
      if (result.is_error || (result.subtype && result.subtype !== 'success')) {
        throw new Error(text || `Claude could not finish (${result.subtype ?? 'error'}).`);
      }
      if (!text) throw new Error('Claude finished without a report.');
      return text.slice(0, MAX_OUTPUT);
    },
  };
}
