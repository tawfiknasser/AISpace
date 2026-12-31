import { getDb } from '../db/db';

/** A card or box on a project map, by its top-left corner and size. */
export interface MapRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface MapContainer extends MapRect {
  id: string;
}

// Rough card sizes as the map draws them; slightly generous so cards that grew a little still clear.
const SESSION = { width: 260, height: 170 };
const DOCUMENT = { width: 260, height: 190 };
const FOLDER = { width: 280, height: 260 };
const SMALL_CARD = { width: 250, height: 190 };
const LARGE_WIDTH = 350;
const GAP = 24;
const STEP = 20;

const sized = (cardSize: string | null | undefined, base: { width: number; height: number }) =>
  cardSize === 'large' ? { ...base, width: Math.max(base.width, LARGE_WIDTH) } : base;

type Row = { id: string; position_x: number | null; position_y: number | null; card_size?: string | null };

/** Every card on a project map except containers, so new nodes can keep clear of them. */
export function mapCards(tabId: string | null, excludeIds: Iterable<string> = []): MapRect[] {
  const db = getDb();
  const skip = new Set(excludeIds);
  const filed = new Set((db.prepare('SELECT document_id FROM doc_folder_items').all() as { document_id: string }[])
    .map((row) => row.document_id));
  const rects: MapRect[] = [];
  const add = (rows: Row[], size: (row: Row) => { width: number; height: number }) => {
    for (const row of rows) {
      if (skip.has(row.id) || row.position_x === null || row.position_y === null) continue;
      rects.push({ x: row.position_x, y: row.position_y, ...size(row) });
    }
  };
  const sessions = db.prepare(
    'SELECT id, kind, position_x, position_y, card_size FROM sessions WHERE tab_id IS ? AND scheduled_agent_id IS NULL'
  ).all(tabId) as (Row & { kind: string })[];
  add(sessions.filter((row) => !filed.has(row.id)), (row) =>
    sized(row.card_size, (row as Row & { kind: string }).kind === 'document' ? DOCUMENT : SESSION));
  add(db.prepare('SELECT id, position_x, position_y FROM doc_folders WHERE tab_id IS ?').all(tabId) as Row[], () => FOLDER);
  add(db.prepare('SELECT id, position_x, position_y FROM message_hubs WHERE tab_id IS ?').all(tabId) as Row[], () => SMALL_CARD);
  for (const table of ['work_queues', 'triggers', 'database_nodes', 'function_nodes', 'source_nodes', 'todo_nodes']) {
    add(db.prepare(`SELECT id, position_x, position_y, card_size FROM ${table} WHERE tab_id IS ?`).all(tabId) as Row[],
      (row) => sized(row.card_size, SMALL_CARD));
  }
  if (tabId !== null) {
    add(db.prepare('SELECT id, position_x, position_y FROM scheduled_agents WHERE tab_id = ?').all(tabId) as Row[], () => SMALL_CARD);
  }
  return rects;
}

function mapContainers(tabId: string | null): MapContainer[] {
  return (getDb().prepare(
    'SELECT id, position_x, position_y, width, height FROM containers WHERE tab_id IS ?'
  ).all(tabId) as { id: string; position_x: number; position_y: number; width: number; height: number }[])
    .map((row) => ({ id: row.id, x: row.position_x, y: row.position_y, width: row.width, height: row.height }));
}

const overlaps = (a: MapRect, b: MapRect, gap: number) =>
  a.x < b.x + b.width + gap && b.x < a.x + a.width + gap &&
  a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;

const inside = (card: MapRect, box: MapRect, pad: number) =>
  card.x >= box.x + pad && card.y >= box.y + pad + 20 &&
  card.x + card.width <= box.x + box.width - pad && card.y + card.height <= box.y + box.height - pad;

export interface FreeSpotOptions {
  tabId: string | null;
  /** Where the new card would ideally go (top-left). */
  near: { x: number; y: number };
  /** The new card's container, or null to stay outside every container. */
  containerId?: string | null;
  /** Ids to ignore, such as the card being placed. */
  excludeIds?: Iterable<string>;
  kind?: 'session' | 'document';
  /** How far to search, in map units. */
  radius?: number;
}

/**
 * The free spot closest to `near` where a new card overlaps no other card, sits inside its own
 * container, and stays out of every other container. When its container is full, the container
 * grows downward to make room. Returns null only if nothing free is found in the search radius.
 */
export function findFreeSpot(options: FreeSpotOptions): { posX: number; posY: number } | null {
  const size = options.kind === 'document' ? DOCUMENT : SESSION;
  const cards = mapCards(options.tabId, options.excludeIds);
  const containers = mapContainers(options.tabId);
  const own = options.containerId ? containers.find((box) => box.id === options.containerId) ?? null : null;
  const others = containers.filter((box) => box.id !== own?.id);
  const fits = (x: number, y: number) => {
    const card = { x, y, ...size };
    if (cards.some((other) => overlaps(card, other, GAP))) return false;
    if (own) return inside(card, own, 20);
    return !others.some((box) => overlaps(card, box, GAP));
  };

  const snap = (value: number) => Math.round(value / STEP) * STEP;
  const nearX = options.near.x;
  const nearY = options.near.y;
  const radius = options.radius ?? 4000;
  let best: { posX: number; posY: number; score: number } | null = null;
  for (let ring = 0; ring * STEP <= radius; ring++) {
    // Rings grow outward; once a ring is farther than the best hit, nothing later can beat it.
    if (best && ring * STEP > Math.sqrt(best.score)) break;
    for (let dx = -ring; dx <= ring; dx++) {
      for (const dy of Math.abs(dx) === ring ? range(-ring, ring) : [-ring, ring]) {
        const x = nearX + dx * STEP;
        const y = nearY + dy * STEP;
        // Prefer right of the anchor, then below it, over going left or up.
        const score = (dx * STEP) ** 2 + (dy * STEP) ** 2 + (dx < 0 ? 2 * (dx * STEP) ** 2 : 0) + (dy < 0 ? 2 * (dy * STEP) ** 2 : 0);
        if (best && score >= best.score) continue;
        if (fits(x, y)) best = { posX: x, posY: y, score };
      }
    }
  }
  if (best) return { posX: best.posX, posY: best.posY };
  if (!own) return null;

  // The container is full: grow it downward and put the card in the new space.
  const lowest = Math.max(own.y + 40, ...cards.filter((card) => inside(card, own, 0)).map((card) => card.y + card.height));
  const posX = snap(own.x + 40);
  const posY = snap(lowest + GAP);
  const neededHeight = posY + size.height + 40 - own.y;
  if (neededHeight > own.height) {
    getDb().prepare("UPDATE containers SET height = ?, updated_at = datetime('now') WHERE id = ?").run(neededHeight, own.id);
  }
  return { posX, posY };
}

function range(from: number, to: number): number[] {
  const values: number[] = [];
  for (let value = from; value <= to; value++) values.push(value);
  return values;
}
