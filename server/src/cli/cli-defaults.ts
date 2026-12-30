import fs from 'fs';
import path from 'path';
import { dataRoot } from '../db/data-root';
import { isClaudeModel } from './cli-support';
import { SESSION_CLI_NAMES, isSessionCli, type SessionCli } from './session-cli';

/**
 * Optional defaults for new sessions, read from `<data folder>/defaults.json`:
 *
 *   { "cli": "claude", "claudeModel": "claude-opus-5-6", "projectDirs": ["/Users/me/My Game"] }
 *
 * Without `cli` new sessions run GitHub Copilot CLI, or Claude Code when that is
 * the only one installed.
 */
export interface CliDefaults {
  cli: SessionCli;
  /** Model for Claude sessions that did not pick a Claude model themselves; null uses Claude Code's own default. */
  claudeModel: string | null;
  /** Folders every new Claude session may work in, besides its own workspace. */
  projectDirs: string[];
}

const RECHECK_INSTALLED_MS = 60_000;
const installed = new Map<string, { found: boolean; at: number }>();

/**
 * Whether the CLI's program is on PATH. Only looks at the folders, never starts
 * it, and remembers the answer for a minute so a new install is still noticed.
 */
export function isCliInstalled(cli: SessionCli): boolean {
  const searchPath = process.env.PATH ?? '';
  const key = `${cli}\0${searchPath}`;
  const known = installed.get(key);
  if (known && Date.now() - known.at < RECHECK_INSTALLED_MS) return known.found;
  const windows = process.platform === 'win32';
  const extensions = windows ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';') : [''];
  const found = searchPath.split(path.delimiter).filter(Boolean).some((dir) => extensions.some((extension) => {
    const file = path.join(dir, SESSION_CLI_NAMES[cli].command + extension);
    try {
      fs.accessSync(file, windows ? fs.constants.F_OK : fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch { return false; }
  }));
  installed.set(key, { found, at: Date.now() });
  return found;
}

function installedDefaultCli(): SessionCli {
  return !isCliInstalled('copilot') && isCliInstalled('claude') ? 'claude' : 'copilot';
}

export function cliDefaults(): CliDefaults {
  let raw: any = null;
  const file = path.join(dataRoot(), 'defaults.json');
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error: any) {
    if (error?.code !== 'ENOENT') console.warn(`[cli] Ignoring ${file}: ${error?.message ?? error}`);
  }
  return {
    cli: isSessionCli(raw?.cli) ? raw.cli : installedDefaultCli(),
    claudeModel: typeof raw?.claudeModel === 'string' && isClaudeModel(raw.claudeModel) ? raw.claudeModel : null,
    projectDirs: Array.isArray(raw?.projectDirs)
      ? raw.projectDirs.filter((dir: unknown): dir is string => typeof dir === 'string' && path.isAbsolute(dir))
      : [],
  };
}
