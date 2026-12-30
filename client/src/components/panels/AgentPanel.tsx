import React, { useState, useEffect } from 'react';
import { useStore } from '../../lib/state/store';
import { assignAgent, unassignAgent, fetchCopilotSessions, linkCopilotSession, mergeAgents, deleteAgent } from '../../lib/api/api';
import { X, UserPlus, UserMinus, Link, Merge, Trash2, Pencil, Plus, Users } from 'lucide-react';
import AgentEditor from '../dialogs/AgentEditor';
import IconButton from '../common/IconButton';
import RightPanelFrame from './RightPanelFrame';
import { sessionCliName } from '../../lib/sessions/sessionCli';
import { agentsForTab } from '../../lib/projects/agentPool';

interface CopilotSession {
  id: string;
  summary: string | null;
  created_at: string;
}

export default function AgentPanel() {
  const {
    showAgentPanel, setShowAgentPanel, activeSessionId, sessions,
    agents: roster, tabs, activeTabId, realtimeEpoch,
  } = useStore();
  const session = sessions.find((s) => s.id === activeSessionId);

  // A tab may narrow the roster to the agents its project actually uses
  const tab = tabs.find((t) => t.id === (session?.tab_id ?? activeTabId));
  const agents = agentsForTab(tab, roster);
  const availableIds = new Set(agents.map((agent) => agent.id));
  const [selectedRole, setSelectedRole] = useState<'primary' | 'sub'>('primary');
  const [copilotSessions, setCopilotSessions] = useState<CopilotSession[]>([]);
  const [showCopilotPicker, setShowCopilotPicker] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [mergeSelection, setMergeSelection] = useState<string[]>([]);
  const [mergeName, setMergeName] = useState('');
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [editorFor, setEditorFor] = useState<string | 'new' | null>(null);
  const [showAllAgents, setShowAllAgents] = useState(false);

  useEffect(() => {
    if (!showAgentPanel || !showCopilotPicker) return;
    const controller = new AbortController();
    void fetchCopilotSessions(controller.signal)
      .then(setCopilotSessions)
      .catch((error) => {
        if (error?.name !== 'AbortError') {
          setLinkError(error instanceof Error ? error.message : 'Failed to load Copilot sessions');
        }
      });
    return () => controller.abort();
  }, [showAgentPanel, showCopilotPicker, realtimeEpoch]);

  if (!showAgentPanel || !session) return null;

  const cliName = sessionCliName(session.cli);

  const assignedIds = new Set(session.agents.map((a) => a.agent_id));

  const handleLinkCopilot = async (copilotId: string) => {
    try {
      setLinkError(null);
      await linkCopilotSession(session.id, copilotId);
      setShowCopilotPicker(false);
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : 'Failed to link session');
    }
  };

  const handleUnlinkCopilot = async () => {
    try {
      setLinkError(null);
      await linkCopilotSession(session.id, null);
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : 'Failed to unlink session');
    }
  };

  const handleAssign = async (agentId: string) => {
    try {
      setAgentError(null);
      await assignAgent(session.id, agentId, selectedRole);
    } catch (err) {
      setAgentError(err instanceof Error ? err.message : 'Failed to assign agent');
    }
  };

  const handleUnassign = async (agentId: string) => {
    try {
      setAgentError(null);
      await unassignAgent(session.id, agentId);
    } catch (err) {
      setAgentError(err instanceof Error ? err.message : 'Failed to unassign agent');
    }
  };

  const toggleMergeSelection = (agentId: string) => {
    setMergeError(null);
    setAgentError(null);
    setMergeSelection((current) =>
      current.includes(agentId)
        ? current.filter((id) => id !== agentId)
        : [...current, agentId]
    );
  };

  const handleMerge = async () => {
    try {
      setMergeError(null);
      await mergeAgents(mergeSelection, mergeName.trim() || undefined);
      setMergeSelection([]);
      setMergeName('');
    } catch (err) {
      setMergeError(err instanceof Error ? err.message : 'Failed to merge agents');
    }
  };

  const handleDeleteAgent = async (agentId: string) => {
    try {
      setAgentError(null);
      await deleteAgent(agentId);
      setMergeSelection((current) => current.filter((id) => id !== agentId));
      if (editorFor === agentId) setEditorFor(null);
    } catch (err) {
      setAgentError(err instanceof Error ? err.message : 'Failed to delete agent');
    }
  };

  const displayedAgents = showAllAgents ? roster : agents;
  const selectedEditorAgent = editorFor && editorFor !== 'new'
    ? roster.find((a) => a.id === editorFor)
    : undefined;
  const mergePreview = roster
    .filter((a) => mergeSelection.includes(a.id))
    .map((a) => a.name)
    .join(' + ');

  return (
    <RightPanelFrame
      panel="session-manager"
      title="Session Manager"
      subtitle={session.name}
      icon={<Users size={15} className="text-canvas-accent" />}
      widthClass="w-80"
      onClose={() => setShowAgentPanel(false)}
    >
      {/* Linked CLI conversation */}
      <div className="px-4 py-3 border-b border-canvas-border">
        <h3 className="text-xs font-semibold text-canvas-muted uppercase tracking-wider mb-2">
          {cliName} Session
        </h3>
        {session.copilot_session_id ? (
          <div className="flex items-center gap-2 px-2 py-1.5 rounded-lg bg-emerald-900/20 border border-emerald-500/30">
            <Link size={12} className="text-emerald-400" />
            <span className="text-xs text-emerald-400 font-medium">Linked</span>
            <span className="text-[10px] text-canvas-muted ml-auto">{session.copilot_session_id.slice(0, 8)}…</span>
            <IconButton
              onClick={handleUnlinkCopilot}
              className="p-0.5 rounded hover:bg-red-900/30 text-canvas-muted hover:text-red-400"
              tooltip={`Unlink the ${cliName} session`}
            >
              <X size={12} />
            </IconButton>
          </div>
        ) : session.cli && session.cli !== 'copilot' ? (
          // The list of conversations to pick from only has Copilot's.
          <p className="text-[10px] text-canvas-muted leading-snug">
            Links by itself when {cliName} first runs in this session.
          </p>
        ) : (
          <>
            <IconButton
              onClick={() => setShowCopilotPicker(!showCopilotPicker)}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border border-dashed border-canvas-border text-canvas-muted hover:border-canvas-accent hover:text-canvas-accent transition-colors"
              tooltip="Link this manager session to a Copilot CLI conversation"
            >
              <Link size={12} />
              Link Copilot Session
            </IconButton>
            {showCopilotPicker && (
              <div className="mt-2 max-h-40 overflow-y-auto space-y-1">
                {copilotSessions.length === 0 ? (
                  <p className="text-[10px] text-canvas-muted italic">No Copilot sessions found</p>
                ) : copilotSessions.map((cs) => (
                  <button
                    key={cs.id}
                    onClick={() => handleLinkCopilot(cs.id)}
                    className="w-full text-left px-2 py-1.5 rounded-md border border-canvas-border hover:border-canvas-accent text-xs transition-colors"
                  >
                    <div className="text-canvas-text font-medium truncate">
                      {cs.summary || cs.id.slice(0, 12) + '…'}
                    </div>
                    <div className="text-[10px] text-canvas-muted">
                      {new Date(cs.created_at).toLocaleString()}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        {linkError && (
          <p className="mt-2 text-[10px] text-red-400 leading-snug">{linkError}</p>
        )}
      </div>

      {/* Assigned Agents */}
      <div className="px-4 py-3 border-b border-canvas-border">
        <h3 className="text-xs font-semibold text-canvas-muted uppercase tracking-wider mb-2">
          Assigned ({session.agents.length})
        </h3>
        {session.agents.length === 0 ? (
          <p className="text-xs text-canvas-muted italic">No agents assigned</p>
        ) : (
          <div className="space-y-1.5">
            {session.agents.map((agent) => (
              <div
                key={agent.agent_id}
                className="flex items-center gap-2 px-2 py-1.5 rounded-lg bg-canvas-bg border border-canvas-border"
              >
                <div className="w-3 h-3 rounded-full" style={{ backgroundColor: agent.agent_color }} />
                <div className="flex-1 min-w-0">
                  <span className="text-xs font-medium text-canvas-text">{agent.agent_name}</span>
                  <span className="text-[10px] ml-1.5 text-canvas-muted capitalize">
                    {agent.role}
                  </span>
                </div>
                <IconButton
                  onClick={() => handleUnassign(agent.agent_id)}
                  className="p-1 rounded hover:bg-red-900/30 text-canvas-muted hover:text-red-400"
                  tooltip={`Unassign ${agent.agent_name}`}
                >
                  <UserMinus size={12} />
                </IconButton>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Role selector */}
      <div className="px-4 py-2 border-b border-canvas-border">
        <div className="flex gap-1 p-0.5 bg-canvas-bg rounded-lg">
          {(['primary', 'sub'] as const).map((role) => (
            <button
              key={role}
              onClick={() => setSelectedRole(role)}
              className={`flex-1 text-xs py-1.5 rounded-md font-medium transition-colors capitalize
                ${selectedRole === role
                  ? 'bg-canvas-accent text-white'
                  : 'text-canvas-muted hover:text-canvas-text'
                }`}
            >
              {role}
            </button>
          ))}
        </div>
      </div>

      {/* Available Agents */}
      <div className="flex-1 overflow-y-auto px-4 py-3">
        <div className="flex items-center mb-2">
          <h3 className="text-xs font-semibold text-canvas-muted uppercase tracking-wider">
            {showAllAgents ? 'All Agents' : 'Available Agents'}
          </h3>
          <span className="ml-2 text-[10px] text-canvas-muted">
            {showAllAgents
              ? `${roster.length} across the system`
              : tab?.agent_pool_mode === 'all' ? 'full roster' : `${tab?.name ?? 'Project'} pool`}
          </span>
          <div className="flex-1" />
          <IconButton
            onClick={() => setShowAllAgents((value) => !value)}
            className="mr-1 flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] text-canvas-muted hover:text-canvas-accent hover:bg-canvas-accent/10"
            tooltip={showAllAgents ? 'Show only agents available to this session' : 'Manage every agent in the system'}
          >
            {showAllAgents ? 'Session pool' : 'Manage all'}
          </IconButton>
          <IconButton
            onClick={() => setEditorFor(editorFor === 'new' ? null : 'new')}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] text-canvas-muted hover:text-canvas-accent hover:bg-canvas-accent/10"
            tooltip="Create a new agent persona"
          >
            <Plus size={11} />
            New
          </IconButton>
        </div>
        {showAllAgents && tab?.agent_pool_mode === 'selected' && (
          <p className="mb-2 text-[10px] text-canvas-muted leading-snug">
            This view edits the system roster. Agents outside the “{tab.name}” pool must be added to the pool before assignment.
          </p>
        )}
        {agentError && (
          <p className="mb-2 text-[10px] text-red-400 leading-snug">{agentError}</p>
        )}
        <div className="space-y-1.5">
          {displayedAgents.map((agent) => {
            const isAssigned = assignedIds.has(agent.id);
            const isSelected = mergeSelection.includes(agent.id);
            const canAssign = availableIds.has(agent.id);
            return (
              <div
                key={agent.id}
                className={`flex items-center gap-2 px-2 py-2 rounded-lg border transition-colors
                  ${isSelected
                    ? 'border-canvas-accent bg-canvas-accent/10'
                    : isAssigned
                      ? 'border-canvas-accent/30 bg-canvas-accent/5 opacity-50'
                      : 'border-canvas-border hover:border-gray-500'
                  }`}
              >
                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={() => toggleMergeSelection(agent.id)}
                  className="accent-indigo-500 cursor-pointer"
                  title="Select for merging"
                />
                <div className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: agent.color }} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1">
                    <span className="text-xs font-medium text-canvas-text truncate">{agent.name}</span>
                    {agent.is_merged === 1 && (
                      <span className="text-[9px] px-1 rounded bg-canvas-accent/20 text-canvas-accent shrink-0">
                        merged
                      </span>
                    )}
                    {agent.is_builtin === 0 && agent.is_merged === 0 && (
                      <span className="text-[9px] px-1 rounded bg-emerald-500/20 text-emerald-400 shrink-0">
                        custom
                      </span>
                    )}
                    {agent.is_builtin === 1 && (
                      <span className="text-[9px] px-1 rounded bg-canvas-border text-canvas-muted shrink-0">
                        built-in
                      </span>
                    )}
                  </div>
                  {agent.description && (
                    <p className="text-[10px] text-canvas-muted truncate">{agent.description}</p>
                  )}
                  {agent.is_merged === 1 && agent.sources.length > 0 && (
                    <p className="text-[10px] text-canvas-muted truncate">
                      Sources: {agent.sources.map((source) => source.name).join(', ')}
                    </p>
                  )}
                  {agent.is_builtin === 1 && (
                    <p className="text-[10px] text-canvas-muted truncate">
                      Built-in agents are editable but cannot be deleted.
                    </p>
                  )}
                </div>
                <IconButton
                  onClick={() => setEditorFor(editorFor === agent.id ? null : agent.id)}
                  className="p-1 rounded hover:bg-canvas-border text-canvas-muted hover:text-canvas-text"
                  tooltip={`Edit ${agent.name}`}
                >
                  <Pencil size={12} />
                </IconButton>
                {agent.is_builtin === 0 ? (
                  <IconButton
                    onClick={() => handleDeleteAgent(agent.id)}
                    className="p-1 rounded hover:bg-red-900/30 text-canvas-muted hover:text-red-400"
                    tooltip={`Delete ${agent.name}`}
                  >
                    <Trash2 size={12} />
                  </IconButton>
                ) : (
                  <IconButton
                    disabled
                    className="p-1 rounded text-canvas-muted opacity-40 cursor-not-allowed"
                    tooltip="Built-in agents are permanent and cannot be deleted"
                  >
                    <Trash2 size={12} />
                  </IconButton>
                )}
                {!isAssigned && (
                  <IconButton
                    onClick={() => handleAssign(agent.id)}
                    disabled={!canAssign}
                    className="p-1 rounded hover:bg-canvas-accent/20 text-canvas-muted hover:text-canvas-accent disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-canvas-muted"
                    tooltip={canAssign
                      ? `Assign ${agent.name} as ${selectedRole}`
                      : `${agent.name} is not in this project's agent pool`}
                  >
                    <UserPlus size={12} />
                  </IconButton>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Create / edit an agent */}
      {(editorFor === 'new' || selectedEditorAgent) && (
        <AgentEditor
          agent={editorFor === 'new' ? undefined : selectedEditorAgent}
          onClose={() => setEditorFor(null)}
        />
      )}

      {/* Merge controls */}
      {mergeSelection.length > 0 && (
        <div className="px-4 py-3 border-t border-canvas-border space-y-2">
          <p className="text-[11px] text-canvas-muted">
            Merging <span className="text-canvas-text font-medium">{mergePreview}</span> into one agent
          </p>
          <input
            value={mergeName}
            onChange={(e) => setMergeName(e.target.value)}
            placeholder={mergePreview}
            className="w-full px-2 py-1.5 text-xs rounded-md bg-canvas-bg border border-canvas-border text-canvas-text placeholder:text-canvas-muted focus:outline-none focus:border-canvas-accent"
          />
          <div className="flex gap-2">
            <IconButton
              onClick={handleMerge}
              disabled={mergeSelection.length < 2}
              className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs rounded-lg bg-canvas-accent text-white font-medium disabled:opacity-40 disabled:cursor-not-allowed hover:opacity-90 transition-opacity"
              tooltip={`Merge ${mergeSelection.length} selected agents into one persona`}
            >
              <Merge size={12} />
              Merge {mergeSelection.length}
            </IconButton>
            <button
              onClick={() => { setMergeSelection([]); setMergeName(''); setMergeError(null); }}
              className="px-3 py-1.5 text-xs rounded-lg border border-canvas-border text-canvas-muted hover:text-canvas-text"
            >
              Clear
            </button>
          </div>
          {mergeSelection.length < 2 && (
            <p className="text-[10px] text-canvas-muted italic">Select at least two agents</p>
          )}
        </div>
      )}
      {mergeError && (
        <p className="px-4 pb-3 text-[10px] text-red-400">{mergeError}</p>
      )}
    </RightPanelFrame>
  );
}
