/**
 * Deriving a session's status from its terminal process tree.
 *
 * Terminal's `busy` flag is useless for an agent session: Copilot is a
 * long-running foreground process, so `busy` stays true from launch to exit.
 * The tab's process list is the real signal — a tool the agent shells out to
 * appears as an extra process after `copilot`:
 *
 *   login, -zsh, copilot          -> Copilot is at its prompt   -> 'waiting'
 *   login, -zsh, copilot, caffeinate -> keep-awake helper only  -> 'waiting'
 *   login, -zsh, copilot, bash    -> Copilot is executing       -> 'running'
 *   login, -zsh                   -> bare shell prompt          -> 'waiting'
 *   login, -zsh, sleep            -> shell running a command    -> 'running'
 */

import { cliDefaults } from '../../cli/cli-defaults';
import { isClaudeModel } from '../../cli/cli-support';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { SessionCli } from '../../cli/session-cli';

const SHELL_PROCESSES = new Set([
  'login', 'zsh', '-zsh', 'bash', '-bash', 'sh', '-sh',
  'fish', '-fish', 'tcsh', '-tcsh', 'csh', '-csh',
]);

const AGENT_PROCESSES = new Set(['copilot', 'claude', 'claude.exe']);

/** Claude Code's native installer names its binary after the version, for example `2.1.336`. */
function isAgentProcess(name: string): boolean {
  return AGENT_PROCESSES.has(name) || /^\d+\.\d+\.\d+$/.test(name);
}

/**
 * Helpers Copilot keeps alive while it sits at its prompt. They are not work:
 * Copilot starts `caffeinate -dis -w <its pid>` to keep the Mac awake.
 */
const AGENT_HELPER_PROCESSES = new Set(['caffeinate']);

/**
 * What an AI Space message listener runs: a shell running listen.sh, curl
 * holding the request open, and sleep between retries. They are not work.
 */
const LISTENER_PROCESSES = new Set([...SHELL_PROCESSES, 'curl', 'sleep']);
const WINDOWS_LISTENER_PROCESSES = ['powershell.exe', 'pwsh.exe', 'curl.exe', 'cmd.exe'];

export type LiveStatus = 'running' | 'waiting';

const SAFE_CLI_IDENTIFIER = /^[A-Za-z0-9_-]+$/;

export type PermissionMode =
  | 'ask'
  | 'assisted'
  | 'workspace_tools'
  | 'workspace_tools_network'
  | 'full_access';

export interface CopilotPermissionSettings {
  mode: PermissionMode;
  noAskUser: boolean;
  allowedPaths?: readonly string[];
  allowedUrls?: readonly string[];
}

export interface CopilotPermissionArgsOptions {
  nonInteractive?: boolean;
}

export class CopilotPermissionPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CopilotPermissionPolicyError';
  }
}

function configuredValues(values: readonly string[] | undefined): string[] {
  return [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))];
}

/**
 * Canonical mapping from an AI Space permission policy to Copilot CLI flags.
 *
 * Prompt mode requires automatic tool handling. Interactive approval therefore
 * cannot be represented faithfully and is rejected instead of being elevated.
 * Assisted approval remains enforceable because the safety judge takes
 * precedence over the required prompt-mode tool flag.
 */
export function buildCopilotPermissionArgs(
  permissions: CopilotPermissionSettings,
  options: CopilotPermissionArgsOptions = {}
): string[] {
  const nonInteractive = options.nonInteractive === true;
  if (nonInteractive && permissions.mode === 'ask') {
    throw new CopilotPermissionPolicyError(
      'Confirm sensitive actions requires an interactive Copilot session and cannot run in an ' +
      'unattended agent flow. Change this session to Automatic safety review, Workspace access, ' +
      'Workspace and internet, or Full computer access before starting the flow.'
    );
  }

  const args: string[] = [];
  switch (permissions.mode) {
    case 'ask':
      break;
    case 'assisted':
      // Copilot CLI 1.0.122+ exits when --assisted-approval is passed to an
      // interactive terminal, so terminals switch with ASSISTED_SWITCH_PROMPT.
      if (nonInteractive) args.push('--allow-all-tools', '--experimental', '--assisted-approval');
      break;
    case 'workspace_tools':
      args.push('--allow-all-tools', '--disallow-temp-dir');
      break;
    case 'workspace_tools_network':
      args.push('--allow-all-tools', '--allow-all-urls', '--disallow-temp-dir');
      break;
    case 'full_access':
      args.push('--allow-all');
      break;
  }

  if (permissions.mode !== 'full_access') {
    for (const allowedPath of configuredValues(permissions.allowedPaths)) {
      args.push('--add-dir', allowedPath);
    }
  }
  if (
    permissions.mode !== 'full_access' &&
    permissions.mode !== 'workspace_tools_network'
  ) {
    for (const allowedUrl of configuredValues(permissions.allowedUrls)) {
      args.push('--allow-url', allowedUrl);
    }
  }
  if (permissions.noAskUser) args.push('--no-ask-user');
  return args;
}

/** Load each attached plugin for this Copilot process only. */
export function buildCopilotPluginArgs(pluginDirs: readonly string[] = []): string[] {
  return configuredValues(pluginDirs).flatMap((dir) => ['--plugin-dir', dir]);
}

/**
 * The same AI Space permission policy as Claude Code flags.
 *
 * Claude has no separate "ask the user" switch, so noAskUser is left to the
 * session's instructions. Variadic flags (--add-dir, --allowedTools) must be
 * followed by `--` before a positional prompt; buildClaudeLaunchArgs does that.
 */
export function buildClaudePermissionArgs(
  permissions: CopilotPermissionSettings,
  options: CopilotPermissionArgsOptions = {}
): string[] {
  if (options.nonInteractive === true && permissions.mode === 'ask') {
    throw new CopilotPermissionPolicyError(
      'Confirm sensitive actions needs someone at the terminal, so it cannot run unattended. ' +
      'Pick another permission level for this session first.'
    );
  }
  const args: string[] = [];
  const allowedTools: string[] = [];
  switch (permissions.mode) {
    case 'ask':
      break;
    case 'assisted':
      args.push('--permission-mode', 'auto');
      break;
    case 'workspace_tools':
      args.push('--permission-mode', 'acceptEdits');
      break;
    case 'workspace_tools_network':
      args.push('--permission-mode', 'acceptEdits');
      allowedTools.push('WebFetch', 'WebSearch');
      break;
    case 'full_access':
      args.push('--dangerously-skip-permissions');
      break;
  }
  if (permissions.mode !== 'full_access') {
    const dirs = configuredValues(permissions.allowedPaths);
    if (dirs.length) args.push('--add-dir', ...dirs);
  }
  if (permissions.mode !== 'full_access' && permissions.mode !== 'workspace_tools_network') {
    for (const url of configuredValues(permissions.allowedUrls)) {
      let host = url;
      try { host = new URL(url.includes('://') ? url : `https://${url}`).hostname; } catch { /* keep as typed */ }
      if (/^[A-Za-z0-9.*-]+$/.test(host)) allowedTools.push(`WebFetch(domain:${host})`);
    }
  }
  if (allowedTools.length) args.push('--allowedTools', ...allowedTools);
  return args;
}

/** Claude Code's model flag. Only Claude models apply; dots become dashes (claude-opus-4.5 → claude-opus-4-5). */
export function claudeModelArgs(session: { model?: string | null; reasoning_effort?: string | null } | null | undefined): string[] {
  if (!session) return [];
  const args: string[] = [];
  const own = session.model?.trim();
  const model = own && isClaudeModel(own) ? own : cliDefaults().claudeModel;
  if (model) args.push('--model', model.replace(/\./g, '-'));
  const effort = session.reasoning_effort;
  if (effort && ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) args.push('--effort', effort);
  return args;
}

export interface ClaudeLaunchOptions {
  agentSlug?: string | null;
  /** The conversation id AI Space keeps for this session (a UUID). */
  conversationId: string;
  /** True when Claude already saved this conversation, so it is resumed. */
  resume: boolean;
  permissions?: CopilotPermissionSettings;
  pluginDirs?: readonly string[];
  initialPrompt?: string | null;
  modelArgs?: readonly string[];
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Claude Code arguments for an interactive terminal, resuming the conversation when it exists. */
export function buildClaudeLaunchArgs(options: ClaudeLaunchOptions): string[] {
  if (!UUID_PATTERN.test(options.conversationId)) throw new Error('Claude Code needs a UUID conversation id.');
  const args: string[] = options.resume
    ? ['--resume', options.conversationId]
    : ['--session-id', options.conversationId];
  if (!options.resume && options.agentSlug && SAFE_CLI_IDENTIFIER.test(options.agentSlug)) {
    args.push('--agent', options.agentSlug);
  }
  args.push(...buildClaudePermissionArgs(options.permissions ?? { mode: 'ask', noAskUser: false }));
  args.push(...buildCopilotPluginArgs(options.pluginDirs ?? []));
  args.push(...(options.modelArgs ?? []));
  const prompt = options.initialPrompt?.trim();
  if (prompt) args.push('--', prompt);
  return args;
}

/** A shell-safe Claude Code invocation. */
export function buildClaudeLaunchCommand(options: ClaudeLaunchOptions): string {
  return ['claude', ...buildClaudeLaunchArgs(options)].map(shellQuote).join(' ');
}

/** Turns on Automatic safety review inside an interactive Copilot terminal. */
export const ASSISTED_SWITCH_PROMPT = '/permissions assisted';

export type CopilotPersistedPermissionMode = 'off' | 'auto' | 'on';

/**
 * The permission mode a Copilot conversation resumes with: the last
 * `session.permissions_changed` event ('auto' is assisted, 'on' is allow-all).
 */
export function readCopilotPermissionMode(
  copilotSessionId?: string | null,
  stateDir = path.join(process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot'), 'session-state'),
): CopilotPersistedPermissionMode | null {
  if (!copilotSessionId || !SAFE_CLI_IDENTIFIER.test(copilotSessionId)) return null;
  let text: string;
  try {
    text = fs.readFileSync(path.join(stateDir, copilotSessionId, 'events.jsonl'), 'utf8');
  } catch {
    return null;
  }
  let end = text.length;
  while (end > 0) {
    const at = text.lastIndexOf('"session.permissions_changed"', end - 1);
    if (at < 0) return null;
    const start = text.lastIndexOf('\n', at) + 1;
    const lineEnd = text.indexOf('\n', at);
    try {
      const event = JSON.parse(text.slice(start, lineEnd < 0 ? undefined : lineEnd));
      const mode = event?.data?.allowAllPermissionMode;
      if (event?.type === 'session.permissions_changed' && (mode === 'off' || mode === 'auto' || mode === 'on')) return mode;
    } catch { /* a partly written line */ }
    end = start - 1;
  }
  return null;
}

export interface CopilotLaunchOptions {
  /** The resumed conversation already uses Automatic safety review. */
  assistedActive?: boolean;
  /** Copilot has not saved this conversation yet: start it under its id instead of resuming it. */
  newConversation?: boolean;
}

/** Whether Copilot has saved this conversation, so `--resume` can open it. */
export function isCopilotConversationSaved(
  copilotSessionId: string,
  stateDir = process.env.CLI_MANAGER_SESSION_STATE_DIR
    || path.join(process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot'), 'session-state'),
): boolean {
  if (!SAFE_CLI_IDENTIFIER.test(copilotSessionId)) return false;
  return fs.existsSync(path.join(stateDir, copilotSessionId, 'events.jsonl'));
}

/**
 * The prompt an interactive terminal starts with. An assisted session that is
 * not yet in assisted mode switches first; its own prompt can't also run then.
 */
export function interactiveFirstPrompt(
  permissions: Pick<CopilotPermissionSettings, 'mode'>,
  initialPrompt?: string | null,
  options: CopilotLaunchOptions = {},
): string | null {
  if (permissions.mode === 'assisted' && !options.assistedActive) return ASSISTED_SWITCH_PROMPT;
  return initialPrompt?.trim() || null;
}

/** Build Copilot arguments, resuming retained history when possible. */
export function buildCopilotLaunchArgs(
  agentSlug?: string | null,
  copilotSessionId?: string | null,
  permissions: CopilotPermissionSettings = { mode: 'ask', noAskUser: false },
  pluginDirs: readonly string[] = [],
  initialPrompt?: string | null,
  modelArgs: readonly string[] = [],
  options: CopilotLaunchOptions = {}
): string[] {
  const args: string[] = [];
  const conversationId = copilotSessionId && SAFE_CLI_IDENTIFIER.test(copilotSessionId) ? copilotSessionId : null;
  if (conversationId && !options.newConversation) {
    args.push(`--resume=${conversationId}`);
  } else if (agentSlug && SAFE_CLI_IDENTIFIER.test(agentSlug)) {
    args.push('--agent', agentSlug);
  }
  // A new conversation gets the id AI Space already linked to its card.
  if (conversationId && options.newConversation) args.push(`--session-id=${conversationId}`);
  args.push(...buildCopilotPermissionArgs(permissions));
  args.push(...buildCopilotPluginArgs(pluginDirs));
  args.push(...modelArgs);
  // Interactive mode that starts by running this prompt.
  const prompt = interactiveFirstPrompt(permissions, initialPrompt, options);
  if (prompt) args.push('-i', prompt);
  return args;
}

/**
 * Text typed into a terminal: line breaks become \n, other control characters
 * (which act as keys such as ^U "clear line" even inside quotes) are dropped.
 */
export function cleanTypedText(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, '');
}

const NAMED_ESCAPES: Record<string, string> = { '\n': '\\n', '\r': '\\r', '\t': '\\t' };

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:=@%+,-]+$/.test(value)) return value;
  // Terminal types the command, so a line break would end it and other control
  // characters act as keys. Such text uses $'...' quoting (bash and zsh), where
  // they are written as escapes and stay on one line.
  if (/[\u0000-\u001F\u007F]/.test(value)) {
    const escaped = value
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/[\u0000-\u001F\u007F]/g, (char) => NAMED_ESCAPES[char] ?? `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`);
    return `$'${escaped}'`;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function appleScriptQuote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Build a shell-safe Copilot invocation, resuming retained history when possible. */
export function buildCopilotLaunchCommand(
  agentSlug?: string | null,
  copilotSessionId?: string | null,
  permissions: CopilotPermissionSettings = { mode: 'ask', noAskUser: false },
  pluginDirs: readonly string[] = [],
  initialPrompt?: string | null,
  modelArgs: readonly string[] = [],
  options: CopilotLaunchOptions = {}
): string {
  return ['copilot', ...buildCopilotLaunchArgs(agentSlug, copilotSessionId, permissions, pluginDirs, initialPrompt, modelArgs, options)]
    .map(shellQuote)
    .join(' ');
}

const SAFE_WINDOWS_RUNTIME_ID = /^[A-Za-z0-9_-]+$/;

function assertWindowsRuntimeId(runtimeId: string): void {
  if (!SAFE_WINDOWS_RUNTIME_ID.test(runtimeId)) {
    throw new Error('Invalid Windows Terminal runtime id.');
  }
}

function powershellQuote(value: string): string {
  // PowerShell also treats the curly single quotes as quote characters.
  return `'${value.replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&')}'`;
}

/** Generate a unique, argument-safe Windows Terminal identity for one launch. */
export function buildWindowsTerminalRuntimeId(
  sessionId: string,
  launchToken: string
): string {
  const safeSessionId = sessionId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48) || 'session';
  const safeToken = launchToken.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
  if (!safeToken) throw new Error('Invalid Windows Terminal launch token.');
  return `AIGraph-${safeSessionId}-${safeToken}`;
}

/** Build an argument-safe Windows Terminal command for a session workspace. */
export function buildWindowsTerminalArgs(
  runtimeId: string,
  title: string,
  workspaceDir: string,
  copilotArgs: readonly string[],
  executable: SessionCli = 'copilot'
): string[] {
  assertWindowsRuntimeId(runtimeId);
  const argumentList = copilotArgs.map(powershellQuote).join(', ');
  const command = [
    `$env:AIGRAPH_MANAGED_RUNTIME_ID = ${powershellQuote(runtimeId)}`,
    `$copilotArgs = @(${argumentList})`,
    `& ${executable} @copilotArgs`,
    'if ($null -eq $LASTEXITCODE) { exit 0 } else { exit $LASTEXITCODE }',
  ].join('; ');
  return [
    '-w', runtimeId,
    'new-tab',
    '--title', title,
    '--suppressApplicationTitle',
    '--startingDirectory', workspaceDir,
    'powershell.exe', '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-Command', command,
  ];
}

/** Focus the named Windows Terminal window used for a session. */
export function buildWindowsTerminalFocusArgs(runtimeId: string): string[] {
  assertWindowsRuntimeId(runtimeId);
  return ['-w', runtimeId, 'focus-tab', '-t', '0'];
}

export interface NativeTerminalLaunch {
  executable: string;
  args: string[];
  runtimeId?: string;
}

export interface NativeTerminalLaunchOptions {
  platform: NodeJS.Platform;
  sessionId: string;
  launchToken: string;
  sessionName: string;
  workspaceDir: string;
  copilotArgs: readonly string[];
  copilotCommand: string;
}

/** Build the AppleScript used to launch and identify one exact Terminal session. */
export function buildMacTerminalScript(
  sessionName: string,
  workspaceDir: string,
  copilotCommand: string
): string {
  const title = sessionName.replace(/["\\]/g, '');
  const command = [
    `cd ${shellQuote(workspaceDir)}`,
    `echo ${shellQuote(`── AI Space: ${title} ──`)}`,
    copilotCommand,
  ].join(' && ');

  return [
    'tell application "Terminal"',
    '  activate',
    `  set launchedTab to do script ${appleScriptQuote(command)}`,
    // Terminal tabs have no containing-window property, so resolve the returned
    // tab by its unique tty instead of consulting mutable window ordering.
    '  set launchedTTY to tty of launchedTab',
    `  set custom title of launchedTab to ${appleScriptQuote(title)}`,
    '  set windowId to 0',
    '  repeat with candidateWindow in windows',
    '    repeat with candidateTab in tabs of candidateWindow',
    '      if (tty of candidateTab) is launchedTTY then',
    '        set windowId to id of candidateWindow',
    '        exit repeat',
    '      end if',
    '    end repeat',
    '    if windowId is not 0 then exit repeat',
    '  end repeat',
    '  if windowId is 0 then error "Could not find launched Terminal window"',
    '  return windowId as text',
    'end tell',
  ].join('\n');
}

/** Build a platform-specific native-terminal launch without inspecting the host OS. */
export function buildNativeTerminalLaunch(
  options: NativeTerminalLaunchOptions
): NativeTerminalLaunch {
  if (options.platform === 'win32') {
    const runtimeId = buildWindowsTerminalRuntimeId(
      options.sessionId,
      options.launchToken
    );
    return {
      executable: 'wt.exe',
      args: buildWindowsTerminalArgs(
        runtimeId,
        options.sessionName,
        options.workspaceDir,
        options.copilotArgs
      ),
      runtimeId,
    };
  }
  if (options.platform === 'darwin') {
    return {
      executable: 'osascript',
      args: ['-e', buildMacTerminalScript(
        options.sessionName,
        options.workspaceDir,
        options.copilotCommand
      )],
    };
  }
  throw new Error('Managed terminal launch is supported only on macOS and Windows.');
}

export interface WindowsRuntimeProcessIdentity {
  processId: number;
  startedAt: string;
}

/**
 * Discover the one PowerShell wrapper carrying a random managed-runtime token.
 * The probing PowerShell process is excluded because its own command line also
 * contains the token.
 */
export function buildWindowsRuntimeIdentityScript(runtimeId: string): string {
  assertWindowsRuntimeId(runtimeId);
  return [
    `$token = ${powershellQuote(runtimeId)}`,
    '$matches = @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object {',
    '  $_.ProcessId -ne $PID -and',
    '  ($_.Name -ieq "powershell.exe" -or $_.Name -ieq "pwsh.exe") -and',
    '  $_.CommandLine -and $_.CommandLine.Contains($token)',
    '})',
    'if ($matches.Count -eq 0) { Write-Output "missing"; exit 0 }',
    'if ($matches.Count -ne 1) { Write-Output "ambiguous"; exit 0 }',
    '$managed = Get-Process -Id $matches[0].ProcessId -ErrorAction Stop',
    '$identity = [ordered]@{',
    '  processId = [int]$managed.Id',
    '  startedAt = $managed.StartTime.ToUniversalTime().ToString("O")',
    '}',
    'Write-Output ($identity | ConvertTo-Json -Compress)',
  ].join('; ');
}

export function parseWindowsRuntimeIdentity(
  output: string
): WindowsRuntimeProcessIdentity | null {
  const value = output.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? '';
  if (!value || value === 'missing') return null;
  if (value === 'ambiguous') {
    throw new Error('More than one Windows process matched the managed runtime identity.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('Windows returned an invalid managed runtime identity.');
  }
  const identity = parsed as Partial<WindowsRuntimeProcessIdentity>;
  if (
    !Number.isSafeInteger(identity.processId) ||
    Number(identity.processId) <= 0 ||
    typeof identity.startedAt !== 'string' ||
    !Number.isFinite(Date.parse(identity.startedAt))
  ) {
    throw new Error('Windows returned an invalid managed runtime identity.');
  }
  return {
    processId: Number(identity.processId),
    startedAt: identity.startedAt,
  };
}

/** Stop only the exact tracked Windows process generation and its descendants. */
export function buildWindowsStopProcessScript(
  processId: number,
  startedAt: string
): string {
  const root = Number.isSafeInteger(processId) && processId > 0 ? processId : 0;
  if (!root || !Number.isFinite(Date.parse(startedAt))) {
    throw new Error('Invalid Windows managed runtime process identity.');
  }
  return [
    `$root = ${root}`,
    `$expectedStart = ${powershellQuote(startedAt)}`,
    '$managed = Get-Process -Id $root -ErrorAction SilentlyContinue',
    'if ($null -eq $managed) { Write-Output "already_closed"; exit 0 }',
    '$actualStart = $managed.StartTime.ToUniversalTime().ToString("O")',
    'if ($actualStart -ne $expectedStart) { Write-Output "identity_mismatch"; exit 0 }',
    '$all = @(Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId,ParentProcessId)',
    '$queue = [System.Collections.Generic.Queue[int]]::new()',
    '$queue.Enqueue($root)',
    '$descendants = [System.Collections.Generic.List[int]]::new()',
    'while ($queue.Count -gt 0) {',
    '  $parentId = $queue.Dequeue()',
    '  foreach ($child in @($all | Where-Object ParentProcessId -eq $parentId)) {',
    '    $childId = [int]$child.ProcessId',
    '    $descendants.Add($childId)',
    '    $queue.Enqueue($childId)',
    '  }',
    '}',
    'for ($index = $descendants.Count - 1; $index -ge 0; $index--) {',
    '  Stop-Process -Id $descendants[$index] -Force -ErrorAction SilentlyContinue',
    '}',
    'Stop-Process -Id $root -Force -ErrorAction Stop',
    'Write-Output "stopped"',
  ].join('; ');
}

/**
 * PowerShell probe for activity below Copilot's process.
 *
 * Copilot is waiting when it has no meaningful descendants. Shells and tools
 * launched for a turn appear below it; console-host infrastructure is ignored.
 */
export function buildWindowsProcessStatusScript(processId: number, listening = false): string {
  const pid = Number.isSafeInteger(processId) && processId > 0 ? processId : 0;
  const ignored = ['conhost.exe', 'OpenConsole.exe', 'WindowsTerminal.exe', ...(listening ? WINDOWS_LISTENER_PROCESSES : [])];
  return [
    `$root = ${pid}`,
    '$all = @(Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId,ParentProcessId,Name)',
    'if (-not ($all | Where-Object ProcessId -eq $root)) { Write-Output "closed"; exit 0 }',
    '$queue = [System.Collections.Generic.Queue[int]]::new()',
    '$queue.Enqueue($root)',
    '$active = $false',
    `$ignored = @(${ignored.map((name) => `"${name}"`).join(', ')})`,
    'while ($queue.Count -gt 0) {',
    '  $parent = $queue.Dequeue()',
    '  foreach ($child in @($all | Where-Object ParentProcessId -eq $parent)) {',
    '    $queue.Enqueue([int]$child.ProcessId)',
    '    if ($ignored -notcontains $child.Name) { $active = $true }',
    '  }',
    '}',
    'if ($active) { Write-Output "running" } else { Write-Output "waiting" }',
  ].join('; ');
}

/** Classify a tab's process list into a session status. */
export function classifyProcesses(processes: string[], listening = false): LiveStatus {
  const procs = processes.map((p) => p.trim()).filter(Boolean);

  // Anything the agent spawned sits after it in the list. While a message
  // listener runs, its shell and curl are ignored; Copilot's own turn events
  // still report real work (see resolveLiveStatus).
  const agentIdx = procs.findIndex(isAgentProcess);
  const extras =
    agentIdx >= 0
      ? procs.slice(agentIdx + 1).filter((p) => !AGENT_HELPER_PROCESSES.has(p) && !(listening && LISTENER_PROCESSES.has(p)))
      : procs.filter((p) => !SHELL_PROCESSES.has(p));

  return extras.length > 0 ? 'running' : 'waiting';
}

/** Agent lifecycle signals override a terminal process list that looks idle. */
export function resolveLiveStatus(
  processStatus: LiveStatus,
  turnRunning: boolean,
  runningSubagents: number
): LiveStatus {
  return processStatus === 'running' || turnRunning || runningSubagents > 0
    ? 'running'
    : 'waiting';
}

/**
 * AppleScript that reports whether a window is gone, or its tab's process list,
 * and re-asserts the tab's title.
 *
 * The title is re-applied on every poll because Copilot sets its own once it
 * starts, overwriting the name given at spawn. Re-asserting it here also means a
 * renamed session's window follows along without a separate mechanism.
 *
 * Liveness is decided by the tab count, not by `exists`: Terminal keeps a stale
 * window object around after a window is closed, so `exists window id N` still
 * returns true while `count of tabs` correctly drops to 0.
 *
 * Reading the process list is a separate step, so a tab we merely cannot read
 * reports "unknown" and never masquerades as a closed window.
 */
export function buildStatusScript(windowId: number, title?: string): string {
  const safeTitle = (title ?? '').replace(/["\\]/g, '');
  return [
    'tell application "Terminal"',
    '  try',
    `    set w to window id ${windowId}`,
    '    if (count of tabs of w) is 0 then return "closed"',
    '  on error',
    '    return "closed"',
    '  end try',
    ...(safeTitle
      ? [
          '  try',
          `    if (custom title of tab 1 of w) is not "${safeTitle}" then`,
          `      set custom title of tab 1 of w to "${safeTitle}"`,
          '    end if',
          '  end try',
        ]
      : []),
    '  try',
    '    set AppleScript\'s text item delimiters to "|"',
    '    set p to (processes of tab 1 of w) as text',
    '    set AppleScript\'s text item delimiters to ""',
    '    return "ok:" & p',
    '  on error',
    '    return "unknown"',
    '  end try',
    'end tell',
  ].join('\n');
}

/** AppleScript used by explicit session termination to close a managed window. */
export function buildCloseTerminalScript(windowId: number): string {
  if (!Number.isSafeInteger(windowId) || windowId <= 0) {
    throw new Error('Invalid Terminal window id.');
  }

  return [
    'if application "Terminal" is not running then return "already_closed"',
    'tell application "Terminal"',
    '  try',
    `    set targetWindow to window id ${windowId}`,
    '    if (count of tabs of targetWindow) is 0 then return "already_closed"',
    '    close targetWindow',
    '    return "closed"',
    '  on error errorMessage number errorNumber',
    '    if errorNumber is -1728 then return "already_closed"',
    '    error errorMessage number errorNumber',
    '  end try',
    'end tell',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Typing a reminder into an idle Copilot terminal
// ---------------------------------------------------------------------------

const SCREEN_MARK = '<<<AISPACE-SCREEN>>>';
const INPUT_RULE = /^\s*─{10,}\s*$/;
/** Key hints Copilot shows while a menu, dialog or running turn owns the keyboard. */
const KEY_HINTS = /enter to (select|confirm|submit)|esc to (cancel|close|interrupt|stop)|ctrl\+c (to )?interrupt|↑\s*↓|to navigate/i;

/** AppleScript that reports a tab's process list and its visible screen. */
export function buildReadTabScript(windowId: number): string {
  if (!Number.isSafeInteger(windowId) || windowId <= 0) throw new Error('Invalid Terminal window id.');
  return [
    'tell application "Terminal"',
    '  try',
    // Name the tab in full: `contents of <variable>` would read the variable, not the tab.
    '    set AppleScript\'s text item delimiters to "|"',
    `    set p to (processes of tab 1 of window id ${windowId}) as text`,
    '    set AppleScript\'s text item delimiters to ""',
    `    set s to contents of tab 1 of window id ${windowId}`,
    `    return p & linefeed & "${SCREEN_MARK}" & linefeed & s`,
    '  on error',
    '    return "unknown"',
    '  end try',
    'end tell',
  ].join('\n');
}

export function parseTabRead(output: string): { processes: string[]; screen: string } | null {
  const at = output.indexOf(`\n${SCREEN_MARK}\n`);
  if (at < 0) return null;
  return {
    processes: output.slice(0, at).split('|').map((p) => p.trim()).filter(Boolean),
    screen: output.slice(at + SCREEN_MARK.length + 2),
  };
}

/** AppleScript that types one line into a tab. Terminal presses Return after it. */
export function buildTypeLineScript(windowId: number, text: string): string {
  if (!Number.isSafeInteger(windowId) || windowId <= 0) throw new Error('Invalid Terminal window id.');
  const line = cleanTypedText(text).replace(/\s*\n\s*/g, ' ');
  return `tell application "Terminal" to do script ${appleScriptQuote(line)} in tab 1 of window id ${windowId}`;
}

/** The lines inside Copilot's input box (between the last two rule lines), or null when none is shown. */
export function copilotInputBox(screen: string): string[] | null {
  const lines = screen.replace(/\r/g, '').split('\n').map((line) => line.replace(/[\s┃│]+$/, ''));
  let end = lines.length - 1;
  while (end >= 0 && !INPUT_RULE.test(lines[end])) end--;
  if (end < 0) return null;
  // Below the box Copilot shows only a short status line.
  if (lines.slice(end + 1).filter((line) => line.trim()).length > 3) return null;
  let start = end - 1;
  while (start >= 0 && end - start <= 30 && !INPUT_RULE.test(lines[start])) start--;
  if (start < 0 || end - start > 30) return null;
  return lines.slice(start + 1, end);
}

/**
 * Whether Copilot sits at an empty prompt, so typed text becomes a new message.
 * Anything else (a draft, a menu or dialog, a running turn, a plain shell) is
 * left alone: typed keys could answer a dialog or join the user's draft.
 */
export function copilotInputIdle(screen: string): boolean {
  const box = copilotInputBox(screen);
  if (!box || box.length === 0 || !/^❯\s*$/.test(box[0].trim()) || box.slice(1).some((line) => line.trim())) return false;
  const lines = screen.replace(/\r/g, '').split('\n').filter((line) => line.trim());
  return !lines.slice(-8).some((line) => KEY_HINTS.test(line));
}

/** Whether text typed into Copilot is still sitting in its input box (not sent). */
export function copilotInputHolds(screen: string, text: string): boolean {
  const box = copilotInputBox(screen);
  if (!box || box.length === 0) return false;
  const typed = box.join(' ').replace(/^\s*❯\s?/, '').replace(/\s+/g, ' ').trim();
  const start = cleanTypedText(text).replace(/\s+/g, ' ').trim().slice(0, 24);
  return start.length > 0 && typed.startsWith(start);
}

/** Whether Copilot's input box holds any text (a typed line, or a collapsed paste). */
export function copilotInputHasText(screen: string): boolean {
  const box = copilotInputBox(screen);
  if (!box || box.length === 0) return false;
  return box.join(' ').replace(/^\s*❯\s?/, '').trim().length > 0;
}

/** Whether a tab's process list shows Copilot running. */
export function tabRunsCopilot(processes: string[]): boolean {
  return processes.some((p) => p.trim() === 'copilot');
}
