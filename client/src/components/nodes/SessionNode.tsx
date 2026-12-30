import React, { memo, useState } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { ExternalLink, Terminal, Trash2, Users, GitBranch, ShieldAlert, GitFork, Merge, Clock, Puzzle, Syringe, MessageSquare, Loader2, Mail, Globe, SquareX, Ear, Cloud, Bell, BellOff, Crown } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import { openInCopilot, openTerminal, closeRemoteTerminal, updateSession, forkSession, setSessionNotificationsMuted } from '../../lib/api/api';
import type { Session } from '../../types';
import IconButton from '../common/IconButton';
import { deleteSessionWithRecovery } from '../../lib/sessions/sessionDeletion';
import { SESSION_CLI_INFO, sessionCliLabel, sessionCliName } from '../../lib/sessions/sessionCli';
import { hasMessaging, mailboxFor, mixColor, teamFlagsFor } from '../../lib/sessions/messagingView';
import { platformLabel } from '../panels/MachinesPanel';
import { cardLookStyle } from '../../lib/graph/nodeLook';
import { effectiveInjectors } from '../../lib/projects/injectors';

const statusColors: Record<string, string> = {
  idle: 'bg-gray-500',
  running: 'bg-green-500 animate-pulse',
  waiting: 'bg-yellow-500 animate-pulse',
};

const statusLabels: Record<string, string> = {
  idle: 'Idle',
  running: 'Running',
  waiting: 'Waiting',
};

const subagentColors: Record<string, string> = {
  running: 'bg-green-500 animate-pulse',
  completed: 'bg-indigo-400',
  failed: 'bg-red-500',
};
const SHOW_COPILOT_APP_ACTION = false;
const MAX_TEAM_FLAGS = 3;

/** A team role is a sentence or two; a flag's label needs only its start. */
function shortRole(role: string): string {
  const text = role.trim().replace(/[.\s]+$/, '');
  return text.length > 60 ? `${text.slice(0, 59).trimEnd()}…` : text;
}

function SessionNode({ data, id }: NodeProps) {
  const session = data.session as Session;
  const {
    setActiveSession, setShowAgentPanel, setContextTimelineSession, setReviewSession, revealSessionPlugins,
    activeSessionId, subagents, agents: roster, flows, activeFlowId, showFlowPanel, messaging, openMessages,
    machines, openMachines, openHub, tabs,
  } = useStore();
  const injected = effectiveInjectors(session.injectors, tabs.find((tab) => tab.id === session.tab_id)?.injectors);
  const remote = !!session.machine_id;
  const machine = remote ? machines.find((item) => item.id === session.machine_id) : undefined;
  const machineName = machine?.name ?? 'a removed machine';
  const codespace = machine?.codespace ?? null;
  const machineState = !machine ? 'removed'
    : machine.online ? 'online'
    : codespace?.link === 'connecting' ? 'starting'
    : codespace?.link === 'error' ? 'error'
    : codespace ? 'asleep'
    : 'offline';
  const remoteTerminalOpen = !!machine?.terminals?.includes(id);
  const [openingRemote, setOpeningRemote] = useState(false);
  const showMailbox = hasMessaging(messaging, id);
  const mailbox = mailboxFor(messaging, id);
  const teamFlags = teamFlagsFor(messaging, id);
  const isActive = activeSessionId === id;
  const summary = subagents[id];
  const subagentsOnGraph = data.subagentsOnGraph === true;
  const activeFlow = showFlowPanel ? flows.find((flow) => flow.id === activeFlowId) : null;
  const flowNode = activeFlow?.nodes.find((node) => node.session_id === id);
  const flowRun = flowNode
    ? activeFlow?.current_run?.node_runs.find((item) => item.node_id === flowNode.id)
    : null;
  const cliName = sessionCliName(session.cli);
  const branchTitle = session.branch
    ? session.branch_source === 'linked_repo'
      ? `Current branch of linked repo${session.branch_repository ? `: ${session.branch_repository}` : ''}`
      : `Branch recorded by ${cliName}${session.branch_repository ? `: ${session.branch_repository}` : ''}`
    : undefined;

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(session.name);
  const [forking, setForking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const muted = !!session.notifications_muted;
  const [mutePending, setMutePending] = useState(false);

  const handleToggleMute = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setActionError(null);
    setMutePending(true);
    try {
      useStore.getState().updateSession(await setSessionNotificationsMuted(id, !muted));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not change notifications');
    } finally {
      setMutePending(false);
    }
  };

  const commitName = () => {
    setEditing(false);
    const next = draft.trim();
    if (!next || next === session.name) {
      setDraft(session.name);
      return;
    }
    // The server also retitles an open terminal so the window stays findable
    updateSession(id, { name: next });
  };

  const handleOpenTerminal = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setActiveSession(id);
    setActionError(null);
    if (remote) setOpeningRemote(true);
    try {
      await openTerminal(id);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not open terminal');
    } finally {
      setOpeningRemote(false);
    }
  };

  const handleCloseRemoteTerminal = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setActiveSession(id);
    setActionError(null);
    if (!window.confirm(`Close the Copilot window for "${session.name}" on ${machineName}? Anything typed there but not sent is lost.`)) return;
    setOpeningRemote(true);
    try {
      await closeRemoteTerminal(id);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not close the terminal');
    } finally {
      setOpeningRemote(false);
    }
  };

  const handleOpenCopilot = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setActiveSession(id);
    setActionError(null);
    try {
      await openInCopilot(id);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not open Copilot');
    }
  };

  const handleOpenAgents = (e: React.MouseEvent) => {
    e.stopPropagation();
    setActiveSession(id);
    setShowAgentPanel(true);
  };

  const handleDelete = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (deleting) return;
    setDeleting(true);
    setActionError(null);
    try {
      await deleteSessionWithRecovery(session);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not delete session');
    } finally {
      setDeleting(false);
    }
  };

  const handleFork = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (forking) return;
    setForking(true);
    setActionError(null);
    try {
      const result = await forkSession(id);
      setActiveSession(result.session.id);
      await openTerminal(result.session.id);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not fork session');
    } finally {
      setForking(false);
    }
  };

  return (
    <div
      data-card-size={session.card_size ?? 'medium'}
      data-card-color={session.card_color ?? 'default'}
      style={cardLookStyle(session)}
      className={`
        group relative rounded-xl border-2 shadow-lg min-w-[220px]
        transition-all duration-200
        ${remote
          ? isActive
            ? 'border-sky-400 bg-canvas-surface shadow-sky-500/30 ring-2 ring-canvas-accent/70'
            : 'border-sky-500/70 bg-canvas-surface shadow-sky-500/10 hover:border-sky-400'
          : isActive
            ? 'border-canvas-accent bg-canvas-surface shadow-canvas-accent/20'
            : 'border-canvas-border bg-canvas-surface hover:border-gray-500'
        }
      `}
    >
      {teamFlags.length > 0 && (
        // Folder-style tabs on the card's top edge, one per team, in the team's color.
        <div className="absolute bottom-full left-3 right-3 z-10 flex items-end gap-1 overflow-hidden" data-team-flags="">
          {teamFlags.slice(0, MAX_TEAM_FLAGS).map((flag) => {
            const role = shortRole(flag.role);
            const label = `Team ${flag.name}${flag.lead ? ' · lead' : role ? ` · ${role}` : ''}${flag.inactive ? ' · ended' : ''}`;
            return (
              <button
                key={flag.hubId}
                type="button"
                onClick={(event) => { event.stopPropagation(); openHub(flag.hubId); }}
                aria-label={`${label}. Open the team.`}
                title={`${label}\nClick to open the team`}
                data-team-flag={flag.hubId}
                style={{
                  backgroundColor: mixColor(flag.color, 0.22),
                  borderColor: mixColor(flag.color, 0.75),
                  color: mixColor(flag.color, 0.45, '#ffffff'),
                }}
                className={`nodrag flex h-[19px] min-w-0 shrink items-center gap-1 rounded-t-md border border-b-0 px-1.5 text-[10px] font-semibold leading-none transition-[filter] hover:brightness-125 ${
                  flag.inactive ? 'opacity-45 saturate-50' : ''
                }`}
              >
                <span className="max-w-[140px] truncate">{flag.name}</span>
                {flag.lead && <Crown size={10} strokeWidth={2.5} className="shrink-0" aria-hidden="true" data-team-lead="" />}
              </button>
            );
          })}
          {teamFlags.length > MAX_TEAM_FLAGS && (
            <span
              className="flex h-[19px] shrink-0 items-center rounded-t-md border border-b-0 border-canvas-border bg-canvas-surface px-1.5 text-[10px] font-semibold leading-none text-canvas-muted"
              title={teamFlags.slice(MAX_TEAM_FLAGS).map((flag) => `Team ${flag.name}`).join('\n')}
            >
              +{teamFlags.length - MAX_TEAM_FLAGS}
            </span>
          )}
        </div>
      )}

      {/* Connection handles */}
      <Handle type="target" position={Position.Left} className="!w-3 !h-3 !bg-canvas-accent !border-2 !border-canvas-bg" />
      <Handle type="source" position={Position.Right} className="!w-3 !h-3 !bg-canvas-accent !border-2 !border-canvas-bg" />
      {!!summary?.subagents.length && (
        <Handle id="subagents" type="source" position={Position.Bottom} isConnectable={false} className="!bg-slate-400" />
      )}

      {remote && (
        <button
          type="button"
          onClick={(event) => { event.stopPropagation(); openMachines(); }}
          aria-label={`Runs on ${machineName}, ${machine?.online ? 'online' : 'offline'}`}
          title={codespace
            ? `Runs in the GitHub codespace ${codespace.name}${codespace.repository ? ` (${codespace.repository})` : ''}, ${machineState}. It starts when work arrives.`
            : `Remote session on ${machineName} (${machineState}).${remoteTerminalOpen ? ' Its Copilot terminal is open there; the terminal button closes it.' : ' Use the terminal button to open it in a Copilot window there.'}`}
          data-remote-flag=""
          data-codespace-flag={codespace ? '' : undefined}
          className="nodrag flex w-full items-center gap-1.5 rounded-t-[10px] border-b border-sky-500/40 bg-sky-500/20 px-3 py-1 text-left hover:bg-sky-500/30"
        >
          {codespace ? <Cloud size={11} className="shrink-0 text-sky-300" /> : <Globe size={11} className="shrink-0 text-sky-300" />}
          <span className="text-[10px] font-bold uppercase tracking-wider text-sky-200">{codespace ? 'Codespace' : 'Remote'}</span>
          <span className="truncate text-[10px] text-sky-100">
            {codespace
              ? (codespace.repository?.split('/').pop() ?? codespace.name)
              : <>{machine?.name ?? 'machine removed'}{machine?.info?.platform ? ` · ${platformLabel(machine.info.platform)}` : ''}</>}
          </span>
          {remoteTerminalOpen && (
            <span data-remote-terminal="" className="ml-auto flex shrink-0 items-center gap-0.5 rounded bg-sky-400/20 px-1 text-[9px] font-medium text-sky-100">
              <Terminal size={9} /> terminal open
            </span>
          )}
          <span
            className={`${remoteTerminalOpen ? '' : 'ml-auto '}flex shrink-0 items-center gap-1 text-[9px] font-medium ${
              machineState === 'online' ? 'text-emerald-300'
                : machineState === 'offline' || machineState === 'starting' ? 'text-amber-300'
                : machineState === 'asleep' ? 'text-sky-200'
                : 'text-red-300'
            }`}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-current" />
            {machineState}
          </span>
        </button>
      )}

      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-canvas-border">
        <div className="flex items-center gap-2">
          <div className={`w-2.5 h-2.5 rounded-full ${statusColors[session.status]}`} />
          {editing ? (
            <input
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitName}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitName();
                if (e.key === 'Escape') { setDraft(session.name); setEditing(false); }
              }}
              onClick={(e) => e.stopPropagation()}
              className="nodrag w-[150px] font-semibold text-sm bg-canvas-bg border border-canvas-accent rounded px-1 text-canvas-text focus:outline-none"
            />
          ) : (
            <span
              onDoubleClick={(e) => { e.stopPropagation(); setDraft(session.name); setEditing(true); }}
              className={`font-semibold text-sm text-canvas-text truncate cursor-text ${session.card_size === 'large' ? 'max-w-[240px]' : session.card_size === 'small' ? 'max-w-[100px]' : 'max-w-[140px]'}`}
              title="Double-click to rename"
            >
              {session.name}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {showMailbox && (
            <button
              type="button"
              onClick={(event) => { event.stopPropagation(); openMessages(id); }}
              aria-label={`Messages for ${session.name}${mailbox.pending ? `: ${mailbox.pending} waiting` : ''}${mailbox.listening ? ', listening' : ''}`}
              title={mailbox.delivering
                ? 'Reading messages now'
                : mailbox.waitingReason ?? (mailbox.listening
                  ? `Listening: hears new messages right away${mailbox.pending ? ` (${mailbox.pending} waiting)` : ''}`
                  : mailbox.pending ? `${mailbox.pending} message(s) waiting` : 'Messages')}
              className={`nodrag flex items-center gap-0.5 rounded px-1 text-[9px] font-semibold ${
                mailbox.failed ? 'text-red-400' : mailbox.pending || mailbox.delivering ? 'text-violet-300' : 'text-canvas-muted'
              } hover:bg-canvas-border`}
            >
              <Mail size={10} className={mailbox.delivering ? 'animate-pulse' : undefined} />
              {mailbox.listening && <Ear size={10} className="text-emerald-400" aria-hidden="true" data-testid="listening-indicator" />}
              {mailbox.pending > 0 && <span>{mailbox.pending}</span>}
            </button>
          )}
          {/* Shown on hover; stays visible while muted so the state is never hidden */}
          <IconButton
            onClick={handleToggleMute}
            disabled={mutePending}
            data-testid={muted ? 'muted-indicator' : undefined}
            data-session-mute=""
            className={`nodrag rounded p-0.5 transition-opacity hover:bg-canvas-border ${muted
              ? 'text-amber-300 hover:text-amber-200'
              : 'text-canvas-muted hover:text-canvas-text opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
            }`}
            tooltip={muted ? 'Unmute status notifications' : 'Mute status notifications'}
            aria-pressed={muted}
          >
            {muted ? <BellOff size={12} /> : <Bell size={12} />}
          </IconButton>
          <span className="text-[10px] uppercase tracking-wider text-canvas-muted font-medium">
            {statusLabels[session.status]}
          </span>
        </div>
      </div>

      {/* Linked CLI conversation */}
      {session.copilot_session_id && (
        <div className="px-3 py-1 border-b border-canvas-border flex items-center gap-1.5">
          <div className={`w-2 h-2 rounded-full ${summary?.live ? 'bg-emerald-500 animate-pulse' : 'bg-emerald-500/40'}`} />
          <span className="text-[10px] text-emerald-400 font-medium">
            {cliName} {summary?.live ? 'live' : 'linked'}
          </span>
          <span className="text-[10px] text-canvas-muted ml-auto">{session.copilot_session_id.slice(0, 8)}…</span>
        </div>
      )}

      {session.branch && (
        <div className="px-3 py-1 border-b border-canvas-border flex items-center gap-1.5" title={branchTitle}>
          <GitBranch size={10} className="text-canvas-muted shrink-0" />
          <span className="text-[10px] text-canvas-text font-medium truncate">
            {session.branch}
          </span>
          <span className="text-[9px] text-canvas-muted ml-auto shrink-0">
            {session.branch_source === 'linked_repo' ? 'repo' : 'session'}
          </span>
        </div>
      )}

      {session.cli && session.cli !== 'copilot' && (
        <div
          data-testid="cli-badge"
          className="px-3 py-1 border-b border-canvas-border flex items-center gap-1.5"
          title={`This session runs ${sessionCliLabel(session.cli)} instead of ${sessionCliLabel('copilot')}.`}
        >
          <Terminal size={10} className="text-orange-300 shrink-0" />
          <span className="text-[10px] font-medium text-orange-200">{sessionCliLabel(session.cli)}</span>
        </div>
      )}

      {(session.plugins?.length ?? 0) > 0 && (
        <div
          className="px-3 py-1 border-b border-canvas-border flex items-center gap-1.5"
          title={`Plugins: ${session.plugins.map((plugin) => plugin.name).join(', ')}`}
        >
          <Puzzle size={10} className="text-canvas-accent shrink-0" />
          <span className="text-[10px] text-canvas-text truncate">
            {session.plugins.map((plugin) => plugin.name).join(', ')}
          </span>
        </div>
      )}

      {injected.length > 0 && (
        <div
          data-testid="injector-badge"
          className="px-3 py-1 border-b border-canvas-border flex items-center gap-1.5"
          title={`Injectors: ${injected.map((ref) => ref.name).join(', ')}`}
        >
          <Syringe size={10} className="text-canvas-accent shrink-0" />
          <span className="text-[10px] text-canvas-text truncate">
            {injected.map((ref) => ref.name).join(', ')}
          </span>
        </div>
      )}

      {/* Agents */}
      {session.agents.length > 0 && (
        <div className="px-3 py-1.5 border-b border-canvas-border">
          {session.agents.map((agent) => (
            <div
              key={agent.agent_id}
              className="flex items-center gap-1.5 py-0.5"
              title={
                agent.agent_is_merged === 1
                  ? `Merged from ${(roster.find((r) => r.id === agent.agent_id)?.sources ?? [])
                      .map((x) => x.name).join(' + ') || 'several agents'}`
                  : agent.agent_name
              }
            >
              <div className="w-2 h-2 rounded-full" style={{ backgroundColor: agent.agent_color }} />
              <span className="text-xs text-canvas-muted flex items-center gap-1">
                {agent.agent_name}
                {agent.agent_is_merged === 1 && (
                  <Merge
                    size={9}
                    className="text-canvas-accent shrink-0"
                    aria-label="Merged agent"
                  />
                )}
                {agent.role === 'sub' && (
                  <span className="text-[10px] opacity-60">(sub)</span>
                )}
              </span>
              <div className={`ml-auto w-1.5 h-1.5 rounded-full ${statusColors[agent.status]}`} />
            </div>
          ))}
        </div>
      )}

      {/* Sub-agents spawned by this session's CLI process */}
      {summary && summary.violations.length > 0 && (
        <div className="px-3 py-1 border-b border-red-500/30 bg-red-900/20 flex items-center gap-1.5">
          <ShieldAlert size={11} className="text-red-400 shrink-0" />
          <span className="text-[10px] text-red-400 font-medium truncate">
            Not allowed: {summary.violations.join(', ')}
          </span>
        </div>
      )}
      {summary && summary.subagents.length > 0 && (
        <div className="px-3 py-1.5 border-b border-canvas-border">
          <div className={`flex items-center gap-1.5 ${subagentsOnGraph ? '' : 'mb-1'}`}>
            <GitBranch size={10} className="text-canvas-muted" />
            <span className="text-[10px] uppercase tracking-wider text-canvas-muted font-semibold">
              Sub-agents
            </span>
            <span className="text-[10px] text-canvas-muted ml-auto">
              {summary.running > 0 && <span className="text-green-400">{summary.running} running</span>}
              {summary.running > 0 && (summary.completed > 0 || summary.failed > 0) && ' · '}
              {summary.completed > 0 && <span>{summary.completed} done</span>}
              {summary.failed > 0 && <span className="text-red-400"> · {summary.failed} failed</span>}
            </span>
          </div>
          {!subagentsOnGraph && (
            <div role="list" aria-label="Sub-agents in session card" className="space-y-0.5 max-h-24 overflow-y-auto">
              {summary.subagents.slice(-6).map((sa) => (
                <div
                  key={sa.id ?? sa.toolCallId}
                  role="listitem"
                  className="flex items-center gap-1.5 pl-2 border-l border-canvas-border"
                  title={`${sa.agentType} (${sa.mode})${sa.resultPreview ? `\n\n${sa.resultPreview}` : ''}`}
                >
                  <div className={`w-1.5 h-1.5 rounded-full shrink-0 ${subagentColors[sa.status]}`} />
                  <span className="text-[11px] text-canvas-muted truncate">{sa.name}</span>
                  <span className="text-[9px] text-canvas-muted/60 ml-auto shrink-0">{sa.agentType}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {flowNode && (
        <div className="px-3 py-1 border-b border-orange-500/30 bg-orange-500/10 flex items-center gap-1.5">
          <GitBranch size={10} className="text-orange-400 shrink-0" />
          <span className="text-[10px] text-orange-200 truncate">
            {flowNode.role} · {flowRun?.status.replace('_', ' ') ?? 'not run'}
            {flowRun?.attempt ? ` · #${flowRun.attempt}` : ''}
          </span>
        </div>
      )}

      {/* Actions */}
      <div className="flex items-center gap-1 px-2 py-1.5">
        {SHOW_COPILOT_APP_ACTION && session.copilot_session_id && session.cli !== 'claude' && (
          <IconButton
            onClick={handleOpenCopilot}
            className="p-1.5 rounded-md hover:bg-canvas-border text-emerald-400 hover:text-emerald-300 transition-colors"
            tooltip="Open this chat in GitHub Copilot"
          >
            <ExternalLink size={14} />
          </IconButton>
        )}
        {remote ? (
          <IconButton
            onClick={remoteTerminalOpen ? handleCloseRemoteTerminal : handleOpenTerminal}
            disabled={openingRemote}
            className="p-1.5 rounded-md hover:bg-canvas-border text-sky-300 hover:text-sky-200 transition-colors disabled:opacity-50"
            tooltip={remoteTerminalOpen ? `Close its Copilot terminal on ${machineName}` : `Open in a Copilot terminal on ${machineName}`}
          >
            {openingRemote ? <Loader2 size={14} className="animate-spin" /> : remoteTerminalOpen ? <SquareX size={14} /> : <Terminal size={14} />}
          </IconButton>
        ) : (
          <IconButton
            onClick={handleOpenTerminal}
            className="p-1.5 rounded-md hover:bg-canvas-border text-canvas-muted hover:text-canvas-text transition-colors"
            tooltip={`${session.copilot_session_id ? 'Open this chat' : 'Start this session'} in ${SESSION_CLI_INFO[session.cli ?? 'copilot'].shortLabel}`}
          >
            <Terminal size={14} />
          </IconButton>
        )}
        <IconButton
          onClick={handleOpenAgents}
          className="p-1.5 rounded-md hover:bg-canvas-border text-canvas-muted hover:text-canvas-text transition-colors"
          tooltip="Manage agents assigned to this session"
        >
          <Users size={14} />
        </IconButton>
        {session.copilot_app_managed !== 1 && (
          <IconButton
            onClick={(e) => { e.stopPropagation(); revealSessionPlugins(id); }}
            className="p-1.5 rounded-md hover:bg-canvas-border text-canvas-muted hover:text-canvas-text transition-colors"
            tooltip="Attach or detach plugins"
          >
            <Puzzle size={14} />
          </IconButton>
        )}
        <IconButton
          onClick={handleFork}
          disabled={forking}
          className="p-1.5 rounded-md hover:bg-canvas-border text-canvas-muted hover:text-canvas-text transition-colors disabled:opacity-40"
          tooltip={forking ? 'Forking session…' : 'Fork this session'}
        >
          <GitFork size={14} />
        </IconButton>
        <IconButton
          onClick={(e) => { e.stopPropagation(); setContextTimelineSession(id); }}
          className="p-1.5 rounded-md hover:bg-canvas-border text-canvas-muted hover:text-canvas-text transition-colors"
          tooltip="Open this session's context timeline"
        >
          <Clock size={14} />
        </IconButton>
        <IconButton
          type="button"
          onClick={(e) => { e.stopPropagation(); setReviewSession(id); }}
          className={`nodrag flex items-center gap-1 px-1.5 py-1 rounded-md hover:bg-canvas-border text-[10px] ${session.review_activity ? 'text-violet-300' : 'text-canvas-muted hover:text-canvas-text'}`}
          tooltip={session.review_activity
            ? `AI is ${session.review_activity.action === 'revision' ? 'revising the answer' : 'replying to review comments'}${session.review_activity.model ? ` with ${session.review_activity.model}` : ''}. Open Review to follow it.`
            : 'Review answer'}
        >
          {session.review_activity ? <Loader2 size={14} className="animate-spin" aria-label="AI review in progress" /> : <MessageSquare size={14} />}
        </IconButton>
        <div className="flex-1" />
        <IconButton
          onClick={handleDelete}
          disabled={deleting}
          className="p-1.5 rounded-md hover:bg-red-900/30 text-canvas-muted hover:text-red-400 transition-colors disabled:opacity-40"
          tooltip={deleting ? 'Deleting session…' : 'Delete this session'}
        >
          <Trash2 size={14} />
        </IconButton>
      </div>
      {actionError && (
        <div className="px-3 pb-2 text-[10px] text-red-400" role="alert">
          {actionError}
        </div>
      )}
    </div>
  );
}

export default memo(SessionNode);
