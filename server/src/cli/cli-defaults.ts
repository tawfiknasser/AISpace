import fs from 'fs';
import path from 'path';
import { dataRoot } from '../db/data-root';
import { isClaudeModel } from './cli-support';
import type { SessionCli } from './session-cli';

/**
 * Optional defaults for new sessions, read from `<data folder>/defaults.json`:
 *
 *   { "cli": "claude", "claudeModel": "claude-opus-5-6", "projectDirs": ["/Users/me/My Game"] }
 *
 * Without the file everything works as before (GitHub Copilot CLI by default).
 */
export interface CliDefaults {
  cli: SessionCli;
  /** Model for Claude sessions that did not pick a Claude model themselves; null uses Claude Code's own default. */
  claudeModel: string | null;
  /** Folders every new Claude session may work in, besides its own workspace. */
  projectDirs: string[];
}

export function cliDefaults(): CliDefaults {
  let raw: any = null;
  const file = path.join(dataRoot(), 'defaults.json');
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error: any) {
    if (error?.code !== 'ENOENT') console.warn(`[cli] Ignoring ${file}: ${error?.message ?? error}`);
  }
  return {
    cli: raw?.cli === 'claude' ? 'claude' : 'copilot',
    claudeModel: typeof raw?.claudeModel === 'string' && isClaudeModel(raw.claudeModel) ? raw.claudeModel : null,
    projectDirs: Array.isArray(raw?.projectDirs)
      ? raw.projectDirs.filter((dir: unknown): dir is string => typeof dir === 'string' && path.isAbsolute(dir))
      : [],
  };
}
