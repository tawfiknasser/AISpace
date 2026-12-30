/**
 * Reading Claude Code transcripts: one JSON object per line, only ever added to
 * while a conversation runs.
 *
 * Transcripts grow to tens of megabytes, so every reader keeps its place in the
 * file and is handed only the lines added since its last read.
 */
import fs from 'fs';
import path from 'path';

const CHUNK = 1 << 20;
const MAX_LINE_BYTES = 64 * CHUNK;
/** Bytes before the reading position that must still match, or the file was rewritten. */
const MARK_BYTES = 64;
const EMPTY = Buffer.alloc(0);

export class TranscriptTail {
  private identity = '';
  private offset = 0;
  private rest = EMPTY;
  private mark = EMPTY;

  /** Whether the last line is still being written. */
  get incomplete(): boolean {
    return this.rest.length > 0;
  }

  /**
   * Hands over each line added since the last read. `onRestart` runs first when
   * the file was replaced and everything read before no longer counts.
   */
  read(file: string, onLine: (line: string) => void, onRestart: () => void): { size: number; modifiedMs: number } | null {
    let handle: number;
    try {
      handle = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    } catch {
      return null;
    }
    try {
      const stat = fs.fstatSync(handle);
      if (!stat.isFile()) return null;
      const identity = `${stat.dev}:${stat.ino}`;
      if (this.identity && (identity !== this.identity || stat.size < this.offset || !this.matchesMark(handle))) {
        this.offset = 0;
        this.rest = this.mark = EMPTY;
        onRestart();
      }
      this.identity = identity;
      const buffer = Buffer.alloc(Math.min(CHUNK, stat.size - this.offset));
      while (this.offset < stat.size) {
        const read = fs.readSync(handle, buffer, 0, Math.min(buffer.length, stat.size - this.offset), this.offset);
        if (!read) break;
        this.offset += read;
        this.take(buffer.subarray(0, read), onLine);
      }
      return { size: stat.size, modifiedMs: stat.mtimeMs };
    } finally {
      fs.closeSync(handle);
    }
  }

  private matchesMark(handle: number): boolean {
    const found = Buffer.alloc(this.mark.length);
    fs.readSync(handle, found, 0, found.length, this.offset - found.length);
    return found.equals(this.mark);
  }

  private take(added: Buffer, onLine: (line: string) => void): void {
    this.mark = Buffer.from(Buffer.concat([this.mark, added.subarray(-MARK_BYTES)]).subarray(-MARK_BYTES));
    const data = this.rest.length ? Buffer.concat([this.rest, added]) : added;
    let start = 0;
    for (let end = data.indexOf(10); end >= 0; end = data.indexOf(10, start)) {
      if (end > start) onLine(data.toString('utf8', start, end));
      start = end + 1;
    }
    const rest = data.subarray(start);
    // A last line without its line break counts once it is whole; until then it waits here.
    if (rest[rest.length - 1] === 125 && parseTranscriptLine(rest.toString('utf8'))) {
      onLine(rest.toString('utf8'));
      this.rest = EMPTY;
    } else {
      this.rest = rest.length > MAX_LINE_BYTES ? EMPTY : Buffer.from(rest);
    }
  }
}

export function parseTranscriptLine(line: string): Record<string, any> | null {
  try {
    const entry = JSON.parse(line);
    return entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : null;
  } catch {
    return null;
  }
}

export interface ClaudeBlock {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: any;
  tool_use_id?: string;
  is_error?: boolean;
  content?: unknown;
}

export function claudeBlocks(content: unknown): ClaudeBlock[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? content.filter((block): block is ClaudeBlock => !!block && typeof block === 'object') : [];
}

/** The plain text of a message; thinking is never part of it. */
export function claudeText(content: unknown): string {
  return claudeBlocks(content).filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text!).join('\n').trim();
}

/** Slash commands, their output and similar wrappers are not prompts the user typed. */
export function isClaudeWrapper(text: string): boolean {
  return /^<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|bash-input|bash-stdout|bash-stderr)>/.test(text);
}

export function isClaudeInterruption(text: string): boolean {
  return /^\[Request interrupted by user/.test(text);
}

/** The tools that start a sub-agent: `Agent`, called `Task` by older versions. */
export function isClaudeAgentTool(name: unknown): boolean {
  return name === 'Agent' || name === 'Task';
}

export interface ClaudeTaskNotification {
  toolCallId: string | null;
  failed: boolean;
  summary: string;
  result: string | null;
}

/** Claude tells itself about finished background work with a `<task-notification>` prompt nobody typed. */
export function claudeTaskNotification(text: unknown): ClaudeTaskNotification | null {
  if (typeof text !== 'string' || !text.startsWith('<task-notification>')) return null;
  // The result is free text that may contain tags of its own, so the other fields are read from before it.
  const resultAt = text.indexOf('<result>');
  const head = resultAt < 0 ? text : text.slice(0, resultAt);
  const field = (name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(head)?.[1].trim() ?? null;
  const resultEnd = text.lastIndexOf('</result>');
  return {
    toolCallId: field('tool-use-id'),
    failed: field('status') !== 'completed',
    summary: /<summary>([\s\S]*?)<\/summary>/.exec(head)?.[1].trim() ?? '',
    result: resultAt >= 0 && resultEnd > resultAt ? text.slice(resultAt + '<result>'.length, resultEnd).trim() : null,
  };
}

export interface ClaudeSubagentFile {
  agentId: string;
  file: string;
  size: number;
  modifiedMs: number;
}

/** Each sub-agent's own transcript, saved in a folder next to the conversation's. */
export function claudeSubagentFiles(transcript: string): ClaudeSubagentFile[] {
  const folder = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents');
  let names: string[];
  try { names = fs.readdirSync(folder); } catch { return []; }
  return names.flatMap((name) => {
    const agentId = /^agent-([\w-]+)\.jsonl$/.exec(name)?.[1];
    if (!agentId) return [];
    const file = path.join(folder, name);
    try {
      const stat = fs.lstatSync(file);
      return stat.isFile() ? [{ agentId, file, size: stat.size, modifiedMs: stat.mtimeMs }] : [];
    } catch {
      return [];
    }
  });
}
