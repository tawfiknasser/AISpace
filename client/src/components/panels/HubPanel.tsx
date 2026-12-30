import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, MessagesSquare, Pause, Pencil, Pin, Play, Power, Send, Trash2, Undo2, UserPlus, Users, Volume2, VolumeX, X } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import {
  addHubMember, addTeamMember, createHubTask, fetchHubPosts, setSessionModel, deleteHub, deleteHubDecision, hubTaskAction, pinHubDecision, postToHub, removeHubMember,
  reviewHubPlan, setHubMemberMuted, setHubMemberProfile, shutdownHubMember, updateHub, type HubPatch,
} from '../../lib/api/api';
import type { HubPost, MessageHub, Session } from '../../types';
import RightPanelFrame from './RightPanelFrame';
import { useCliModels } from '../../hooks/useCli';
import { SESSION_CLI_INFO, sessionCliName } from '../../lib/sessions/sessionCli';
import ModelSelect from '../common/ModelSelect';
import CodespaceControls from '../sessions/CodespaceControls';
import { TeamMemberForm } from '../dialogs/TeamMemberForm';
import { PromptTemplatesButton } from '../dialogs/PromptTemplates';

const time = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

const input = 'w-full rounded border border-canvas-border bg-canvas-bg px-2 py-1 text-xs text-canvas-text focus:border-purple-400 focus:outline-none';
const smallButton = 'rounded border border-canvas-border px-2 py-0.5 text-[11px] text-canvas-muted hover:text-canvas-text disabled:opacity-40';

function PostItem({ post }: { post: HubPost }) {
  if (post.kind === 'pass') {
    return <li className="px-3 py-1 text-[10px] italic text-canvas-muted/70">{post.author_name} read and had nothing new · {time(post.created_at)}</li>;
  }
  if (post.kind === 'system') {
    return <li className="px-3 py-1 text-[11px] text-canvas-muted">· {post.body} <span className="text-[9px]">{time(post.created_at)}</span></li>;
  }
  const accent = post.kind === 'decision' ? 'border-l-amber-400' : post.kind === 'done' ? 'border-l-emerald-400'
    : post.author_session_id ? 'border-l-purple-400/60' : 'border-l-sky-400';
  return (
    <li className={`mx-2 my-1 rounded border-l-2 ${accent} bg-canvas-bg/60 px-2 py-1.5`} data-post-id={post.id}>
      <div className="flex items-center gap-1.5 text-[11px]">
        <span className="font-medium text-canvas-text">{post.author_name}</span>
        {post.kind === 'decision' && <span className="text-amber-300">pinned a decision</span>}
        {post.to && <span className="truncate text-canvas-muted">→ {post.to.join(', ')}</span>}
        {post.round > 0 && <span className="text-[9px] text-canvas-muted">round {post.round}</span>}
        <span className="ml-auto shrink-0 text-[9px] text-canvas-muted">{time(post.created_at)}</span>
      </div>
      <p className="mt-0.5 whitespace-pre-wrap break-words text-xs text-canvas-muted">{post.body}</p>
    </li>
  );
}

interface ChatPage { hubId: string; posts: HubPost[]; hasOlder: boolean; loadedOlder: boolean }

const freshPage = (hub: MessageHub): ChatPage =>
  ({ hubId: hub.id, posts: hub.posts, hasOlder: !!hub.has_older_posts, loadedOlder: false });

/** The newest page comes with the hub; older pages load on request and stay while new posts arrive. */
function ChatHistory({ hub }: { hub: MessageHub }) {
  const [page, setPage] = useState<ChatPage>(() => freshPage(hub));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPage((previous) => {
      if (previous.hubId !== hub.id) return freshPage(hub);
      const known = new Set(previous.posts.map((post) => post.id));
      // No overlap means a jump past what we hold (or a first page): start over from the newest page
      if (!hub.posts.some((post) => known.has(post.id))) return freshPage(hub);
      const added = hub.posts.filter((post) => !known.has(post.id));
      return added.length ? { ...previous, posts: [...previous.posts, ...added] } : previous;
    });
  }, [hub.id, hub.posts]);

  const current = page.hubId === hub.id ? page : freshPage(hub);

  const loadOlder = async () => {
    const oldest = current.posts[0];
    if (!oldest) return;
    setLoading(true);
    setError(null);
    try {
      const older = await fetchHubPosts(hub.id, oldest.id);
      setPage((previous) => {
        if (previous.hubId !== hub.id) return previous;
        const known = new Set(previous.posts.map((post) => post.id));
        return {
          ...previous,
          posts: [...older.posts.filter((post) => !known.has(post.id)), ...previous.posts],
          hasOlder: older.has_more,
          loadedOlder: true,
        };
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load older messages');
    } finally {
      setLoading(false);
    }
  };

  return (
    <ul aria-label="Group chat" className="-mx-3">
      {current.hasOlder && current.posts.length > 0 && (
        <li className="flex items-center gap-2 px-3 py-1">
          <button type="button" className={smallButton} disabled={loading} onClick={loadOlder}>
            {loading ? 'Loading…' : 'Show older messages'}
          </button>
          <span className="text-[10px] text-canvas-muted">Showing the latest {current.posts.length}</span>
        </li>
      )}
      {!current.hasOlder && current.loadedOlder && (
        <li className="px-3 py-1 text-[10px] text-canvas-muted">Start of the chat</li>
      )}
      {error && <li className="px-3 py-1 text-[11px] text-red-400" role="alert">{error}</li>}
      {current.posts.length === 0 && <li className="px-3 py-2 text-canvas-muted">No posts yet.</li>}
      {current.posts.map((post) => <PostItem key={post.id} post={post} />)}
    </ul>
  );
}

function CheckCommandField({ value, onSave }: { value: string; onSave: (value: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <label className="block text-[10px] text-canvas-muted">Quality check (runs when a teammate marks a task done)
      <input aria-label="Quality check command" value={draft} placeholder="npm test" onChange={(event) => setDraft(event.target.value)}
        onBlur={() => { if (draft.trim() !== value) onSave(draft.trim()); }} className={`${input} font-mono`} />
    </label>
  );
}

function NumberField({ label, value, onSave }: { label: string; value: number; onSave: (value: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  return (
    <label className="flex flex-col gap-0.5 text-[10px] text-canvas-muted">
      {label}
      <input
        type="number" min={1} value={draft} aria-label={label}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => { const next = Number(draft); if (Number.isInteger(next) && next > 0 && next !== value) onSave(next); else setDraft(String(value)); }}
        className={input}
      />
    </label>
  );
}

/** A member's own model and reasoning effort, from the lists of the CLI it runs. */
export function MemberModel({ name, session, busy, onSave }: {
  name: string; session: Session; busy: boolean; onSave: (settings: { model?: string; reasoning_effort?: string }) => void;
}) {
  const cli = session.cli ?? 'copilot';
  const models = useCliModels(cli);
  const { reasoningEfforts, autoModel } = SESSION_CLI_INFO[cli];
  const effort = session.reasoning_effort ?? '';
  const small = 'min-w-0 rounded border border-canvas-border bg-canvas-bg px-1 py-0 text-[9px] text-canvas-muted focus:border-purple-400 focus:outline-none';
  return (
    <div className="basis-full flex items-center gap-1 pl-3 text-[9px] text-canvas-muted">
      <ModelSelect aria-label={`${name} model`} cli={cli} value={session.model ?? ''} models={models} empty="Not set (keeps last model)"
        title={`${sessionCliName(cli)} keeps a session's last model, so clearing this does not switch back. Pick ${autoModel ? 'auto or a model' : 'a model'} to change it.`}
        disabled={busy} onChange={(model) => onSave({ model })} className={`${small} max-w-[150px]`} />
      <select aria-label={`${name} reasoning effort`} value={effort} disabled={busy}
        title="Reasoning effort. If the model does not offer it, AI Space drops it on the next wake."
        onChange={(e) => onSave({ reasoning_effort: e.target.value })} className={`${small} max-w-[90px]`}>
        <option value="">Effort: not set</option>
        {effort && !reasoningEfforts.includes(effort) && <option value={effort}>{effort}</option>}
        {reasoningEfforts.map((level) => <option key={level} value={level}>{level}</option>)}
      </select>
    </div>
  );
}

export default function HubPanel() {
  const hubId = useStore((state) => state.hubId);
  const messaging = useStore((state) => state.messaging);
  const sessions = useStore((state) => state.sessions);
  const closeHub = useStore((state) => state.closeHub);
  const setDocumentEditor = useStore((state) => state.setDocumentEditor);
  const upsertHub = useStore((state) => state.upsertHub);
  const storeSession = useStore((state) => state.updateSession);
  const machines = useStore((state) => state.machines);
  const hub: MessageHub | undefined = messaging?.hubs?.find((candidate) => candidate.id === hubId);
  const [tab, setTab] = useState<'chat' | 'tasks' | 'decisions'>('chat');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [body, setBody] = useState('');
  const [to, setTo] = useState('');
  const [taskTitle, setTaskTitle] = useState('');
  const [taskAreas, setTaskAreas] = useState('');
  const [taskAssignee, setTaskAssignee] = useState('');
  const [decision, setDecision] = useState('');
  const [goal, setGoal] = useState(hub?.goal ?? '');
  const [name, setName] = useState(hub?.name ?? '');
  const [adding, setAdding] = useState('');
  /** The open member form: 'new' adds a teammate, a session id edits that member. */
  const [memberForm, setMemberForm] = useState<string | null>(null);
  useEffect(() => { setMemberForm(null); }, [hub?.id]);
  useEffect(() => { setGoal(hub?.goal ?? ''); setName(hub?.name ?? ''); }, [hub?.id, hub?.goal, hub?.name]);

  const candidates = useMemo(() => {
    if (!hub) return [];
    const members = new Set(hub.members.map((member) => member.session_id));
    return sessions.filter((session) => session.tab_id === hub.tab_id && session.kind !== 'document' && !members.has(session.id));
  }, [hub, sessions]);

  if (!hub) {
    return (
      <RightPanelFrame panel="hub" title="Group chat" icon={<MessagesSquare size={16} className="text-purple-300" />} widthClass="w-[390px]" resizable onClose={closeHub}>
        <p className="p-4 text-xs text-canvas-muted">This group chat no longer exists.</p>
      </RightPanelFrame>
    );
  }

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const result = await action();
      if (result && typeof result === 'object' && 'members' in result && 'posts' in result) upsertHub(result as MessageHub);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); }
  };
  const patch = (value: HubPatch) => run(() => updateHub(hub.id, value));
  const closed = hub.status === 'closed';
  const team = hub.is_team;
  const kind = team ? 'Agent team' : 'Group chat';
  const workingMates = hub.members.filter((m) => m.session_id !== hub.lead_session_id && m.state !== 'stopped').length;
  const openTasks = hub.tasks.filter((task) => task.status !== 'done').length;
  // A team in a codespace shows where it works and lets the user open or stop it.
  const leadMachineId = sessions.find((session) => session.id === hub.lead_session_id)?.machine_id ?? null;
  const codespaceMachine = team && leadMachineId ? machines.find((machine) => machine.id === leadMachineId && machine.codespace) ?? null : null;

  return (
    <RightPanelFrame
      panel="hub"
      title={hub.name}
      subtitle={team
        ? `Agent team · ${workingMates} working teammate${workingMates === 1 ? '' : 's'}`
        : `Group chat · ${hub.members.length} member${hub.members.length === 1 ? '' : 's'}`}
      icon={team ? <Users size={16} className="text-purple-300" /> : <MessagesSquare size={16} className="text-purple-300" />}
      widthClass="w-[390px]"
      resizable
      onClose={closeHub}
      footer={!closed && tab === 'chat' ? (
        <form
          className="border-t border-canvas-border p-3 space-y-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!body.trim()) return;
            void run(async () => { const next = await postToHub(hub.id, body, to ? [to] : undefined); setBody(''); return next; });
          }}
        >
          <div className="flex items-center gap-2 text-[11px] text-canvas-muted">
            To
            <select aria-label="Send to" value={to} onChange={(event) => setTo(event.target.value)} className={`${input} w-auto`}>
              <option value="">Everyone</option>
              {hub.members.map((member) => <option key={member.session_id} value={member.session_id}>{member.name}</option>)}
            </select>
          </div>
          <textarea
            aria-label="Message the group"
            value={body}
            onChange={(event) => setBody(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) event.currentTarget.form?.requestSubmit(); }}
            rows={3}
            placeholder={hub.members.length ? 'Write to the group. Speaking resets the limits.' : 'Add members first.'}
            className={`${input} resize-y`}
          />
          <div className="flex items-center justify-between">
            <PromptTemplatesButton value={body} onChange={setBody} />
            <button type="submit" disabled={busy || !body.trim() || hub.members.length === 0}
              className="flex items-center gap-1 rounded bg-purple-500/80 px-2.5 py-1 text-xs font-medium text-white disabled:opacity-40">
              <Send size={12} /> Send
            </button>
          </div>
        </form>
      ) : undefined}
    >
      <div className="space-y-3 p-3 text-xs">
        {error && (
          <div role="alert" className="flex items-start gap-2 rounded border border-red-400/40 px-2 py-1.5 text-red-300">
            <span className="flex-1">{error}</span>
            <button type="button" aria-label="Dismiss" onClick={() => setError(null)}><X size={12} /></button>
          </div>
        )}
        {codespaceMachine?.codespace && (
          <section aria-label="Team codespace" className="rounded border border-sky-500/40 bg-sky-500/10 px-2 py-1.5">
            <p className="mb-1 truncate text-[11px] font-medium text-sky-100" title={codespaceMachine.codespace.name}>
              Works in codespace {codespaceMachine.codespace.repository ?? codespaceMachine.codespace.name}
              {codespaceMachine.codespace.branch ? ` · ${codespaceMachine.codespace.branch}` : ''}
            </p>
            <CodespaceControls machineId={codespaceMachine.id} codespace={codespaceMachine.codespace} compact onError={(err) => setError(err instanceof Error ? err.message : String(err))} />
          </section>
        )}
        {hub.status === 'paused' && (
          <div className="rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1.5 text-amber-200">
            {hub.pause_reason ?? 'Paused.'} {hub.held > 0 && `${hub.held} waiting.`}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5">
          {hub.status === 'open' && <button type="button" className={smallButton} disabled={busy} onClick={() => patch({ status: 'paused' })}><Pause size={11} className="inline" /> Pause</button>}
          {hub.status === 'paused' && <button type="button" className={smallButton} disabled={busy} onClick={() => patch({ status: 'open' })}><Play size={11} className="inline" /> Resume</button>}
          {!closed && (
            <button type="button" className={smallButton} disabled={busy}
              onClick={() => {
                const question = team
                  ? 'Clean up this team? All teammates stop, waiting messages are dropped and a summary document is saved.'
                  : 'Close this group chat? Waiting messages are dropped and a summary document is saved.';
                if (window.confirm(question)) void patch({ status: 'closed' });
              }}>
              <CheckCircle2 size={11} className="inline" /> {team ? 'Clean up team' : 'Close'}
            </button>
          )}
          {closed && <button type="button" className={smallButton} disabled={busy} onClick={() => patch({ status: 'open' })}><Undo2 size={11} className="inline" /> Reopen</button>}
          {hub.summary_document_id && (
            <button type="button" className={smallButton} onClick={() => setDocumentEditor(hub.summary_document_id!)}>Open summary</button>
          )}
          <button type="button" aria-label={team ? 'Delete team' : 'Delete group chat'} className={`${smallButton} ml-auto hover:!text-red-300`} disabled={busy}
            onClick={() => { if (window.confirm(`Delete "${hub.name}" and its history?`)) void run(async () => { await deleteHub(hub.id); closeHub(); }); }}>
            <Trash2 size={11} className="inline" />
          </button>
        </div>

        <p className="text-[11px] text-canvas-muted">
          Round {hub.round} of {hub.max_rounds} · {hub.agent_posts} of {hub.max_messages} agent posts · since {time(hub.budget_started_at)}.
          {' '}{hub.activity === 'talking' ? 'Members are reading or replying.' : hub.activity === 'quiet' ? 'Quiet: nobody has anything new.' : ''}
        </p>

        <details className="rounded border border-canvas-border">
          <summary className="cursor-pointer px-2 py-1 text-[11px] text-canvas-muted">Settings</summary>
          <div className="space-y-2 p-2">
            <label className="block text-[10px] text-canvas-muted">Name
              <input aria-label="Hub name" value={name} onChange={(event) => setName(event.target.value)}
                onBlur={() => { if (name.trim() && name !== hub.name) void patch({ name }); }} className={input} />
            </label>
            <label className="block text-[10px] text-canvas-muted">Goal
              <textarea aria-label="Hub goal" rows={2} value={goal} onChange={(event) => setGoal(event.target.value)}
                onBlur={() => { if (goal !== hub.goal) void patch({ goal }); }} className={`${input} resize-y`} />
            </label>
            <label className="block text-[10px] text-canvas-muted">Lead (splits work, pins decisions, ends the chat)
              <select aria-label="Lead" value={hub.lead_session_id ?? ''} onChange={(event) => patch({ leadSessionId: event.target.value || null })} className={input}>
                <option value="">No lead (you decide)</option>
                {hub.members.map((member) => <option key={member.session_id} value={member.session_id}>{member.name}</option>)}
              </select>
            </label>
            <div className="grid grid-cols-3 gap-2">
              <NumberField label="Max rounds" value={hub.max_rounds} onSave={(maxRounds) => patch({ maxRounds })} />
              <NumberField label="Max agent posts" value={hub.max_messages} onSave={(maxMessages) => patch({ maxMessages })} />
              <NumberField label="Max minutes" value={hub.max_minutes} onSave={(maxMinutes) => patch({ maxMinutes })} />
            </div>
            <p className="text-[10px] text-canvas-muted">When a limit is reached the chat pauses until you speak or resume.</p>
            {team && (
              <>
                <label className="flex items-center gap-1.5 text-[10px] text-canvas-muted">
                  <input type="checkbox" aria-label="Require plan approval" checked={hub.require_plan} onChange={(event) => patch({ requirePlan: event.target.checked })} />
                  Require plan approval before teammates finish tasks
                </label>
                <CheckCommandField value={hub.check_command ?? ''} onSave={(checkCommand) => patch({ checkCommand: checkCommand || null })} />
                {hub.project_dir && <p className="text-[10px] text-canvas-muted">Project folder: <span className="font-mono">{hub.project_dir}</span></p>}
              </>
            )}
          </div>
        </details>

        <section aria-label="Members">
          <h3 className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-canvas-muted">{team ? 'Team' : 'Members'}</h3>
          <ul className="space-y-0.5">
            {hub.members.map((member) => (
              <li key={member.session_id} className="flex flex-wrap items-center gap-x-1.5" data-member-id={member.session_id}>
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${member.busy ? 'bg-sky-400' : 'bg-canvas-border'}`} title={member.busy ? 'Working' : 'Idle'} />
                <span className={`truncate ${member.muted ? 'text-canvas-muted line-through' : 'text-canvas-text'}`} title={member.role || undefined}>{member.name}</span>
                {member.session_id === hub.lead_session_id && <span className="text-[9px] text-purple-300">lead</span>}
                {team && member.role && member.session_id !== hub.lead_session_id && (
                  <span className="truncate max-w-[110px] text-[9px] text-canvas-muted" title={member.role}>{member.role.split(':')[0]}</span>
                )}
                {team && member.instructions && <span className="text-[9px] text-purple-300/80" title={member.instructions}>· instructions</span>}
                {member.state === 'shutdown_requested' && <span className="text-[9px] text-amber-300">asked to stop</span>}
                {member.state === 'stopped' && <span className="text-[9px] text-canvas-muted">stopped</span>}
                {member.done_vote && <span className="text-[9px] text-emerald-300">done</span>}
                {team && !closed && member.session_id !== hub.lead_session_id && member.state !== 'stopped' && (
                  <>
                    {member.state === 'active' && (
                      <button type="button" className="ml-auto p-0.5 text-canvas-muted hover:text-amber-300" aria-label={`Ask ${member.name} to shut down`}
                        title="Ask to shut down: it finishes or explains why not" onClick={() => run(() => shutdownHubMember(hub.id, member.session_id))}><Power size={12} /></button>
                    )}
                    <button type="button" className={`${member.state === 'active' ? '' : 'ml-auto '}rounded px-1 text-[9px] text-canvas-muted hover:text-red-300`} aria-label={`Stop ${member.name} now`}
                      title="Stop now: it gets no more messages and its claims are released"
                      onClick={() => { if (window.confirm(`Stop ${member.name} now? Its claimed tasks go back to the board.`)) void run(() => shutdownHubMember(hub.id, member.session_id, true)); }}>Stop</button>
                  </>
                )}
                <button type="button" className={`${team && !closed && member.session_id !== hub.lead_session_id && member.state !== 'stopped' ? '' : 'ml-auto '}p-0.5 text-canvas-muted hover:text-canvas-text`} aria-label={member.muted ? `Unmute ${member.name}` : `Mute ${member.name}`}
                  title={member.state === 'stopped' ? 'Bring back to the team' : member.muted ? 'Unmute' : 'Mute: stop waking it for this chat'} onClick={() => run(() => setHubMemberMuted(hub.id, member.session_id, !member.muted))}>
                  {member.muted ? <VolumeX size={12} /> : <Volume2 size={12} />}
                </button>
                {team && !closed && (
                  <button type="button" className="p-0.5 text-canvas-muted hover:text-purple-300" aria-label={`Edit ${member.name}`}
                    title="Edit role and instructions" aria-expanded={memberForm === member.session_id}
                    onClick={() => setMemberForm(memberForm === member.session_id ? null : member.session_id)}><Pencil size={12} /></button>
                )}
                <button type="button" className="p-0.5 text-canvas-muted hover:text-red-300" aria-label={`Remove ${member.name}`}
                  onClick={() => run(() => removeHubMember(hub.id, member.session_id))}><X size={12} /></button>
                {team && !closed && memberForm === member.session_id && (
                  <TeamMemberForm mode="edit" busy={busy} initial={{ name: member.name, role: member.role, instructions: member.instructions ?? '' }}
                    onCancel={() => setMemberForm(null)}
                    onSubmit={(draft) => run(async () => {
                      const next = await setHubMemberProfile(hub.id, member.session_id, { role: draft.role, instructions: draft.instructions });
                      setMemberForm(null);
                      return next;
                    })} />
                )}
                {team && (() => {
                  const session = sessions.find((candidate) => candidate.id === member.session_id);
                  if (!session || session.copilot_app_managed === 1) return null;
                  const save = (settings: { model?: string; reasoning_effort?: string }) => {
                    setBusy(true);
                    setError(null);
                    setSessionModel(session.id, settings).then(storeSession)
                      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
                      .finally(() => setBusy(false));
                  };
                  return <MemberModel name={member.name} session={session} busy={busy} onSave={save} />;
                })()}
              </li>
            ))}
          </ul>
          {team && !closed && hub.lead_session_id && (memberForm === 'new' ? (
            <TeamMemberForm mode="add" busy={busy} cli={sessions.find((session) => session.id === hub.lead_session_id)?.cli} onCancel={() => setMemberForm(null)}
              onSubmit={(draft) => run(async () => {
                const result = await addTeamMember(hub.id, {
                  name: draft.name.trim(), role: draft.role.trim(), instructions: draft.instructions.trim() || undefined, model: draft.model || undefined,
                });
                setMemberForm(null);
                return result.hub;
              })} />
          ) : (
            <button type="button" className={`${smallButton} mt-1.5`} onClick={() => setMemberForm('new')}
              title="Start a new teammate session with its own role and instructions">
              <UserPlus size={11} className="inline -mt-0.5 mr-0.5" />Add teammate
            </button>
          ))}
          {candidates.length > 0 && (
            <div className="mt-1.5 flex gap-1.5">
              <select aria-label="Add member" value={adding} onChange={(event) => setAdding(event.target.value)} className={input}>
                <option value="">Add a session…</option>
                {candidates.map((session) => <option key={session.id} value={session.id}>{session.name}</option>)}
              </select>
              <button type="button" className={smallButton} disabled={!adding || busy}
                onClick={() => run(async () => { const next = await addHubMember(hub.id, adding); setAdding(''); return next; })}>Add</button>
            </div>
          )}
        </section>

        <div role="tablist" className="flex gap-1 border-b border-canvas-border">
          {([['chat', `Chat (${hub.post_count})`], ['tasks', `Tasks (${openTasks})`], ['decisions', `Decisions (${hub.decisions.length})`]] as const).map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
              className={`px-2 py-1 text-[11px] ${tab === key ? 'border-b-2 border-purple-400 text-canvas-text' : 'text-canvas-muted'}`}>{label}</button>
          ))}
        </div>

        {tab === 'chat' && (
          <ChatHistory hub={hub} />
        )}

        {tab === 'tasks' && (
          <section aria-label="Tasks" className="space-y-2">
            <ul className="space-y-1.5">
              {hub.tasks.length === 0 && <li className="text-canvas-muted">No tasks. Members claim tasks before they work, so nobody does the same thing twice.</li>}
              {hub.tasks.map((task) => (
                <li key={task.id} className="rounded border border-canvas-border px-2 py-1.5" data-task-id={task.id}>
                  <div className="flex items-center gap-1.5">
                    <span className={`text-[9px] font-semibold uppercase ${task.status === 'done' ? 'text-emerald-300' : task.status === 'claimed' ? 'text-sky-300' : 'text-canvas-muted'}`}>{task.status}</span>
                    <span className="truncate text-canvas-text">{task.title}</span>
                  </div>
                  <div className="text-[10px] text-canvas-muted">
                    {task.owner_name && <>Owner: {task.owner_name}. </>}
                    {task.areas.length > 0 && <>Areas: {task.areas.join(', ')}. </>}
                    {task.depends_on.length > 0 && <>After: {task.depends_on.map((id) => hub.tasks.find((t) => t.id === id)?.title ?? id).join(', ')}. </>}
                    {task.result && <>Result: {task.result}</>}
                  </div>
                  {task.plan_status && (
                    <div className="mt-1 rounded bg-canvas-bg/60 px-1.5 py-1 text-[10px]">
                      <span className={`font-semibold ${task.plan_status === 'approved' ? 'text-emerald-300' : task.plan_status === 'rejected' ? 'text-red-300' : 'text-amber-300'}`}>
                        Plan {task.plan_status === 'submitted' ? 'waiting for review' : task.plan_status}
                      </span>
                      {task.plan && <p className="mt-0.5 whitespace-pre-wrap text-canvas-text">{task.plan}</p>}
                      {task.plan_feedback && <p className="mt-0.5 text-canvas-muted">Feedback: {task.plan_feedback}</p>}
                      {task.plan_status === 'submitted' && !closed && (
                        <div className="mt-1 flex gap-1.5">
                          <button type="button" className={smallButton} onClick={() => run(() => reviewHubPlan(hub.id, task.id, true))}>Approve plan</button>
                          <button type="button" className={smallButton} onClick={() => {
                            const feedback = window.prompt('What should change in this plan?');
                            if (feedback?.trim()) void run(() => reviewHubPlan(hub.id, task.id, false, feedback.trim()));
                          }}>Reject…</button>
                        </div>
                      )}
                    </div>
                  )}
                  <div className="mt-1 flex gap-1.5">
                    {task.status === 'claimed' && <button type="button" className={smallButton} onClick={() => run(() => hubTaskAction(hub.id, task.id, 'release'))}>Release</button>}
                    {task.status !== 'done' && <button type="button" className={smallButton} onClick={() => run(() => hubTaskAction(hub.id, task.id, 'done'))}>Mark done</button>}
                    <button type="button" aria-label={`Delete task ${task.title}`} className={`${smallButton} ml-auto`} onClick={() => run(() => hubTaskAction(hub.id, task.id, 'delete'))}><Trash2 size={11} /></button>
                  </div>
                </li>
              ))}
            </ul>
            {!closed && (
              <form className="space-y-1.5 rounded border border-canvas-border p-2" onSubmit={(event) => {
                event.preventDefault();
                if (!taskTitle.trim()) return;
                const areas = taskAreas.split(',').map((area) => area.trim()).filter(Boolean);
                void run(async () => {
                  const next = await createHubTask(hub.id, { title: taskTitle, areas, assignee: taskAssignee || null });
                  setTaskTitle(''); setTaskAreas(''); setTaskAssignee('');
                  return next;
                });
              }}>
                <input aria-label="Task title" placeholder="New task" value={taskTitle} onChange={(event) => setTaskTitle(event.target.value)} className={input} />
                <input aria-label="Task areas" placeholder="Files or folders it touches, comma separated (optional)" value={taskAreas} onChange={(event) => setTaskAreas(event.target.value)} className={input} />
                <div className="flex gap-1.5">
                  <select aria-label="Assign to" value={taskAssignee} onChange={(event) => setTaskAssignee(event.target.value)} className={input}>
                    <option value="">Anyone can claim it</option>
                    {hub.members.map((member) => <option key={member.session_id} value={member.session_id}>{member.name}</option>)}
                  </select>
                  <button type="submit" className={smallButton} disabled={busy || !taskTitle.trim()}>Add task</button>
                </div>
              </form>
            )}
          </section>
        )}

        {tab === 'decisions' && (
          <section aria-label="Decisions" className="space-y-2">
            <ul className="space-y-1">
              {hub.decisions.length === 0 && <li className="text-canvas-muted">No decisions yet. Pinned decisions are shown to every member each time.</li>}
              {hub.decisions.map((item) => (
                <li key={item.id} className="flex items-start gap-1.5">
                  <Pin size={11} className="mt-0.5 shrink-0 text-amber-300" />
                  <span className="flex-1">{item.text} <span className="text-[10px] text-canvas-muted">— {item.by_name}</span></span>
                  <button type="button" aria-label="Unpin decision" className="p-0.5 text-canvas-muted hover:text-red-300" onClick={() => run(() => deleteHubDecision(hub.id, item.id))}><X size={11} /></button>
                </li>
              ))}
            </ul>
            {!closed && (
              <form className="flex gap-1.5" onSubmit={(event) => {
                event.preventDefault();
                if (!decision.trim()) return;
                void run(async () => { const next = await pinHubDecision(hub.id, decision); setDecision(''); return next; });
              }}>
                <input aria-label="New decision" placeholder="Pin a decision" value={decision} onChange={(event) => setDecision(event.target.value)} className={input} />
                <button type="submit" className={smallButton} disabled={busy || !decision.trim()}>Pin</button>
              </form>
            )}
          </section>
        )}
      </div>
    </RightPanelFrame>
  );
}
