import fs from 'fs';
import os from 'os';
import path from 'path';
import { findClaudeTranscript } from './claude-history';
import type { SessionCli } from './session-cli';

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface LogLocation {
  root: string;
  directory: string;
  file: string;
}

const LOCATORS: Record<SessionCli, (sessionId: string, stateDir?: string) => LogLocation | null> = {
  copilot: (sessionId, stateDir) => {
    const root = path.resolve(stateDir
      || process.env.CLI_MANAGER_SESSION_STATE_DIR
      || path.join(os.homedir(), '.copilot', 'session-state'));
    const directory = path.join(root, sessionId);
    return { root, directory, file: path.join(directory, 'events.jsonl') };
  },
  // Until Claude saves the conversation there is nothing to watch; the server's 3-second check reports its first turn.
  claude: (sessionId) => {
    const transcript = findClaudeTranscript(sessionId);
    if (!transcript) return null;
    try {
      const directory = fs.realpathSync(path.dirname(transcript));
      return { root: path.dirname(directory), directory, file: path.join(directory, path.basename(transcript)) };
    } catch {
      return null;
    }
  },
};

/**
 * Directory watches miss writes to already-open logs on macOS. Keep at most
 * three metadata-only watches for the conversation selected by one UI socket.
 */
export function watchConversationSession(
  sessionId: string,
  onChange: () => void,
  options: { cli?: SessionCli; stateDir?: string; debounceMs?: number; onError?: (error: Error) => void } = {}
): { close(): void } {
  const location = SESSION_ID.test(sessionId) ? LOCATORS[options.cli ?? 'copilot'](sessionId, options.stateDir) : null;
  if (!location) return { close() {} };
  const { root, directory, file } = location;
  const watches = new Map<string, { identity: string; watcher: fs.FSWatcher }>();
  let timer: NodeJS.Timeout | null = null;
  let closed = false;
  const signal = () => {
    if (closed || timer) return;
    timer = setTimeout(() => {
      timer = null;
      if (!closed) onChange();
    }, options.debounceMs ?? 40);
  };
  const identity = (target: string, isDirectory: boolean): string | null => {
    try {
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink() || fs.realpathSync(target) !== target
        || (isDirectory ? !stat.isDirectory() : !stat.isFile())) return null;
      return `${stat.dev}:${stat.ino}`;
    } catch {
      return null;
    }
  };
  const synchronize = () => {
    if (closed) return;
    const desired = new Map<string, string>();
    const rootIdentity = identity(root, true);
    if (rootIdentity) {
      desired.set(root, rootIdentity);
      const directoryIdentity = identity(directory, true);
      if (directoryIdentity) {
        desired.set(directory, directoryIdentity);
        const fileIdentity = identity(file, false);
        if (fileIdentity) desired.set(file, fileIdentity);
      }
    }
    for (const [target, entry] of watches) {
      if (desired.get(target) === entry.identity) continue;
      entry.watcher.close();
      watches.delete(target);
    }
    for (const [target, expected] of desired) {
      if (watches.has(target)) continue;
      try {
        const watcher = fs.watch(target, (_event, filename) => {
          const name = filename?.toString();
          if (target === root && name && name !== path.basename(directory)) return;
          if (target === directory && name && name !== path.basename(file)) return;
          synchronize();
          signal();
        });
        if (identity(target, target !== file) !== expected) {
          watcher.close();
          signal();
          continue;
        }
        watches.set(target, { identity: expected, watcher });
        watcher.on('error', (error) => {
          watcher.close();
          if (watches.get(target)?.watcher === watcher) watches.delete(target);
          if (!closed) options.onError?.(error);
          signal();
        });
      } catch (error) {
        options.onError?.(error as Error);
      }
    }
  };
  synchronize();
  return {
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      for (const { watcher } of watches.values()) watcher.close();
      watches.clear();
    },
  };
}
