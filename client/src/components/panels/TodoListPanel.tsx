import React, { useEffect, useMemo, useState } from 'react';
import { ListTodo, Trash2, X } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import {
  addTodoListItem, deleteTodoList, deleteTodoListItem, removeTodoListLink, setTodoListLink, updateTodoList, updateTodoListItem,
  type TodoListPatch,
} from '../../lib/api/api';
import type { TodoListItem, TodoListItemStatus, TodoListNode } from '../../types';
import RightPanelFrame from './RightPanelFrame';

const input = 'w-full rounded border border-canvas-border bg-canvas-bg px-2 py-1 text-xs text-canvas-text focus:border-lime-400 focus:outline-none';
const smallButton = 'rounded border border-canvas-border px-2 py-0.5 text-[11px] text-canvas-muted hover:text-canvas-text disabled:opacity-40';
const heading = 'text-[10px] font-semibold uppercase tracking-wide text-canvas-muted';

const STATUS_LABEL: Record<TodoListItemStatus, string> = { open: 'To do', in_progress: 'In progress', done: 'Done' };

/** Keyed on the list, so switching cards never shows the last card's form for a moment. */
export default function TodoListPanel() {
  const todoListId = useStore((state) => state.todoListId);
  return <TodoListPanelBody key={todoListId ?? 'none'} todoListId={todoListId} />;
}

function ItemRow({ item, busy, onStatus, onTitle, onDelete }: {
  item: TodoListItem;
  busy: boolean;
  onStatus: (status: TodoListItemStatus) => void;
  onTitle: (title: string) => void;
  onDelete: () => void;
}) {
  const [title, setTitle] = useState(item.title);
  useEffect(() => { setTitle(item.title); }, [item.title]);
  return (
    <li className="rounded border border-canvas-border p-1.5" data-todo-list-item={item.id} data-status={item.status}>
      <div className="flex items-center gap-1">
        <input
          className={`min-w-0 flex-1 rounded bg-transparent px-1 text-xs focus:bg-canvas-bg focus:outline-none ${item.status === 'done' ? 'text-canvas-muted line-through' : 'text-canvas-text'}`}
          aria-label="Item"
          title={item.title}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }}
          onBlur={() => {
            if (!title.trim()) setTitle(item.title);
            else if (title.trim() !== item.title) onTitle(title.trim());
          }}
        />
        <select
          className="shrink-0 rounded border border-canvas-border bg-canvas-bg px-1 py-0.5 text-[11px] text-canvas-text"
          aria-label={`Status of ${item.title}`}
          value={item.status}
          disabled={busy}
          onChange={(event) => onStatus(event.target.value as TodoListItemStatus)}
        >
          {(Object.keys(STATUS_LABEL) as TodoListItemStatus[]).map((status) => <option key={status} value={status}>{STATUS_LABEL[status]}</option>)}
        </select>
        <button type="button" className="shrink-0 text-canvas-muted hover:text-rose-300" aria-label={`Remove ${item.title}`} title="Remove" disabled={busy} onClick={onDelete}>
          <X size={12} />
        </button>
      </div>
      {item.notes && <p className="mt-1 whitespace-pre-wrap break-words px-1 text-[11px] text-canvas-muted">{item.notes}</p>}
      {item.owner_name && (
        <p className="mt-0.5 px-1 text-[10px] text-canvas-muted">{item.status === 'done' ? 'Done by' : 'Taken by'} {item.owner_name}</p>
      )}
    </li>
  );
}

function TodoListPanelBody({ todoListId }: { todoListId: string | null }) {
  const messaging = useStore((state) => state.messaging);
  const sessions = useStore((state) => state.sessions);
  const closeTodoList = useStore((state) => state.closeTodoList);
  const upsertTodoList = useStore((state) => state.upsertTodoList);
  const removeTodoList = useStore((state) => state.removeTodoList);
  const list: TodoListNode | undefined = messaging?.todoLists?.find((candidate) => candidate.id === todoListId);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(list?.name ?? '');
  const [description, setDescription] = useState(list?.description ?? '');
  const [draft, setDraft] = useState('');
  const [adding, setAdding] = useState('');
  useEffect(() => { setName(list?.name ?? ''); }, [list?.name]);
  useEffect(() => { setDescription(list?.description ?? ''); }, [list?.description]);

  const candidates = useMemo(() => {
    if (!list) return [];
    return sessions.filter((session) => session.tab_id === list.tab_id && session.kind !== 'document'
      && !list.links.some((link) => link.session_id === session.id));
  }, [list, sessions]);

  const icon = <ListTodo size={16} className="text-lime-300" />;
  if (!list) {
    return (
      <RightPanelFrame panel="todoList" title="TODO list" icon={icon} widthClass="w-[390px]" resizable onClose={closeTodoList}>
        <p className="p-4 text-xs text-canvas-muted">This TODO list no longer exists.</p>
      </RightPanelFrame>
    );
  }

  const run = async (action: () => Promise<TodoListNode | void>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const next = await action();
      if (next) upsertTodoList(next);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally { setBusy(false); }
  };
  const patch = (value: TodoListPatch) => run(() => updateTodoList(list.id, value));
  const done = list.items.filter((item) => item.status === 'done').length;

  return (
    <RightPanelFrame
      panel="todoList"
      title={list.name}
      subtitle={list.items.length === 0 ? 'Shared TODO list' : `${done} of ${list.items.length} done`}
      icon={icon}
      widthClass="w-[390px]"
      resizable
      onClose={closeTodoList}
    >
      <div className="space-y-3 p-3" data-todo-list-panel={list.id}>
        {error && <p role="alert" className="rounded border border-rose-400/40 bg-rose-500/10 px-2 py-1 text-xs text-rose-200">{error}</p>}

        <div className="space-y-1.5">
          <p className={heading}>Items</p>
          <form className="flex items-center gap-1" onSubmit={(event) => {
            event.preventDefault();
            const title = draft.trim();
            if (title) void run(() => addTodoListItem(list.id, title)).then((ok) => { if (ok) setDraft(''); });
          }}>
            <input className={input} aria-label="New item" placeholder="Add an item" value={draft} onChange={(event) => setDraft(event.target.value)} />
            <button type="submit" className={smallButton} disabled={busy || !draft.trim()}>Add</button>
          </form>
          <ul className="space-y-1">
            {list.items.map((item) => (
              <ItemRow
                key={item.id}
                item={item}
                busy={busy}
                onStatus={(status) => void run(() => updateTodoListItem(list.id, item.id, { status }))}
                onTitle={(title) => void run(() => updateTodoListItem(list.id, item.id, { title }))}
                onDelete={() => void run(() => deleteTodoListItem(list.id, item.id))}
              />
            ))}
          </ul>
        </div>

        <div className="space-y-1.5">
          <p className={heading}>Name</p>
          <input className={input} aria-label="TODO list name" value={name} onChange={(event) => setName(event.target.value)}
            onBlur={() => {
              if (!name.trim()) setName(list.name);
              else if (name !== list.name) void patch({ name });
            }} />
          <p className={heading}>Description</p>
          <textarea className={`${input} min-h-[56px]`} aria-label="TODO list description" placeholder="What this list is for (connected sessions see this)"
            value={description} onChange={(event) => setDescription(event.target.value)}
            onBlur={() => { if (description !== list.description) void patch({ description }); }} />
        </div>

        <div>
          <p className={heading}>Connected sessions</p>
          {list.links.length === 0 && <p className="text-[11px] text-canvas-muted/80">Draw a line from the list to a session. It can then add, take and finish items.</p>}
          <ul className="space-y-0.5">
            {list.links.map((link) => (
              <li key={link.session_id} className="flex items-center gap-1.5 text-xs text-canvas-text">
                <span className="truncate">{link.session_name}</span>
                <button type="button" className="ml-auto text-canvas-muted hover:text-rose-300" aria-label={`Disconnect ${link.session_name}`} title="Disconnect" disabled={busy}
                  onClick={() => void run(() => removeTodoListLink(list.id, link.session_id))}><X size={12} /></button>
              </li>
            ))}
          </ul>
          <div className="mt-1 flex items-center gap-1">
            <select className={input} aria-label="Session to connect" value={adding} onChange={(event) => setAdding(event.target.value)}>
              <option value="">Connect a session…</option>
              {candidates.map((session) => <option key={session.id} value={session.id}>{session.name}</option>)}
            </select>
            <button type="button" className={smallButton} disabled={busy || !adding}
              onClick={() => void run(() => setTodoListLink(list.id, adding)).then((ok) => { if (ok) setAdding(''); })}>Connect</button>
          </div>
          <p className="mt-1 text-[11px] text-canvas-muted/80">Sessions never see your own To-do list, only TODO lists on the map.</p>
        </div>

        <div className="flex items-center">
          <button type="button" className="ml-auto flex items-center gap-1 text-[11px] text-rose-300/80 hover:text-rose-300" disabled={busy}
            onClick={() => {
              if (window.confirm(`Delete TODO list "${list.name}" and its items?`)) {
                void run(async () => { await deleteTodoList(list.id); removeTodoList(list.id); closeTodoList(); });
              }
            }}>
            <Trash2 size={12} /> Delete TODO list
          </button>
        </div>
      </div>
    </RightPanelFrame>
  );
}
