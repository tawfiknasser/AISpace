import type { AgentFlow, Container, ContextLink, DatabaseNode, FunctionNode, SourceNode, TodoListNode, MessageChannel, MessageHub, Session, SessionMessage, SessionStatus, Trigger, WorkQueue } from '../../types';

/**
 * Pure layout for the 3D map. The 2D canvas positions (pixels) become a floor
 * plane: x stays x, y becomes depth (z). Everything here is plain data so it can
 * be tested without WebGL.
 */

/** World units per canvas pixel. A 220px session card is 4.4 units wide. */
export const MAP3D_SCALE = 0.02;
/** How high session cards float above their floor. */
export const CARD_HEIGHT = 2.4;
/** How much each nested container platform is raised above its parent. */
export const PLATFORM_STEP = 0.12;
/** Busy sessions float higher, so height shows activity at a glance. */
export const STATUS_LIFT: Record<SessionStatus, number> = { idle: 0, waiting: 0.7, running: 1.4 };

const SESSION_SIZE = { width: 220, height: 120 };
const HUB_SIZE = { width: 230, height: 80 };

export type MapMode = '2d' | '3d';

export const STATUS_COLORS: Record<SessionStatus, string> = {
  idle: '#64748b',
  running: '#22c55e',
  waiting: '#f59e0b',
};

export const LINK_COLORS: Record<ContextLink['link_type'], string> = {
  full_history: '#6366f1',
  summary: '#06b6d4',
  boundary: '#ef4444',
  worktree: '#10b981',
  custom: '#e5e7eb',
};

export const FLOW_COLORS = { success: '#f97316', reject: '#eab308', failure: '#ef4444' } as const;
export const MESSAGE_COLOR = '#a78bfa';
export const HUB_COLOR_3D = '#c084fc';
export const QUEUE_COLOR_3D = '#2dd4bf';
export const TRIGGER_COLOR_3D = '#fb923c';
export const DATABASE_COLOR_3D = '#f472b6';
export const REMOTE_DATABASE_COLOR_3D = '#38bdf8';
export const FUNCTION_COLOR_3D = '#a3e635';
export const SOURCE_COLOR_3D = '#34d399';
export const TODO_LIST_COLOR_3D = '#a3e635';
export const AGENT_COLOR_3D = '#facc15';

export interface Point3D { x: number; y: number; z: number }

export interface MapNode3D {
  id: string;
  kind: 'session' | 'document' | 'hub' | 'queue' | 'trigger' | 'database' | 'function' | 'source' | 'todoList' | 'agent';
  name: string;
  /** Short second line for queue, trigger, database and function cards. */
  detail?: string;
  /** Floor point under the node. */
  floor: Point3D;
  /** Where the card floats. */
  card: Point3D;
  color: string;
  status: SessionStatus | null;
  /** When it was created (ms since 1970), for the timeline. 0 when unknown. */
  born: number;
  /** Queues: items waiting to be taken (each one flies as a ship into the gate). */
  waiting?: number;
  /** Triggers: whether it is on, and how many times it has fired (a change sends a shockwave). */
  armed?: boolean;
  fired?: number;
  /** Scheduled agents: working on a run right now. */
  running?: boolean;
}

/** A scheduled agent card on a space map. */
export interface MapAgentNode {
  id: string;
  name: string;
  position_x: number;
  position_y: number;
  enabled: boolean;
  running: boolean;
  detail: string;
  created_at: string;
}

export interface MapPlatform3D {
  id: string;
  name: string;
  color: string;
  /** Centre of the platform's top face. */
  center: Point3D;
  width: number;
  depth: number;
  level: number;
  /** Sessions placed in this container. */
  count: number;
  born: number;
}

export interface MapEdge3D {
  id: string;
  from: string;
  to: string;
  color: string;
  dashed: boolean;
  arrows: 'none' | 'end' | 'both';
  /** Lines to a group chat hub run along the floor instead of arcing. */
  low: boolean;
  faded: boolean;
  /** Which way light particles run along the line: context and work flow direction. */
  particles: 'none' | 'forward' | 'both';
  born: number;
}

export interface MapScene3D {
  nodes: MapNode3D[];
  platforms: MapPlatform3D[];
  edges: MapEdge3D[];
  center: Point3D;
  /** Radius of a circle on the floor that holds everything. */
  radius: number;
  /** Half the width (x) and depth (z) of the floor area in use. */
  halfWidth: number;
  halfDepth: number;
}

function contains(outer: Container, inner: Container): boolean {
  return outer.id !== inner.id &&
    inner.position_x >= outer.position_x && inner.position_y >= outer.position_y &&
    inner.position_x + inner.width <= outer.position_x + outer.width &&
    inner.position_y + inner.height <= outer.position_y + outer.height;
}

/** How many other containers fully hold this one: 0 for top level. */
export function containerLevels(containers: Container[]): Map<string, number> {
  return new Map(containers.map((c) => [c.id, containers.filter((other) => contains(other, c)).length]));
}

/** The smallest container under a canvas point, so a card sits on its platform. */
function floorLevelAt(containers: Container[], levels: Map<string, number>, x: number, y: number): number {
  let best: Container | null = null;
  for (const c of containers) {
    if (x < c.position_x || x > c.position_x + c.width || y < c.position_y || y > c.position_y + c.height) continue;
    if (!best || c.width * c.height < best.width * best.height) best = c;
  }
  return best ? (levels.get(best.id) ?? 0) + 1 : 0;
}

/** Server times are UTC; SQLite ones lack the T and Z. Unknown or bad times are 0. */
export function parseTime(value: string | null | undefined): number {
  if (!value) return 0;
  const ms = Date.parse(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
  return Number.isFinite(ms) ? ms : 0;
}

export function toWorld(x: number, y: number, height = 0): Point3D {
  return { x: x * MAP3D_SCALE, y: height, z: y * MAP3D_SCALE };
}

export interface MapSceneInput {
  sessions: Session[];
  containers: Container[];
  links: ContextLink[];
  channels: MessageChannel[];
  hubs: MessageHub[];
  queues?: WorkQueue[];
  triggers?: Trigger[];
  databases?: DatabaseNode[];
  functions?: FunctionNode[];
  sources?: SourceNode[];
  todoLists?: TodoListNode[];
  agents?: MapAgentNode[];
  flow: AgentFlow | null;
}

export function buildMapScene({ sessions, containers, links, channels, hubs, queues = [], triggers = [], databases = [], functions = [], sources = [], todoLists = [], agents = [], flow }: MapSceneInput): MapScene3D {
  const levels = containerLevels(containers);
  const platforms: MapPlatform3D[] = containers.map((c) => {
    const level = levels.get(c.id) ?? 0;
    return {
      id: c.id,
      name: c.name,
      color: c.color || '#6366f1',
      center: toWorld(c.position_x + c.width / 2, c.position_y + c.height / 2, (level + 1) * PLATFORM_STEP),
      width: c.width * MAP3D_SCALE,
      depth: c.height * MAP3D_SCALE,
      level,
      count: c.session_ids?.length ?? 0,
      born: parseTime(c.created_at),
    };
  });

  const place = (x: number, y: number, size: { width: number; height: number }, lift = 0) => {
    const cx = x + size.width / 2;
    const cy = y + size.height / 2;
    const ground = floorLevelAt(containers, levels, cx, cy) * PLATFORM_STEP;
    return { floor: toWorld(cx, cy, ground), card: toWorld(cx, cy, ground + CARD_HEIGHT + lift) };
  };

  const nodes: MapNode3D[] = [
    ...sessions.map((s) => ({
      id: s.id,
      kind: (s.kind === 'document' ? 'document' : 'session') as MapNode3D['kind'],
      name: s.name,
      ...place(s.position_x, s.position_y, SESSION_SIZE, s.kind === 'document' ? 0 : STATUS_LIFT[s.status] ?? 0),
      color: s.kind === 'document' ? '#38bdf8' : s.machine_id ? '#0ea5e9' : '#6366f1',
      status: s.kind === 'document' ? null : s.status,
      born: parseTime(s.created_at),
    })),
    ...hubs.map((hub) => ({
      id: hub.id,
      kind: 'hub' as const,
      name: hub.name,
      ...place(hub.position_x, hub.position_y, HUB_SIZE),
      color: hub.is_team && hub.color ? hub.color : HUB_COLOR_3D,
      status: null,
      born: parseTime(hub.created_at),
    })),
    ...queues.map((queue) => ({
      id: queue.id,
      kind: 'queue' as const,
      name: queue.name,
      detail: `Queue · ${queue.counts.waiting} waiting · ${queue.counts.taken} taken`,
      ...place(queue.position_x, queue.position_y, HUB_SIZE),
      color: QUEUE_COLOR_3D,
      status: null,
      waiting: queue.counts.waiting,
      born: parseTime(queue.created_at),
    })),
    ...triggers.map((trigger) => ({
      id: trigger.id,
      kind: 'trigger' as const,
      name: trigger.name,
      detail: `Trigger · ${trigger.enabled ? `fired ${trigger.fire_count}×` : 'off'}`,
      ...place(trigger.position_x, trigger.position_y, HUB_SIZE),
      color: TRIGGER_COLOR_3D,
      status: null,
      armed: !!trigger.enabled,
      fired: trigger.fire_count,
      born: parseTime(trigger.created_at),
    })),
    ...databases.map((database) => ({
      id: database.id,
      kind: 'database' as const,
      name: database.name,
      detail: database.kind === 'remote' ? `${database.remote?.engine_label ?? 'Remote'} database` : 'SQLite database',
      ...place(database.position_x, database.position_y, HUB_SIZE),
      color: database.kind === 'remote' ? REMOTE_DATABASE_COLOR_3D : DATABASE_COLOR_3D,
      status: null,
      born: parseTime(database.created_at),
    })),
    ...functions.map((fn) => ({
      id: fn.id,
      kind: 'function' as const,
      name: fn.name,
      detail: `Function · v${fn.version}`,
      ...place(fn.position_x, fn.position_y, HUB_SIZE),
      color: FUNCTION_COLOR_3D,
      status: null,
      born: parseTime(fn.created_at),
    })),
    ...sources.map((source) => ({
      id: source.id,
      kind: 'source' as const,
      name: source.name,
      detail: source.kind === 'repo' ? 'Repository' : source.kind === 'web' ? 'Web page' : source.kind === 'api' ? 'API' : 'Source',
      ...place(source.position_x, source.position_y, HUB_SIZE),
      color: SOURCE_COLOR_3D,
      status: null,
      born: parseTime(source.created_at),
    })),
    ...todoLists.map((list) => ({
      id: list.id,
      kind: 'todoList' as const,
      name: list.name,
      detail: `${list.items.filter((item) => item.status === 'done').length} of ${list.items.length} done`,
      ...place(list.position_x, list.position_y, HUB_SIZE),
      color: TODO_LIST_COLOR_3D,
      status: null,
      born: parseTime(list.created_at),
    })),
    ...agents.map((agent) => ({
      id: agent.id,
      kind: 'agent' as const,
      name: agent.name,
      detail: agent.detail,
      ...place(agent.position_x, agent.position_y, HUB_SIZE),
      color: AGENT_COLOR_3D,
      status: null,
      armed: agent.enabled,
      running: agent.running,
      born: parseTime(agent.created_at),
    })),
  ];
  const known = new Set(nodes.map((node) => node.id));

  const edges: MapEdge3D[] = [
    ...links.map((link) => ({
      id: link.id,
      from: link.source_session_id,
      to: link.target_session_id,
      color: LINK_COLORS[link.link_type] ?? LINK_COLORS.custom,
      dashed: link.link_type === 'summary' || link.link_type === 'boundary',
      arrows: (link.link_type === 'boundary' || link.link_type === 'worktree' ? 'none' : 'end') as MapEdge3D['arrows'],
      low: false,
      faded: false,
      particles: (link.link_type === 'boundary' || link.link_type === 'worktree' ? 'none' : 'forward') as MapEdge3D['particles'],
      born: parseTime(link.created_at),
    })),
    ...channels.map((channel) => ({
      id: `msg:${channel.id}`,
      from: channel.source_session_id,
      to: channel.target_session_id,
      color: MESSAGE_COLOR,
      dashed: true,
      arrows: 'both' as const,
      low: false,
      faded: channel.paused === 1,
      particles: (channel.paused === 1 ? 'none' : 'both') as MapEdge3D['particles'],
      born: parseTime(channel.created_at),
    })),
    ...hubs.flatMap((hub) => hub.members.map((member) => ({
      id: `hub:${hub.id}:${member.session_id}`,
      from: member.session_id,
      to: hub.id,
      color: hub.is_team && hub.color ? hub.color : HUB_COLOR_3D,
      dashed: true,
      arrows: 'none' as const,
      low: true,
      faded: !!member.muted || hub.status === 'closed',
      particles: 'none' as const,
      born: Math.max(parseTime(hub.created_at), parseTime(member.joined_at)),
    }))),
    ...queues.flatMap((queue) => queue.links.map((link) => ({
      id: `queue:${queue.id}:${link.role}:${link.session_id}`,
      from: link.role === 'producer' ? link.session_id : queue.id,
      to: link.role === 'producer' ? queue.id : link.session_id,
      color: QUEUE_COLOR_3D,
      dashed: link.role === 'producer',
      arrows: 'end' as const,
      low: false,
      faded: queue.paused === 1,
      particles: (queue.paused === 1 ? 'none' : 'forward') as MapEdge3D['particles'],
      born: Math.max(parseTime(queue.created_at), parseTime(link.created_at)),
    }))),
    ...triggers.flatMap((trigger) => trigger.targets.map((target) => ({
      id: `trigger:${trigger.id}:${target.target_id}`,
      from: trigger.id,
      to: target.target_id,
      color: TRIGGER_COLOR_3D,
      dashed: true,
      arrows: 'end' as const,
      low: false,
      faded: !trigger.enabled,
      particles: (trigger.enabled ? 'forward' : 'none') as MapEdge3D['particles'],
      born: Math.max(parseTime(trigger.created_at), parseTime(target.created_at)),
    }))),
    ...databases.flatMap((database) => database.links.map((link) => ({
      id: `database:${database.id}:${link.access}:${link.session_id}`,
      from: link.access === 'write' ? link.session_id : database.id,
      to: link.access === 'write' ? database.id : link.session_id,
      color: DATABASE_COLOR_3D,
      dashed: link.access === 'read',
      arrows: 'end' as const,
      low: false,
      faded: false,
      particles: 'forward' as const,
      born: Math.max(parseTime(database.created_at), parseTime(link.created_at)),
    }))),
    ...functions.flatMap((fn) => fn.links.map((link) => ({
      id: `function:${fn.id}:${link.session_id}`,
      from: link.session_id,
      to: fn.id,
      color: FUNCTION_COLOR_3D,
      dashed: false,
      arrows: 'end' as const,
      low: false,
      faded: false,
      particles: 'forward' as const,
      born: Math.max(parseTime(fn.created_at), parseTime(link.created_at)),
    }))),
    ...sources.flatMap((source) => source.links.map((link) => ({
      id: `source:${source.id}:${link.session_id}`,
      from: source.id,
      to: link.session_id,
      color: SOURCE_COLOR_3D,
      dashed: true,
      arrows: 'end' as const,
      low: false,
      faded: false,
      particles: 'forward' as const,
      born: Math.max(parseTime(source.created_at), parseTime(link.created_at)),
    }))),
    ...todoLists.flatMap((list) => list.links.map((link) => ({
      id: `todoList:${list.id}:${link.session_id}`,
      from: list.id,
      to: link.session_id,
      color: TODO_LIST_COLOR_3D,
      dashed: true,
      arrows: 'end' as const,
      low: false,
      faded: false,
      particles: 'forward' as const,
      born: Math.max(parseTime(list.created_at), parseTime(link.created_at)),
    }))),
    ...flowEdges(flow),
  ].filter((edge) => known.has(edge.from) && known.has(edge.to) && edge.from !== edge.to);

  const points = [
    ...nodes.map((node) => node.floor),
    ...platforms.flatMap((p) => [
      { x: p.center.x - p.width / 2, y: 0, z: p.center.z - p.depth / 2 },
      { x: p.center.x + p.width / 2, y: 0, z: p.center.z + p.depth / 2 },
    ]),
  ];
  const { center, radius, halfWidth, halfDepth } = boundsOf(points);
  return { nodes, platforms, edges, center, radius, halfWidth, halfDepth };
}

function flowEdges(flow: AgentFlow | null): MapEdge3D[] {
  if (!flow) return [];
  const byId = new Map(flow.nodes.map((node) => [node.id, node]));
  return flow.edges.flatMap((edge) => {
    const source = byId.get(edge.source_node_id);
    const target = byId.get(edge.target_node_id);
    if (!source || !target) return [];
    return [{
      id: `flow:${edge.id}`,
      from: source.session_id,
      to: target.session_id,
      color: FLOW_COLORS[edge.trigger],
      dashed: false,
      arrows: 'end' as const,
      low: false,
      faded: false,
      particles: 'forward' as const,
      born: parseTime(edge.created_at),
    }];
  });
}

/** Centre and radius of the floor area that holds every point (at least 6 units). */
export function boundsOf(points: Point3D[]): { center: Point3D; radius: number; halfWidth: number; halfDepth: number } {
  if (!points.length) return { center: { x: 0, y: 0, z: 0 }, radius: 6, halfWidth: 4, halfDepth: 4 };
  const xs = points.map((p) => p.x);
  const zs = points.map((p) => p.z);
  const minX = Math.min(...xs); const maxX = Math.max(...xs);
  const minZ = Math.min(...zs); const maxZ = Math.max(...zs);
  const center = { x: (minX + maxX) / 2, y: 0, z: (minZ + maxZ) / 2 };
  const radius = Math.max(6, Math.hypot(maxX - minX, maxZ - minZ) / 2);
  return { center, radius, halfWidth: Math.max(4, (maxX - minX) / 2), halfDepth: Math.max(4, (maxZ - minZ) / 2) };
}

/**
 * Where the camera sits to see the floor area around `target`: in front and
 * above, looking down at about 45 degrees, close enough that the area fills
 * the view for the screen's width/height `aspect`.
 */
export function cameraFor(
  target: Point3D,
  extent: { halfWidth: number; halfDepth: number },
  aspect = 1.6,
  fovDegrees = 45
): Point3D {
  const tan = Math.tan((fovDegrees * Math.PI) / 360);
  // Seen at 45 degrees the floor's depth is foreshortened to about 70%.
  const distance = 1.2 * Math.max(extent.halfWidth / (tan * aspect), (extent.halfDepth * 0.75) / tan, 6);
  return { x: target.x, y: target.y + distance * 0.72, z: target.z + distance * 0.7 };
}

/**
 * What the arrow keys and the on-screen pad ask for, each from -1 to 1:
 * `x` right (+) / left (-), `z` forward (+) / back (-) as seen on screen,
 * `turn` to face more to the right (+) or left (-), `zoom` in (+) / out (-).
 */
export interface MapMove { x: number; z: number; turn: number; zoom: number }

export interface MapView { camera: Point3D; target: Point3D }

export interface MapLimits {
  center: Point3D;
  /** How far from the middle the view can wander. */
  range: number;
  minDistance: number;
  maxDistance: number;
}

/** Turn speed in radians per second, and zoom factor per second. */
const TURN_SPEED = 1.2;
const ZOOM_SPEED = 1.6;

/**
 * Move the view for `seconds` of held keys or buttons. Moving slides along
 * the floor in the direction the camera faces, faster when zoomed out; the
 * height stays the same. The middle of the view never leaves `limits.range`.
 */
export function navigate(view: MapView, move: MapMove, seconds: number, limits: MapLimits): MapView {
  let offset = { x: view.camera.x - view.target.x, y: view.camera.y - view.target.y, z: view.camera.z - view.target.z };
  let target = { ...view.target };
  const distance = Math.hypot(offset.x, offset.y, offset.z) || 1;

  if (move.turn) {
    // Turning right swings the camera left around the middle, so it then faces more to the right.
    const angle = -move.turn * TURN_SPEED * seconds;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    offset = { x: offset.x * cos + offset.z * sin, y: offset.y, z: -offset.x * sin + offset.z * cos };
  }
  if (move.zoom) {
    const next = Math.min(limits.maxDistance, Math.max(limits.minDistance, distance * Math.pow(ZOOM_SPEED, -move.zoom * seconds)));
    const factor = next / distance;
    offset = { x: offset.x * factor, y: offset.y * factor, z: offset.z * factor };
  }
  if (move.x || move.z) {
    const flat = Math.hypot(offset.x, offset.z);
    // Facing direction on the floor; looking straight down, "forward" is screen-up.
    const forward = flat > 1e-6 ? { x: -offset.x / flat, z: -offset.z / flat } : { x: 0, z: -1 };
    const right = { x: -forward.z, z: forward.x };
    const step = Math.max(4, distance) * 0.9 * seconds;
    target = {
      x: target.x + (right.x * move.x + forward.x * move.z) * step,
      y: target.y,
      z: target.z + (right.z * move.x + forward.z * move.z) * step,
    };
  }
  target = keepInRange(target, limits);
  return { target, camera: { x: target.x + offset.x, y: target.y + offset.y, z: target.z + offset.z } };
}

/** Pull a view centre back inside `limits.range` of the map's middle. */
export function keepInRange(target: Point3D, limits: Pick<MapLimits, 'center' | 'range'>): Point3D {
  const dx = target.x - limits.center.x;
  const dz = target.z - limits.center.z;
  const away = Math.hypot(dx, dz);
  if (away <= limits.range) return target;
  const k = limits.range / away;
  return { x: limits.center.x + dx * k, y: target.y, z: limits.center.z + dz * k };
}

/** Fly mode: where the bird is and where it looks (`yaw` turns left +, `pitch` looks up +). */
export interface FlyPose { position: Point3D; yaw: number; pitch: number }

/** What the held keys ask for in fly mode, each from -1 to 1. */
export interface FlyMove { forward: number; right: number; up: number; turn: number }

/** The space the bird may fly in, and how fast it flies (units per second). */
export interface FlySpace { center: Point3D; range: number; floor: number; ceiling: number; speed: number }

/** How far up or down the bird can look, just short of straight up or down. */
export const MAX_PITCH = 1.45;

const zero = { x: 0, y: 0, z: 0 };

/** The way the bird looks, as a unit vector. Yaw 0 and pitch 0 look along -z. */
export function flyDirection(yaw: number, pitch: number): Point3D {
  const flat = Math.cos(pitch);
  return { x: -Math.sin(yaw) * flat, y: Math.sin(pitch), z: -Math.cos(yaw) * flat };
}

/** The pose at `position` looking at `lookAt`. */
export function poseLookingAt(position: Point3D, lookAt: Point3D): FlyPose {
  const dx = lookAt.x - position.x;
  const dy = lookAt.y - position.y;
  const dz = lookAt.z - position.z;
  const length = Math.hypot(dx, dy, dz) || 1;
  const pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, Math.asin(Math.max(-1, Math.min(1, dy / length)))));
  return { position: { ...position }, yaw: Math.atan2(-dx, -dz), pitch };
}

/** Keep the bird inside the space around the map: not too far out, not under the floor, not too high. */
export function keepInSpace(position: Point3D, space: Pick<FlySpace, 'center' | 'range' | 'floor' | 'ceiling'>): Point3D {
  const flat = keepInRange(position, space);
  return { x: flat.x, y: Math.max(space.floor, Math.min(space.ceiling, position.y)), z: flat.z };
}

/**
 * Fly for `seconds`: forward goes where the bird looks (so looking down and
 * flying forward dives), right slides sideways, up rises straight up, turn
 * faces more right (+) or left (-). Speed eases in and out, so it glides.
 */
export function flyStep(
  pose: FlyPose, velocity: Point3D, move: FlyMove, seconds: number, space: FlySpace
): { pose: FlyPose; velocity: Point3D } {
  const yaw = pose.yaw - move.turn * TURN_SPEED * seconds;
  const look = flyDirection(yaw, pose.pitch);
  const right = { x: Math.cos(yaw), z: -Math.sin(yaw) };
  const want = {
    x: (look.x * move.forward + right.x * move.right) * space.speed,
    y: (look.y * move.forward + move.up) * space.speed,
    z: (look.z * move.forward + right.z * move.right) * space.speed,
  };
  const ease = 1 - Math.exp(-6 * seconds);
  const next = {
    x: velocity.x + (want.x - velocity.x) * ease,
    y: velocity.y + (want.y - velocity.y) * ease,
    z: velocity.z + (want.z - velocity.z) * ease,
  };
  const position = keepInSpace({
    x: pose.position.x + next.x * seconds,
    y: pose.position.y + next.y * seconds,
    z: pose.position.z + next.z * seconds,
  }, space);
  return { pose: { position, yaw, pitch: pose.pitch }, velocity: Math.hypot(next.x, next.y, next.z) < 1e-4 ? { ...zero } : next };
}

/**
 * The spot on the floor the bird is looking toward, between `near` and `far`
 * away. Leaving fly mode centres the map view there.
 */
export function flyLanding(pose: FlyPose, floorY: number, near: number, far: number): Point3D {
  const look = flyDirection(pose.yaw, pose.pitch);
  const height = pose.position.y - floorY;
  const hit = look.y < -0.05 && height > 0 ? height / -look.y : far / 3;
  const t = Math.max(near, Math.min(far, hit));
  return { x: pose.position.x + look.x * t, y: floorY, z: pose.position.z + look.z * t };
}

/** The raised middle point of a relationship arc. Longer lines arc higher. */
export function arcControl(a: Point3D, b: Point3D, low: boolean): Point3D {
  const length = Math.hypot(b.x - a.x, b.z - a.z);
  const lift = low ? 0.2 : Math.min(6, 0.6 + length * 0.18);
  return { x: (a.x + b.x) / 2, y: Math.max(a.y, b.y) + lift, z: (a.z + b.z) / 2 };
}

/** The map as it was at time `t`: only what existed then, and lines whose two ends existed. */
export function sceneAt(scene: MapScene3D, t: number): Pick<MapScene3D, 'nodes' | 'platforms' | 'edges'> {
  const nodes = scene.nodes.filter((node) => node.born <= t);
  const shown = new Set(nodes.map((node) => node.id));
  return {
    nodes,
    platforms: scene.platforms.filter((platform) => platform.born <= t),
    edges: scene.edges.filter((edge) => edge.born <= t && shown.has(edge.from) && shown.has(edge.to)),
  };
}

/**
 * Ids the 2D map hides at time `t`: nodes, containers and lines that did not
 * exist yet, and lines whose ends did not. Anything else stays on the map.
 */
export function hiddenAt(scene: MapScene3D, t: number): Set<string> {
  const shown = sceneAt(scene, t);
  const visible = new Set([...shown.nodes, ...shown.platforms, ...shown.edges].map((item) => item.id));
  return new Set([...scene.nodes, ...scene.platforms, ...scene.edges].map((item) => item.id).filter((id) => !visible.has(id)));
}

/** When each node, container and line appeared, for the timeline. */
export function bornTimes(scene: MapScene3D): number[] {
  return [...scene.nodes, ...scene.platforms, ...scene.edges].map((item) => item.born);
}

/**
 * The timeline is paced by events, not by the clock: every moment something
 * appeared (or a message was sent) gets an equal share of the slider, so a
 * replay does not crawl through quiet weeks. Positions run from 0 to 1 (now).
 */
export interface TimeScale {
  start: number;
  end: number;
  toTime: (position: number) => number;
  toPosition: (time: number) => number;
}

export function timeScale(times: number[], now: number): TimeScale {
  const points = [...new Set(times.filter((t) => t > 0 && t < now))].sort((a, b) => a - b);
  if (!points.length) points.push(now - 60_000);
  points.push(now);
  const last = points.length - 1;
  return {
    start: points[0],
    end: now,
    toTime(position) {
      const x = Math.min(1, Math.max(0, position)) * last;
      const i = Math.min(last - 1, Math.floor(x));
      return points[i] + (points[i + 1] - points[i]) * (x - i);
    },
    toPosition(time) {
      if (time <= points[0]) return 0;
      if (time >= now) return 1;
      let low = 0;
      let high = last;
      while (high - low > 1) {
        const mid = (low + high) >> 1;
        if (points[mid] <= time) low = mid; else high = mid;
      }
      return (low + (time - points[low]) / (points[high] - points[low])) / last;
    },
  };
}

/** A message seen as a spark flying between two nodes. */
export interface FlightEvent {
  id: string;
  from: string;
  to: string;
  at: number;
  color: string;
  /** Part of the flight time this leg uses: a group chat post goes to the hub first, then out to members. */
  span: [number, number];
}

export interface Flight { id: string; from: string; to: string; color: string; progress: number }

/**
 * Messages between sessions on the map, and group chat posts (sender → hub →
 * members). Messages to or from the user, and members' copies of hub posts,
 * are left out.
 */
export function messageFlights(messages: SessionMessage[], hubs: MessageHub[], known: ReadonlySet<string>): FlightEvent[] {
  const events: FlightEvent[] = [];
  for (const message of messages) {
    if (message.hub_id || !message.from_session_id || !message.to_session_id) continue;
    if (!known.has(message.from_session_id) || !known.has(message.to_session_id)) continue;
    events.push({ id: message.id, from: message.from_session_id, to: message.to_session_id, at: parseTime(message.created_at), color: MESSAGE_COLOR, span: [0, 1] });
  }
  for (const hub of hubs) {
    if (!known.has(hub.id)) continue;
    const color = hub.is_team && hub.color ? hub.color : HUB_COLOR_3D;
    for (const post of hub.posts ?? []) {
      if (post.kind === 'system' || post.kind === 'pass' || !post.author_session_id) continue;
      const at = parseTime(post.created_at);
      if (known.has(post.author_session_id)) {
        events.push({ id: `${post.id}:in`, from: post.author_session_id, to: hub.id, at, color, span: [0, 0.5] });
      }
      const recipients = post.to?.length ? post.to : hub.members.filter((m) => !m.muted).map((m) => m.session_id);
      for (const to of recipients) {
        if (to === post.author_session_id || !known.has(to)) continue;
        events.push({ id: `${post.id}:${to}`, from: hub.id, to, at, color, span: [0.5, 1] });
      }
    }
  }
  return events;
}

/** Sparks in the air at time `t`; each message takes `duration` ms of map time to arrive. */
export function flightsAt(events: FlightEvent[], t: number, duration: number): Flight[] {
  const flights: Flight[] = [];
  for (const event of events) {
    const phase = (t - event.at) / duration;
    const [a, b] = event.span;
    if (phase < a || phase >= b) continue;
    flights.push({ id: event.id, from: event.from, to: event.to, color: event.color, progress: (phase - a) / (b - a) });
  }
  return flights;
}
