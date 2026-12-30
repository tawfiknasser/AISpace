import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlarmClock, Bell, Check, CircleDot, ExternalLink, ListTodo, MessageSquareReply, Pause, Pencil, Play, Plus, RotateCcw, Server, Sparkles, Trash2 } from 'lucide-react';
import { clearDoneTodos, createTodo, deleteTodo, runTodo, updateTodo } from '../../lib/api/api';
import { PERMISSION_OPTIONS } from '../../lib/sessions/sessionPermissions';
import { sessionCliName } from '../../lib/sessions/sessionCli';
import { useDefaultCli } from '../../hooks/useCli';
import { useStore } from '../../lib/state/store';
import {
  ACTION_LABELS, draftFromTodo, draftProblem, emptyTodoDraft, fromLocalInput, groupTodos, outcomeLabel,
  timePresets, toLocalInput, todoPayload, whenLabel,
  type Todo, type TodoAction, type TodoDraft,
} from '../../lib/projects/todos';
import type { PermissionMode } from '../../types';
import RightPanelFrame from './RightPanelFrame';
import { PromptTemplatesButton } from '../dialogs/PromptTemplates';

const button = 'rounded border border-canvas-border px-2 py-1 text-[11px] text-canvas-text hover:border-canvas-accent disabled:opacity-40';
const primary = 'rounded bg-canvas-accent px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-40';
const field = 'mt-1 w-full rounded-md border border-canvas-border bg-canvas-bg px-2 py-1.5 text-xs text-canvas-text placeholder:text-canvas-muted/70 focus:border-canvas-accent focus:outline-none';
const doneButton = 'flex items-center gap-1 rounded border border-emerald-400/60 bg-emerald-500/15 px-2 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40';
const chip = (active: boolean) => `rounded-full border px-2 py-0.5 text-[10px] ${active
  ? 'border-canvas-accent bg-canvas-accent/20 text-canvas-text'
  : 'border-canvas-border text-canvas-muted hover:text-canvas-text hover:border-canvas-accent'}`;

const ACTION_ICONS: Record<TodoAction, React.ReactNode> = {
  remind: <Bell size={11} aria-hidden="true" />,
  prompt: <Sparkles size={11} aria-hidden="true" />,
  follow_up: <MessageSquareReply size={11} aria-hidden="true" />,
};

export function TodoForm({ initial, submitLabel, onSubmit, onCancel }: {
  initial: TodoDraft;
  submitLabel: string;
  onSubmit: (draft: TodoDraft) => Promise<void>;
  onCancel?: () => void;
}) {
  const tabs = useStore((state) => state.tabs);
  const sessions = useStore((state) => state.sessions);
  const machines = useStore((state) => state.machines);
  const [draft, setDraft] = useState<TodoDraft>(initial);
  const defaultCli = useDefaultCli();
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const presets = useMemo(() => timePresets(), []);
  const patch = (value: Partial<TodoDraft>) => setDraft((current) => ({ ...current, ...value }));
  const problem = draftProblem(draft);
  const tabName = useCallback((id: string | null) => tabs.find((tab) => tab.id === id)?.name ?? 'Project', [tabs]);
  const sessionChoices = useMemo(() => sessions
    .filter((session) => session.kind !== 'document')
    .sort((a, b) => tabName(a.tab_id).localeCompare(tabName(b.tab_id)) || (a.name ?? '').localeCompare(b.name ?? '')), [sessions, tabName]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(draft);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-2.5 rounded-lg border border-canvas-border bg-canvas-bg/40 p-2.5" aria-label={submitLabel}>
      <label className="block">
        <span className="text-[11px] font-medium text-canvas-text">What needs doing?</span>
        <input
          aria-label="To-do title"
          value={draft.title}
          onChange={(event) => patch({ title: event.target.value })}
          placeholder={draft.action === 'remind' ? 'e.g. Check the PR review' : 'Optional — the prompt is used if empty'}
          className={field}
        />
      </label>

      <div>
        <span className="text-[11px] font-medium text-canvas-text">When</span>
        <div className="mt-1 flex flex-wrap gap-1">
          <button type="button" className={chip(!draft.dueAt && !picking)} onClick={() => { setPicking(false); patch({ dueAt: null }); }}>
            Anytime
          </button>
          {presets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={chip(!picking && draft.dueAt === preset.at.toISOString())}
              onClick={() => { setPicking(false); patch({ dueAt: preset.at.toISOString() }); }}
            >
              {preset.label}
            </button>
          ))}
          <button type="button" className={chip(picking)} onClick={() => setPicking(true)}>Pick a time…</button>
        </div>
        {(picking || (draft.dueAt && !presets.some((preset) => preset.at.toISOString() === draft.dueAt))) && (
          <input
            type="datetime-local"
            aria-label="Due time"
            value={toLocalInput(draft.dueAt)}
            onChange={(event) => patch({ dueAt: fromLocalInput(event.target.value) })}
            className={field}
          />
        )}
        {draft.dueAt && <p className="mt-1 text-[10px] text-canvas-muted">Due {whenLabel(draft.dueAt)}</p>}
      </div>

      <fieldset>
        <legend className="text-[11px] font-medium text-canvas-text">Then</legend>
        <div className="mt-1 space-y-1">
          {(Object.keys(ACTION_LABELS) as TodoAction[]).map((action) => (
            <label key={action} className="flex cursor-pointer items-center gap-2 text-[11px] text-canvas-text">
              <input
                type="radio"
                name="todo-action"
                className="accent-indigo-500"
                checked={draft.action === action}
                onChange={() => patch({ action })}
              />
              <span className="flex items-center gap-1">{ACTION_ICONS[action]} {ACTION_LABELS[action]}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {draft.action === 'prompt' && (
        <div className="space-y-2 border-l-2 border-canvas-accent/40 pl-2">
          <label className="block">
            <span className="text-[11px] text-canvas-muted">Project tab</span>
            <select aria-label="Project tab" value={draft.tabId ?? ''} onChange={(event) => patch({ tabId: event.target.value || null })} className={field}>
              <option value="">Choose…</option>
              {tabs.map((tab) => <option key={tab.id} value={tab.id}>{tab.name}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="flex items-center gap-1 text-[11px] text-canvas-muted"><Server size={11} /> Runs on</span>
            <select
              aria-label="Runs on"
              value={draft.machineId ?? ''}
              onChange={(event) => patch({
                machineId: event.target.value || null,
                ...(event.target.value && draft.permissionMode === 'ask' ? { permissionMode: 'workspace_tools' as PermissionMode } : {}),
              })}
              className={field}
            >
              <option value="">This computer</option>
              {machines.map((machine) => <option key={machine.id} value={machine.id}>{machine.name}{machine.online ? '' : ' · offline'}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="text-[11px] text-canvas-muted">Permissions</span>
            <select
              aria-label="Permissions"
              value={draft.permissionMode}
              onChange={(event) => patch({ permissionMode: event.target.value as PermissionMode })}
              className={field}
            >
              {PERMISSION_OPTIONS.map((option) => (
                <option key={option.value} value={option.value} disabled={!!draft.machineId && option.value === 'ask'}>{option.label}</option>
              ))}
            </select>
          </label>
        </div>
      )}

      {draft.action === 'follow_up' && (
        <div className="border-l-2 border-canvas-accent/40 pl-2">
          <label className="block">
            <span className="text-[11px] text-canvas-muted">Session</span>
            <select aria-label="Session" value={draft.sessionId ?? ''} onChange={(event) => patch({ sessionId: event.target.value || null })} className={field}>
              <option value="">Choose…</option>
              {sessionChoices.map((session) => (
                <option key={session.id} value={session.id}>{tabName(session.tab_id)} · {session.name || session.id.slice(0, 8)}</option>
              ))}
            </select>
          </label>
        </div>
      )}

      {draft.action !== 'remind' && (
        <label className="block">
          <span className="text-[11px] font-medium text-canvas-text">{draft.action === 'prompt' ? 'Prompt' : 'What should the session do?'}</span>
          <textarea
            aria-label="Prompt"
            value={draft.prompt}
            onChange={(event) => patch({ prompt: event.target.value })}
            rows={3}
            placeholder={draft.action === 'prompt' ? 'What the new session starts with.' : 'e.g. Check if the build passed and fix what failed.'}
            className={`${field} resize-y`}
          />
          <PromptTemplatesButton value={draft.prompt} onChange={(prompt) => patch({ prompt })} className="mr-2" />
          <span className="text-[10px] text-canvas-muted">
            {draft.action === 'prompt'
              ? `At the due time a terminal opens with ${sessionCliName(draft.machineId ? 'copilot' : defaultCli)} already working on it.`
              : 'At the due time the session opens in a terminal with this prompt. If it is busy, it gets it as a message.'}
          </span>
        </label>
      )}

      <label className="block">
        <span className="text-[11px] text-canvas-muted">Notes (optional)</span>
        <textarea aria-label="Notes" value={draft.notes} onChange={(event) => patch({ notes: event.target.value })} rows={2} className={`${field} resize-y`} />
      </label>

      {error && <p role="alert" className="text-[11px] text-red-300">{error}</p>}
      <div className="flex justify-end gap-2">
        {onCancel && <button type="button" className={button} onClick={onCancel}>Cancel</button>}
        <button type="submit" className={primary} disabled={busy || !!problem} title={problem ?? undefined}>{busy ? 'Saving…' : submitLabel}</button>
      </div>
    </form>
  );
}

type DoneHandler = (todo: Todo) => void;

function TodoRow({ todo, highlighted, onError, onDone }: {
  todo: Todo; highlighted: boolean; onError: (message: string) => void; onDone: DoneHandler;
}) {
  const sessions = useStore((state) => state.sessions);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLLIElement>(null);

  useEffect(() => {
    if (highlighted) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [highlighted]);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      useStore.getState().bumpTodos();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const linkedId = todo.resultSessionId ?? todo.sessionId;
  const linked = linkedId ? sessions.find((session) => session.id === linkedId) : undefined;
  const author = todo.createdBySessionId ? sessions.find((session) => session.id === todo.createdBySessionId) : undefined;
  const openLinked = () => {
    if (!linked) return;
    const state = useStore.getState();
    if (linked.tab_id) state.setActiveTab(linked.tab_id);
    state.focusSession(linked.id);
  };
  const markDone = () => act(async () => { await updateTodo(todo.id, { done: true }); onDone(todo); });
  const snooze = (dueAt: Date) => act(() => updateTodo(todo.id, { dueAt: dueAt.toISOString() }));
  const tomorrow = timePresets().find((preset) => preset.id === 'tomorrow')!.at;

  if (editing) {
    return (
      <li ref={ref}>
        <TodoForm
          initial={draftFromTodo(todo)}
          submitLabel="Save"
          onCancel={() => setEditing(false)}
          onSubmit={async (draft) => {
            await updateTodo(todo.id, todoPayload(draft));
            setEditing(false);
            useStore.getState().bumpTodos();
          }}
        />
      </li>
    );
  }

  const outcome = outcomeLabel(todo);
  const inProgress = !todo.done && todo.status === 'in_progress';
  return (
    <li
      ref={ref}
      data-todo-id={todo.id}
      className={`rounded-lg border p-2 ${highlighted ? 'border-canvas-accent bg-canvas-accent/10' : 'border-canvas-border bg-canvas-bg/40'}`}
    >
      <div className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-0.5 accent-indigo-500"
          aria-label={todo.done ? `Mark "${todo.title}" not done` : `Mark "${todo.title}" done`}
          checked={todo.done}
          disabled={busy}
          onChange={(event) => (event.target.checked ? markDone() : act(() => updateTodo(todo.id, { done: false })))}
        />
        <div className="min-w-0 flex-1">
          <p className={`break-words text-xs ${todo.done ? 'text-canvas-muted line-through' : 'text-canvas-text'}`}>
            {inProgress && (
              <span className="mr-1.5 inline-flex items-center gap-1 rounded-full bg-sky-500/20 px-1.5 py-px align-middle text-[9px] font-medium text-sky-300">
                <CircleDot size={9} aria-hidden="true" /> In progress
              </span>
            )}
            {todo.title}
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[10px] text-canvas-muted">
            <span className="flex items-center gap-1">{ACTION_ICONS[todo.action]} {ACTION_LABELS[todo.action]}</span>
            {todo.dueAt && <span className="flex items-center gap-1"><AlarmClock size={10} aria-hidden="true" /> {whenLabel(todo.dueAt)}</span>}
            {author && <span>Added by {author.name || 'a session'}</span>}
          </p>
          {todo.prompt && todo.prompt.trim() !== todo.title && <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-[10px] text-canvas-muted">“{todo.prompt}”</p>}
          {todo.notes && <p className="mt-1 whitespace-pre-wrap text-[10px] text-canvas-muted">{todo.notes}</p>}
          {outcome && (
            <p className={`mt-1 text-[10px] ${todo.outcome === 'failed' ? 'text-red-300' : 'text-amber-200'}`}>{outcome}</p>
          )}
          <div className="mt-1.5 flex flex-wrap gap-1">
            {linked && (
              <button type="button" className={`${button} flex items-center gap-1`} onClick={openLinked} aria-label={`Open session ${linked.name}`}>
                <ExternalLink size={10} /> Open session
              </button>
            )}
            {!todo.done && !inProgress && (
              <button
                type="button"
                className={`${button} flex items-center gap-1`}
                disabled={busy}
                onClick={() => act(() => updateTodo(todo.id, { status: 'in_progress' }))}
                aria-label={`Start "${todo.title}"`}
                title="Mark in progress"
              >
                <CircleDot size={10} /> Start
              </button>
            )}
            {!todo.done && (
              <button type="button" className={doneButton} disabled={busy} onClick={markDone} aria-label={`Done: "${todo.title}"`} title="Mark done">
                <Check size={10} /> Done
              </button>
            )}
            {inProgress && (
              <button
                type="button"
                className={`${button} flex items-center gap-1`}
                disabled={busy}
                onClick={() => act(() => updateTodo(todo.id, { status: 'open' }))}
                aria-label={`Stop "${todo.title}"`}
                title="Back to not started"
              >
                <Pause size={10} /> Stop
              </button>
            )}
            {todo.done && (
              <button
                type="button"
                className={`${button} flex items-center gap-1`}
                disabled={busy}
                onClick={() => act(() => updateTodo(todo.id, { done: false }))}
                aria-label={`Reopen "${todo.title}"`}
              >
                <RotateCcw size={10} /> Reopen
              </button>
            )}
            {!todo.done && todo.action !== 'remind' && (
              <button
                type="button"
                className={`${button} flex items-center gap-1`}
                disabled={busy || todo.outcome === 'firing'}
                onClick={() => act(() => runTodo(todo.id))}
                aria-label={`Do "${todo.title}" now`}
              >
                <Play size={10} /> Do it now
              </button>
            )}
            {!todo.done && (todo.firedAt || todo.dueAt) && (
              <>
                <button type="button" className={button} disabled={busy} onClick={() => snooze(new Date(Date.now() + 60 * 60_000))}>+1 hour</button>
                <button type="button" className={button} disabled={busy} onClick={() => snooze(tomorrow)}>Tomorrow</button>
              </>
            )}
            <button type="button" className={button} disabled={busy} onClick={() => setEditing(true)} aria-label={`Edit "${todo.title}"`}><Pencil size={10} /></button>
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => { if (window.confirm(`Delete "${todo.title}"?`)) void act(() => deleteTodo(todo.id)); }}
              aria-label={`Delete "${todo.title}"`}
            >
              <Trash2 size={10} />
            </button>
          </div>
        </div>
      </div>
    </li>
  );
}

function Group({ title, todos, focusId, onError, onDone, hint }: {
  title: string; todos: Todo[]; focusId: string | null; onError: (message: string) => void; onDone: DoneHandler; hint?: string;
}) {
  if (todos.length === 0) return null;
  return (
    <section aria-label={title}>
      <h3 className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-canvas-muted">{title} · {todos.length}</h3>
      {hint && <p className="-mt-1 mb-1.5 text-[10px] text-canvas-muted">{hint}</p>}
      <ul className="space-y-1.5">
        {todos.map((todo) => <TodoRow key={todo.id} todo={todo} highlighted={todo.id === focusId} onError={onError} onDone={onDone} />)}
      </ul>
    </section>
  );
}

export default function TodoPanel() {
  const todos = useStore((state) => state.todos);
  const focusId = useStore((state) => state.todoFocusId);
  const activeTabId = useStore((state) => state.activeTabId);
  const activeSessionId = useStore((state) => state.activeSessionId);
  const [adding, setAdding] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justDone, setJustDone] = useState<Todo | null>(null);
  const groups = useMemo(() => groupTodos(todos), [todos]);

  const close = useCallback(() => {
    if (useStore.getState().activeRightPanel === 'todos') useStore.setState({ activeRightPanel: null, todoFocusId: null });
  }, []);

  useEffect(() => { if (groups.done.length === 0) setShowDone(false); }, [groups.done.length]);
  useEffect(() => {
    if (!justDone) return;
    const timer = window.setTimeout(() => setJustDone(null), 8000);
    return () => window.clearTimeout(timer);
  }, [justDone]);
  const undoDone = () => {
    if (!justDone) return;
    const { id, status } = justDone;
    setJustDone(null);
    updateTodo(id, { status: status === 'done' ? 'open' : status })
      .then(() => useStore.getState().bumpTodos())
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  };

  const empty = todos.length === 0;
  return (
    <RightPanelFrame
      panel="todos"
      title="To-do"
      subtitle="Reminders, prompts and follow-ups for later"
      icon={<ListTodo size={16} className="text-canvas-accent" />}
      widthClass="w-[390px]"
      onClose={close}
    >
      <div className="space-y-4 p-3">
        {error && (
          <p role="alert" className="rounded border border-red-400/40 bg-red-500/10 p-2 text-[11px] text-red-300">
            {error} <button type="button" className="ml-1 underline" onClick={() => setError(null)}>Dismiss</button>
          </p>
        )}

        {justDone && (
          <div role="status" className="flex items-center justify-between gap-2 rounded border border-emerald-400/40 bg-emerald-500/10 px-2 py-1.5 text-[11px] text-emerald-200">
            <span className="flex min-w-0 items-center gap-1"><Check size={11} className="shrink-0" /> <span className="truncate">Done: {justDone.title}</span></span>
            <button type="button" className="shrink-0 underline hover:text-white" onClick={undoDone}>Undo</button>
          </div>
        )}

        {adding ? (
          <TodoForm
            initial={emptyTodoDraft(activeTabId, activeSessionId)}
            submitLabel="Add to-do"
            onCancel={() => setAdding(false)}
            onSubmit={async (draft) => {
              await createTodo(todoPayload(draft));
              setAdding(false);
              useStore.getState().bumpTodos();
            }}
          />
        ) : (
          <button type="button" className={`${primary} flex w-full items-center justify-center gap-1.5 py-1.5`} onClick={() => setAdding(true)}>
            <Plus size={12} /> Add a to-do
          </button>
        )}

        {empty && !adding && (
          <p className="text-center text-[11px] text-canvas-muted">
            Nothing here yet. Add something to remember, a prompt to start tomorrow, or a follow-up for a session.
          </p>
        )}

        <Group title="In progress" todos={groups.inProgress} focusId={focusId} onError={setError} onDone={setJustDone} />
        <Group title="Needs you" todos={groups.needsYou} focusId={focusId} onError={setError} onDone={setJustDone} hint="Their time came. Tick them off when you are done." />
        <Group title="Coming up" todos={groups.upcoming} focusId={focusId} onError={setError} onDone={setJustDone} />
        <Group title="Anytime" todos={groups.anytime} focusId={focusId} onError={setError} onDone={setJustDone} />

        {groups.done.length > 0 && (
          <div>
            <div className="flex items-center justify-between gap-2">
              <button type="button" className="flex items-center gap-1 text-[11px] text-canvas-muted hover:text-canvas-text" onClick={() => setShowDone(!showDone)} aria-expanded={showDone}>
                <Check size={11} /> {showDone ? 'Hide' : 'Show'} done ({groups.done.length})
              </button>
              <button
                type="button"
                className="flex items-center gap-1 text-[11px] text-canvas-muted hover:text-red-400"
                onClick={() => {
                  if (!window.confirm(`Delete all ${groups.done.length} done to-dos?`)) return;
                  clearDoneTodos()
                    .then(() => useStore.getState().bumpTodos())
                    .catch((err) => setError(err instanceof Error ? err.message : String(err)));
                }}
              >
                <Trash2 size={11} /> Clear done
              </button>
            </div>
            {showDone && <div className="mt-2"><Group title="Done" todos={groups.done} focusId={focusId} onError={setError} onDone={setJustDone} /></div>}
          </div>
        )}
      </div>
    </RightPanelFrame>
  );
}
