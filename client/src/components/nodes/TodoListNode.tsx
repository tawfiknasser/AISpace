import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { CheckCircle2, Circle, CircleDot, ListTodo } from 'lucide-react';
import type { TodoListItemStatus, TodoListNode as TodoListData } from '../../types';
import { CARD_COLORS } from '../../lib/graph/nodeLook';

export const TODO_LIST_COLOR = '#a3e635';

const SIZES: Record<string, { width: number; rows: number }> = {
  small: { width: 190, rows: 0 },
  medium: { width: 230, rows: 3 },
  large: { width: 290, rows: 6 },
};

export function TodoItemIcon({ status, size = 12 }: { status: TodoListItemStatus; size?: number }) {
  if (status === 'done') return <CheckCircle2 size={size} className="shrink-0 text-lime-400" />;
  if (status === 'in_progress') return <CircleDot size={size} className="shrink-0 text-amber-300" />;
  return <Circle size={size} className="shrink-0 text-canvas-muted" />;
}

/** A shared TODO list on the canvas. The card shows what is left; the panel edits it. */
export default function TodoListNode({ data, selected }: NodeProps) {
  const list = data.todoList as TodoListData;
  const { width, rows } = SIZES[list.card_size ?? 'medium'] ?? SIZES.medium;
  const tint = CARD_COLORS.find((color) => color.id === list.card_color)?.tint;
  const total = list.items.length;
  const done = list.items.filter((item) => item.status === 'done').length;
  const left = [
    ...list.items.filter((item) => item.status === 'in_progress'),
    ...list.items.filter((item) => item.status === 'open'),
  ];
  const linked = list.links.length;
  return (
    <div
      data-todo-list-id={list.id}
      data-card-size={list.card_size ?? 'medium'}
      data-card-color={list.card_color ?? 'default'}
      className={`relative rounded-xl border bg-gradient-to-br from-lime-950 via-[#171f0d] to-[#0d1308] shadow-lg shadow-black/40 ${
        selected ? 'border-lime-300 ring-2 ring-lime-400/40' : 'border-lime-400/50'
      }`}
      style={{ width }}
      title={list.description || list.name}
    >
      <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-xl">
        {tint && <div className="absolute inset-0" style={{ background: tint }} />}
        <div className="absolute inset-y-0 left-0 w-1 bg-lime-400/80" />
      </div>
      <div className="relative py-2 pl-3 pr-2">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-lime-400/15 text-lime-300">
            <ListTodo size={15} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-semibold leading-tight text-white">{list.name}</p>
            <p className="mt-0.5 text-[10px] text-lime-200/70" data-todo-list-progress>
              {total === 0 ? 'No items yet' : `${done} of ${total} done`}
            </p>
          </div>
        </div>
        {total > 0 && (
          <div className="mt-1.5 h-1 overflow-hidden rounded bg-white/10">
            <div className="h-full bg-lime-400" style={{ width: `${(done / total) * 100}%` }} />
          </div>
        )}
        {rows > 0 && left.length > 0 && (
          <ul className="mt-1.5 space-y-0.5">
            {left.slice(0, rows).map((item) => (
              <li key={item.id} className="flex items-center gap-1.5 text-[11px] text-canvas-text">
                <TodoItemIcon status={item.status} />
                <span className="truncate">{item.title}</span>
                {item.owner_name && item.status === 'in_progress' && (
                  <span className="ml-auto max-w-[40%] shrink-0 truncate text-[10px] text-amber-200/80">{item.owner_name}</span>
                )}
              </li>
            ))}
            {left.length > rows && <li className="text-[10px] text-canvas-muted">{left.length - rows} more</li>}
          </ul>
        )}
        <p className="mt-1 text-[10px] text-canvas-muted/80">
          {linked === 0 ? 'Not connected' : `Shared by ${linked} session${linked === 1 ? '' : 's'}`}
        </p>
      </div>
      {/* After the content so the handles stay on top and can be dragged. */}
      <Handle type="target" position={Position.Left} className="!w-3 !h-3 !bg-lime-400 !border-2 !border-canvas-bg" />
      <Handle type="source" position={Position.Right} className="!w-3 !h-3 !bg-lime-400 !border-2 !border-canvas-bg" />
    </div>
  );
}
