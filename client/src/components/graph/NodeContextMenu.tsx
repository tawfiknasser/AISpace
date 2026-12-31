import React from 'react';
import { Ban, Clock, Crosshair, ScrollText, X } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import { CARD_COLORS, CARD_SIZES, agoLabel, type CardColor, type CardSize } from '../../lib/graph/nodeLook';

export interface NodeMenuTarget {
  id: string;
  kind: 'session' | 'document' | 'hub' | 'queue' | 'trigger' | 'database' | 'function' | 'source' | 'todoList';
  name: string;
  cardSize: string | null;
  cardColor: string | null;
  lastActive: number | null;
  /** Where the right-click happened, relative to the map. */
  x: number;
  y: number;
}

interface Props {
  target: NodeMenuTarget;
  focused: boolean;
  bounds: { width: number; height: number };
  onFocus: () => void;
  onLook: (patch: { card_size?: CardSize | null; card_color?: CardColor | null }) => Promise<void>;
  onClose: () => void;
  /** More items for this kind of node, shown under Log. */
  extra?: React.ReactNode;
}

const KIND_LABEL: Record<NodeMenuTarget['kind'], string> = { session: 'Session', document: 'Document', hub: 'Group chat', queue: 'Queue', trigger: 'Trigger', database: 'Database', function: 'Function', source: 'Source', todoList: 'TODO list' };
const MARGIN = 8;

/** Right-click menu for a map node: focus, card size, card color and when it was last active. */
export default function NodeContextMenu({ target, focused, bounds, onFocus, onLook, onClose, extra }: Props) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [position, setPosition] = React.useState({ left: target.x, top: target.y });
  const [error, setError] = React.useState<string | null>(null);
  const [now, setNow] = React.useState(() => Date.now());
  const size = target.cardSize ?? 'medium';

  React.useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    const width = box?.width ?? 0;
    const height = box?.height ?? 0;
    setPosition({
      left: Math.max(MARGIN, Math.min(target.x, bounds.width - width - MARGIN)),
      top: Math.max(MARGIN, Math.min(target.y, bounds.height - height - MARGIN)),
    });
  }, [target.x, target.y, bounds.width, bounds.height]);

  React.useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    const outside = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as globalThis.Node)) onClose();
    };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', key, true);
    ref.current?.querySelector<HTMLElement>('button[data-node-menu-focus]')?.focus();
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', key, true);
    };
  }, [onClose]);

  const look = (patch: { card_size?: CardSize | null; card_color?: CardColor | null }) => {
    setError(null);
    onLook(patch).catch((reason) => setError(reason instanceof Error ? reason.message : 'Could not save the change.'));
  };

  const lastActiveExact = target.lastActive === null ? 'Not known' : new Date(target.lastActive).toLocaleString();

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={`${KIND_LABEL[target.kind]} ${target.name}`}
      data-node-menu={target.id}
      onContextMenu={(event) => event.preventDefault()}
      style={{ left: position.left, top: position.top }}
      className="absolute z-40 w-56 rounded-xl border border-canvas-border bg-canvas-surface p-1.5 text-xs text-canvas-text shadow-2xl"
    >
      <div className="flex items-start gap-2 px-2 pb-1.5 pt-1">
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold" title={target.name}>{target.name}</div>
          <div className="text-[10px] uppercase tracking-wider text-canvas-muted">{KIND_LABEL[target.kind]}</div>
        </div>
        <button type="button" aria-label="Close menu" onClick={onClose} className="rounded p-0.5 text-canvas-muted hover:text-canvas-text">
          <X size={12} />
        </button>
      </div>

      <button
        type="button"
        role="menuitem"
        data-node-menu-focus=""
        onClick={onFocus}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-canvas-border focus-visible:bg-canvas-border focus-visible:outline-none"
      >
        <Crosshair size={13} className="text-canvas-accent" />
        {focused ? 'Exit focus' : 'Focus'}
        <span className="ml-auto text-[10px] text-canvas-muted">{focused ? 'Esc' : 'node + links'}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        data-node-menu-log=""
        onClick={() => { useStore.getState().openSpaceLog(target.id); onClose(); }}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-canvas-border focus-visible:bg-canvas-border focus-visible:outline-none"
      >
        <ScrollText size={13} className="text-canvas-accent" />
        Log
        <span className="ml-auto text-[10px] text-canvas-muted">what happened here</span>
      </button>
      {extra}

      <div className="my-1 h-px bg-canvas-border" />

      <div className="flex items-center gap-2 px-2 py-1.5">
        <span className="w-10 text-canvas-muted">Size</span>
        <div role="group" aria-label="Card size" className="flex flex-1 gap-1">
          {CARD_SIZES.map((option) => (
            <button
              key={option.id}
              type="button"
              aria-label={`Size ${option.id}`}
              aria-pressed={size === option.id}
              data-card-size={option.id}
              onClick={() => look({ card_size: option.id === 'medium' ? null : option.id })}
              title={option.id === 'medium' ? 'Medium (default)' : option.id === 'small' ? 'Small' : 'Large'}
              className={`flex-1 rounded-md border py-1 text-[11px] font-semibold transition-colors ${
                size === option.id ? 'border-canvas-accent bg-canvas-accent/20 text-canvas-text' : 'border-canvas-border text-canvas-muted hover:text-canvas-text'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex items-center gap-2 px-2 py-1.5">
        <span className="w-10 text-canvas-muted">Color</span>
        <div role="group" aria-label="Card color" className="flex flex-1 items-center justify-between">
          <button
            type="button"
            aria-label="Color default"
            aria-pressed={!target.cardColor}
            data-card-color="default"
            onClick={() => look({ card_color: null })}
            title="Default"
            className={`flex h-6 w-6 items-center justify-center rounded-full border text-canvas-muted ${
              !target.cardColor ? 'border-canvas-accent ring-2 ring-canvas-accent/60' : 'border-canvas-border hover:text-canvas-text'
            }`}
          >
            <Ban size={12} />
          </button>
          {CARD_COLORS.map((color) => (
            <button
              key={color.id}
              type="button"
              aria-label={`Color ${color.label.toLowerCase()}`}
              aria-pressed={target.cardColor === color.id}
              data-card-color={color.id}
              onClick={() => look({ card_color: color.id })}
              title={color.label}
              style={{ backgroundColor: color.swatch }}
              className={`h-6 w-6 rounded-full border border-black/30 transition-transform hover:scale-110 ${
                target.cardColor === color.id ? 'ring-2 ring-white/80 ring-offset-1 ring-offset-canvas-surface' : ''
              }`}
            />
          ))}
        </div>
      </div>

      <div className="my-1 h-px bg-canvas-border" />

      <div className="flex items-center gap-2 px-2 py-1.5 text-canvas-muted" title={lastActiveExact} data-node-last-active="">
        <Clock size={12} />
        <span>Last active <span className="text-canvas-text">{agoLabel(target.lastActive, now)}</span></span>
      </div>
      {target.lastActive !== null && <div className="px-2 pb-1 pl-7 text-[10px] text-canvas-muted">{lastActiveExact}</div>}
      {error && <div role="alert" className="px-2 py-1 text-[11px] text-red-300">{error}</div>}
    </div>
  );
}
