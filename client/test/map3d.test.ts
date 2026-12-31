import assert from 'node:assert/strict';
import type { Container, ContextLink, DatabaseNode, FunctionNode, MessageChannel, MessageHub, Session, TodoListNode, Trigger, WorkQueue } from '../src/types';

const backing = new Map<string, string>();
(globalThis as any).window = {
  localStorage: {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => void backing.set(key, value),
    removeItem: (key: string) => void backing.delete(key),
  },
};

const {
  buildMapScene, cameraFor, flightsAt, hiddenAt, flyDirection, flyLanding, flyStep, messageFlights, keepInRange, navigate, parseTime, poseLookingAt, sceneAt, timeScale,
  CARD_HEIGHT, MAP3D_SCALE, MAX_PITCH, PLATFORM_STEP, LINK_COLORS, MESSAGE_COLOR, STATUS_LIFT,
} = await import('../src/lib/graph/map3d');
const { persistMapMode, readPersistedMapMode } = await import('../src/lib/state/uiPersistence');
const { captionAt, graphEventsOnMap } = await import('../src/components/graph/MapTimeline');

let failed = 0;
function check(name: string, fn: () => void) {
  try { fn(); console.log(`  PASS  ${name}`); } catch (error) { failed++; console.log(`  FAIL  ${name}\n${error}`); }
}

const session = (id: string, x: number, y: number, extra: Partial<Session> = {}) =>
  ({ id, name: id, kind: 'session', status: 'idle', position_x: x, position_y: y, machine_id: null, ...extra }) as Session;
const container = (id: string, x: number, y: number, width: number, height: number) =>
  ({ id, name: id, color: '#22c55e', position_x: x, position_y: y, width, height }) as Container;
const link = (id: string, source: string, target: string, link_type: ContextLink['link_type']) =>
  ({ id, source_session_id: source, target_session_id: target, link_type }) as ContextLink;

const outer = container('outer', 0, 0, 2000, 1000);
const inner = container('inner', 100, 100, 600, 400);
const hub = {
  id: 'h', name: 'Team', is_team: true, color: '#f43f5e', status: 'open', position_x: 1500, position_y: 0,
  members: [{ session_id: 'a', muted: 0 }, { session_id: 'c', muted: 1 }],
} as unknown as MessageHub;
const scene = buildMapScene({
  sessions: [session('a', 200, 200, { status: 'running' }), session('b', 1200, 600), session('c', 3000, 3000, { kind: 'document' })],
  containers: [outer, inner],
  links: [link('l1', 'a', 'b', 'summary'), link('l2', 'a', 'gone', 'full_history'), link('l3', 'b', 'c', 'worktree')],
  channels: [{ id: 'm1', source_session_id: 'a', target_session_id: 'b', paused: 1 } as MessageChannel],
  hubs: [hub],
  flow: null,
});
const node = (id: string) => scene.nodes.find((n) => n.id === id)!;

check('canvas pixels become floor positions; busier sessions float higher', () => {
  const a = node('a');
  assert.equal(a.floor.x, (200 + 110) * MAP3D_SCALE);
  assert.equal(a.floor.z, (200 + 60) * MAP3D_SCALE);
  assert.ok(Math.abs(a.card.y - a.floor.y - CARD_HEIGHT - STATUS_LIFT.running) < 1e-9);
  assert.ok(Math.abs(node('b').card.y - node('b').floor.y - CARD_HEIGHT) < 1e-9, 'idle rests lowest');
  assert.ok(STATUS_LIFT.running > STATUS_LIFT.waiting && STATUS_LIFT.waiting > STATUS_LIFT.idle);
  assert.equal(a.status, 'running');
  assert.equal(node('c').kind, 'document');
  assert.equal(node('c').status, null);
});

check('nested containers stack as raised platforms and cards stand on the top one', () => {
  const levels = Object.fromEntries(scene.platforms.map((p) => [p.id, p.level]));
  assert.deepEqual(levels, { outer: 0, inner: 1 });
  assert.ok(Math.abs(node('a').floor.y - 2 * PLATFORM_STEP) < 1e-9, 'inside inner, which is inside outer');
  assert.ok(Math.abs(node('b').floor.y - PLATFORM_STEP) < 1e-9, 'inside outer only');
  assert.equal(node('c').floor.y, 0, 'outside every container');
});

check('relationships keep their 2D colors; lines to missing nodes are dropped', () => {
  const byId = Object.fromEntries(scene.edges.map((e) => [e.id, e]));
  assert.equal(byId.l1.color, LINK_COLORS.summary);
  assert.equal(byId.l1.dashed, true);
  assert.equal(byId.l1.arrows, 'end');
  assert.equal(byId.l3.arrows, 'none');
  assert.equal(byId.l2, undefined);
  assert.equal(byId['msg:m1'].color, MESSAGE_COLOR);
  assert.equal(byId['msg:m1'].arrows, 'both');
  assert.equal(byId['msg:m1'].faded, true, 'a paused connection is faded');
  assert.deepEqual([byId.l1.particles, byId.l3.particles, byId['msg:m1'].particles], ['forward', 'none', 'none'],
    'lights run the way context flows; a worktree and a paused connection have none');
});

check('a team box and its member lines use the team color; muted members fade', () => {
  assert.equal(node('h').kind, 'hub');
  assert.equal(node('h').color, '#f43f5e');
  const members = scene.edges.filter((e) => e.to === 'h');
  assert.deepEqual(members.map((e) => [e.from, e.color, e.low, e.faded]), [['a', '#f43f5e', true, false], ['c', '#f43f5e', true, true]]);
});

check('the camera backs away for bigger maps and wider areas', () => {
  const target = { x: 0, y: 0, z: 0 };
  const small = cameraFor(target, { halfWidth: 10, halfDepth: 10 });
  const big = cameraFor(target, { halfWidth: 40, halfDepth: 10 });
  assert.ok(big.y > small.y && big.z > small.z);
  assert.ok(cameraFor(target, { halfWidth: 40, halfDepth: 10 }, 1).y > big.y, 'a narrow screen needs more distance');
  assert.ok(scene.halfWidth > 0 && scene.halfDepth > 0);
});

check('arrow keys and the pad move along the floor the way the camera faces, turn and zoom without losing the map', () => {
  const limits = { center: { x: 0, y: 0, z: 0 }, range: 20, minDistance: 3, maxDistance: 40 };
  const view = { camera: { x: 0, y: 10, z: 10 }, target: { x: 0, y: 0, z: 0 } };
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
  const still = { x: 0, z: 0, turn: 0, zoom: 0 };

  const right = navigate(view, { ...still, x: 1 }, 0.5, limits);
  assert.ok(right.target.x > 0 && near(right.target.z, 0), 'right is +x when looking toward -z');
  assert.ok(near(right.camera.x - right.target.x, 0) && near(right.camera.y, 10), 'the camera keeps its angle and height');
  const left = navigate(view, { ...still, x: -1 }, 0.5, limits);
  assert.ok(near(left.target.x, -right.target.x));
  const forward = navigate(view, { ...still, z: 1 }, 0.5, limits);
  assert.ok(forward.target.z < 0 && near(forward.target.x, 0), 'forward goes away from the camera');

  // Turned to look along +x, "right" becomes +z.
  const turned = { camera: { x: -10, y: 10, z: 0 }, target: { x: 0, y: 0, z: 0 } };
  const sideways = navigate(turned, { ...still, x: 1 }, 0.5, limits);
  assert.ok(sideways.target.z > 0 && near(sideways.target.x, 0));

  const turn = navigate(view, { ...still, turn: 1 }, 0.5, limits);
  assert.ok(near(Math.hypot(turn.camera.x, turn.camera.z), 10) && near(turn.camera.y, 10), 'turning keeps the distance');
  assert.ok(turn.camera.x < 0, 'turning right swings the camera left, so it faces more to the right');

  const zoomIn = navigate(view, { ...still, zoom: 1 }, 0.5, limits);
  const zoomOut = navigate(view, { ...still, zoom: -1 }, 0.5, limits);
  const distance = (v: typeof view) => Math.hypot(v.camera.x - v.target.x, v.camera.y - v.target.y, v.camera.z - v.target.z);
  assert.ok(distance(zoomIn) < distance(view) && distance(zoomOut) > distance(view));
  assert.ok(near(distance(navigate(view, { ...still, zoom: 1 }, 60, limits)), 3), 'zoom stops at the closest distance');
  assert.ok(near(distance(navigate(view, { ...still, zoom: -1 }, 60, limits)), 40), 'and at the farthest');

  const far = navigate(view, { ...still, x: 1 }, 60, limits);
  assert.ok(near(far.target.x, 20), 'the view never leaves the map area');
  assert.deepEqual(keepInRange({ x: 30, y: 1, z: 40 }, limits), { x: 12, y: 1, z: 16 });
  assert.deepEqual(keepInRange({ x: 3, y: 0, z: 4 }, limits), { x: 3, y: 0, z: 4 });
});

check('fly mode flies where the bird looks, glides, turns and stays in the space around the map', () => {
  const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;
  const space = { center: { x: 0, y: 0, z: 0 }, range: 50, floor: 0.4, ceiling: 40, speed: 10 };
  const still = { forward: 0, right: 0, up: 0, turn: 0 };
  const rest = { x: 0, y: 0, z: 0 };
  const level = { position: { x: 0, y: 5, z: 0 }, yaw: 0, pitch: 0 };
  const fly = (pose: typeof level, move: Partial<typeof still>, seconds: number) => {
    let state = { pose, velocity: rest };
    for (let t = 0; t < seconds; t += 0.02) state = flyStep(state.pose, state.velocity, { ...still, ...move }, 0.02, space);
    return state;
  };

  const look = flyDirection(0, 0);
  assert.ok(near(look.x, 0) && near(look.y, 0) && near(look.z, -1), 'yaw 0 looks along -z');
  const pose = poseLookingAt({ x: 1, y: 2, z: 3 }, { x: 4, y: 2, z: 3 });
  const seen = flyDirection(pose.yaw, pose.pitch);
  assert.ok(near(seen.x, 1) && near(seen.y, 0) && near(seen.z, 0), 'a pose looking at a point faces it');
  assert.ok(near(poseLookingAt(rest, { x: 0, y: 10, z: 0 }).pitch, MAX_PITCH), 'looking straight up is held just short of it');

  const ahead = fly(level, { forward: 1 }, 2);
  assert.ok(ahead.pose.position.z < -12 && near(ahead.pose.position.x, 0) && near(ahead.pose.position.y, 5), 'forward goes where it looks');
  const dive = fly({ ...level, position: { x: 0, y: 20, z: 0 }, pitch: -0.6 }, { forward: 1 }, 1);
  assert.ok(dive.pose.position.y < 20 && dive.pose.position.z < 0, 'looking down and flying forward dives');
  assert.ok(fly(level, { right: 1 }, 1).pose.position.x > 3, 'right slides sideways');
  assert.ok(fly(level, { up: 1 }, 1).pose.position.y > 8, 'up rises');
  const turned = fly(level, { turn: 1 }, 0.5);
  assert.ok(flyDirection(turned.pose.yaw, 0).x > 0.3, 'turning right faces more to the right');
  assert.deepEqual(turned.pose.position, level.position, 'turning alone stays in place');

  const coasting = flyStep(ahead.pose, ahead.velocity, still, 0.1, space);
  assert.ok(coasting.pose.position.z < ahead.pose.position.z, 'letting go glides a little');
  const stopped = fly(ahead.pose, {}, 3);
  assert.deepEqual(stopped.velocity, rest, 'and then stops');

  assert.ok(near(fly(level, { up: -1 }, 3).pose.position.y, 0.4), 'it never goes under the floor');
  assert.ok(near(fly(level, { up: 1 }, 10).pose.position.y, 40), 'or above the ceiling');
  const gone = fly(level, { forward: 1 }, 20).pose.position;
  assert.ok(near(Math.hypot(gone.x, gone.z), 50), 'or off into empty space');

  const below = flyLanding({ position: { x: 0, y: 10, z: 0 }, yaw: 0, pitch: -Math.PI / 4 }, 0, 3, 60);
  assert.ok(near(below.x, 0) && near(below.y, 0) && near(below.z, -10), 'landing is where the view meets the floor');
  const sky = flyLanding({ position: { x: 0, y: 10, z: 0 }, yaw: 0, pitch: 0.5 }, 0, 3, 60);
  assert.ok(near(sky.y, 0) && sky.z < -3, 'looking up still lands on the floor ahead');
});

check('the 2D/3D choice is remembered, and 2D is the default', () => {
  assert.equal(readPersistedMapMode(), '2d');
  persistMapMode('3d');
  assert.equal(readPersistedMapMode(), '3d');
  persistMapMode('2d');
  assert.equal(readPersistedMapMode(), '2d');
});

const T0 = Date.parse('2026-12-01T10:00:00Z');
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const timed = buildMapScene({
  sessions: [session('a', 0, 0, { created_at: at(0) }), session('b', 400, 0, { created_at: at(10) }), session('c', 800, 0, { created_at: at(20) })],
  containers: [{ ...container('box', -50, -50, 600, 300), created_at: '2026-12-01 10:05:00' }],
  links: [{ ...link('ab', 'a', 'b', 'full_history'), created_at: at(12) }, { ...link('ac', 'a', 'c', 'summary'), created_at: at(1) }],
  channels: [], hubs: [], flow: null,
});

check('server times without a zone are read as UTC; missing ones count as always there', () => {
  assert.equal(parseTime('2026-12-01 10:05:00'), T0 + 5 * 60_000);
  assert.equal(parseTime(at(3)), T0 + 3 * 60_000);
  assert.equal(parseTime(null), 0);
  assert.equal(parseTime('nonsense'), 0);
});

check('the timeline shows only what existed at that moment', () => {
  const ids = (t: number) => {
    const shown = sceneAt(timed, t);
    return [shown.nodes.map((n) => n.id), shown.platforms.map((p) => p.id), shown.edges.map((e) => e.id)];
  };
  assert.deepEqual(ids(T0 + 4 * 60_000), [['a'], [], []]);
  assert.deepEqual(ids(T0 + 11 * 60_000), [['a', 'b'], ['box'], []], 'a link waits until it was drawn');
  assert.deepEqual(ids(T0 + 15 * 60_000), [['a', 'b'], ['box'], ['ab']], 'a link to a session not yet created stays hidden');
  assert.deepEqual(ids(Infinity)[2], ['ab', 'ac']);
});

check('the 2D map hides what did not exist yet, including lines to later sessions', () => {
  assert.deepEqual([...hiddenAt(timed, T0 + 4 * 60_000)].sort(), ['ab', 'ac', 'b', 'box', 'c']);
  assert.deepEqual([...hiddenAt(timed, T0 + 15 * 60_000)].sort(), ['ac', 'c'], 'the summary link waits for c');
  assert.equal(hiddenAt(timed, Infinity).size, 0);
});

check('the timeline is paced by events, so quiet weeks do not take up the replay', () => {
  const day = 86_400_000;
  const scale = timeScale([T0, T0 + 60_000, T0, 0, T0 + 30 * day], T0 + 40 * day);
  assert.equal(scale.start, T0);
  assert.equal(scale.end, T0 + 40 * day);
  // Three distinct moments plus now: each step is a third of the slider.
  assert.equal(scale.toTime(0), T0);
  assert.equal(scale.toTime(1 / 3), T0 + 60_000, 'one minute later is a third of the way, not 0.002% of it');
  assert.equal(scale.toTime(2 / 3), T0 + 30 * day);
  assert.equal(scale.toTime(1), T0 + 40 * day);
  assert.equal(scale.toTime(1.5), T0 + 40 * day);
  for (const u of [0, 0.1, 0.5, 0.8, 1]) assert.ok(Math.abs(scale.toPosition(scale.toTime(u)) - u) < 1e-9, `round trip at ${u}`);
  assert.equal(scale.toPosition(T0 - day), 0);
  const empty = timeScale([], T0);
  assert.deepEqual([empty.start, empty.toTime(0), empty.toTime(1)], [T0 - 60_000, T0 - 60_000, T0]);
});

check('messages fly sender to receiver; group chat posts go through the hub to each member', () => {
  const message = (id: string, from: string | null, to: string | null, extra: object = {}) =>
    ({ id, from_session_id: from, to_session_id: to, created_at: at(30), ...extra }) as any;
  const chat = { ...hub, posts: [
    { id: 'p1', hub_id: 'h', author_session_id: 'a', kind: 'message', to: null, created_at: at(31) },
    { id: 'p2', hub_id: 'h', author_session_id: null, kind: 'system', to: null, created_at: at(31) },
  ], members: [{ session_id: 'a', muted: 0 }, { session_id: 'b', muted: 0 }, { session_id: 'c', muted: 1 }] } as unknown as MessageHub;
  const events = messageFlights(
    [message('m1', 'a', 'b'), message('m2', null, 'b'), message('m3', 'a', 'gone'), message('m4', 'a', 'b', { hub_id: 'h' })],
    [chat],
    new Set(['a', 'b', 'c', 'h'])
  );
  assert.deepEqual(events.map((e) => [e.id, e.from, e.to, e.span]), [
    ['m1', 'a', 'b', [0, 1]],
    ['p1:in', 'a', 'h', [0, 0.5]],
    ['p1:b', 'h', 'b', [0.5, 1]],
  ], 'user messages, unknown receivers, hub copies, system posts and muted members are left out');
  const t = T0 + 31 * 60_000;
  assert.deepEqual(flightsAt(events, t + 1000, 4000).map((f) => [f.id, f.progress]), [['p1:in', 0.5]]);
  assert.deepEqual(flightsAt(events, t + 3000, 4000).map((f) => [f.id, f.progress]), [['p1:b', 0.5]]);
  assert.deepEqual(flightsAt(events, t + 4000, 4000), [], 'arrived');
  assert.deepEqual(flightsAt(events, t - 1, 4000).map((f) => f.id), [], 'not sent yet (m1 arrived long before)');
});

const { GALAXY, makeStars } = await import('../src/lib/graph/space');

check('the star sky looks real: crowded along the Milky Way, mostly faint, a few bright with spikes, same every time', () => {
  const stars = makeStars(10000);
  let inBand = 0;
  let bright = 0;
  for (let i = 0; i < stars.count; i++) {
    const [x, y, z] = stars.directions.slice(i * 3, i * 3 + 3);
    assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < 1e-5, 'directions are unit length');
    const lat = Math.asin(x * GALAXY.normal[0] + y * GALAXY.normal[1] + z * GALAXY.normal[2]);
    if (Math.abs(lat) < 0.2) inBand++;
    if (stars.spikes[i] > 0) bright++;
  }
  // An even spread puts sin(0.2) ≈ 20% within 0.2 rad of the plane.
  assert.ok(inBand / stars.count > 0.5, `band holds ${inBand}`);
  assert.ok(bright > 0 && bright / stars.count < 0.03, `${bright} bright stars`);
  assert.deepEqual(makeStars(50).colors, makeStars(50).colors);
});

const { makeDeepStars } = await import('../src/lib/graph/space');

check('deep stars sit at real places around the map, off its floor, so zooming moves you among them', () => {
  const stars = makeDeepStars(3000, 30, 600, 8);
  let near = 0;
  for (let i = 0; i < stars.count; i++) {
    const [x, y, z] = stars.positions.slice(i * 3, i * 3 + 3);
    const distance = Math.hypot(x, y, z);
    assert.ok(distance >= 30 - 1e-3 && distance <= 600 + 1e-3, `star ${i} at ${distance}`);
    assert.ok(Math.abs(y) >= 8, 'kept off the map floor');
    if (distance < 315) near++;
  }
  assert.ok(near / stars.count > 0.6, `more stars nearer in (${near})`);
  assert.deepEqual(makeDeepStars(40, 30, 600, 8).positions, makeDeepStars(40, 30, 600, 8).positions);
});

const { SKY_TILE, makeSkyTile, nextShootingStar, shootingStarAt, starAlpha, starOffset } = await import('../src/lib/graph/sky2d');
const { seeded } = await import('../src/lib/graph/space');

check('2D sky: stars twinkle within their brightness, drift a little with the map, and a shooting star crosses now and then', () => {
  const tile = makeSkyTile();
  assert.deepEqual(makeSkyTile(), tile, 'same sky every time');
  const steady = tile.find((s) => !s.twinkle)!;
  const twinkling = tile.find((s) => s.twinkle)!;
  assert.equal(starAlpha(steady, 0), starAlpha(steady, 3.7));
  const levels = Array.from({ length: 50 }, (_, i) => starAlpha(twinkling, i * 0.13));
  assert.ok(Math.max(...levels) <= twinkling.alpha && Math.min(...levels) >= 0 && Math.max(...levels) - Math.min(...levels) > 0.05);
  const near = tile.find((s) => s.depth > 0.05)!;
  const moved = starOffset(near, { x: 100, y: 0 });
  assert.ok(Math.abs(moved.x - ((near.x + 100 * near.depth) % SKY_TILE)) < 1e-9, 'near stars drift with the pan');
  const wrapped = starOffset(near, { x: -1e6, y: 5e6 });
  assert.ok(wrapped.x >= 0 && wrapped.x < SKY_TILE && wrapped.y >= 0 && wrapped.y < SKY_TILE, 'stars wrap around');
  const shot = nextShootingStar(10, seeded(3));
  assert.ok(shot.start >= 16 && shot.start <= 26, 'next one comes 6 to 16 s later');
  assert.ok(Math.abs(Math.hypot(shot.dx, shot.dy) - 1) < 1e-9 && shot.dy > 0, 'flies downward');
  assert.equal(shootingStarAt(shot, shot.start - 0.01), null);
  assert.equal(shootingStarAt(shot, shot.start + shot.duration + 0.01), null);
  assert.ok(shootingStarAt(shot, shot.start + shot.duration / 2)!.alpha > 0.5);
});


check('agent graph changes on this map land on the timeline with a caption while scrubbing', () => {
  const event = (id: string, actor: string, target: string | null, at: string) => ({
    id, tab_id: 't', actor_session_id: actor, actor_name: actor.toUpperCase(), action: 'link',
    target_id: target, target_name: null, summary: `did ${id}`, created_at: at,
  });
  const onMap = graphEventsOnMap([
    event('b', 'a1', null, '2026-01-01T00:02:00Z'),
    event('a', 'elsewhere', 'n1', '2026-01-01T00:01:00Z'),
    event('c', 'elsewhere', 'gone', '2026-01-01T00:03:00Z'),
  ], new Set(['a1', 'n1']));
  assert.deepEqual(onMap.map((item) => item.text), ['ELSEWHERE did a', 'A1 did b']);
  const marks = onMap.map((item, i) => ({ ...item, position: i === 0 ? 0.2 : 0.6 }));
  assert.equal(captionAt(marks, 0.1), null);
  assert.equal(captionAt(marks, 0.22)?.id, 'a');
  assert.equal(captionAt(marks, 0.4), null);
  assert.equal(captionAt(marks, 0.61)?.id, 'b');
});

check('TODO lists become nodes joined to the sessions that share them', () => {
  const list = {
    id: 'l', name: 'Release', description: '', position_x: 400, position_y: 0, created_at: '', updated_at: '', items: [],
    links: [{ list_id: 'l', session_id: 'a', session_name: 'a', created_at: '' }, { list_id: 'l', session_id: 'gone', session_name: 'gone', created_at: '' }],
  } as unknown as TodoListNode;
  const built = buildMapScene({ sessions: [session('a', 0, 0)], containers: [], links: [], channels: [], hubs: [], todoLists: [list], flow: null });
  assert.equal(built.nodes.find((n) => n.id === 'l')?.kind, 'todoList');
  assert.deepEqual(built.edges.filter((e) => e.id.startsWith('todoList:')).map((e) => e.id), ['todoList:l:a']);
});

check('queues and triggers become nodes with arrows in the work direction', () => {
  const queue = {
    id: 'q', name: 'Inbox', position_x: 400, position_y: 0, paused: 0, created_at: '', counts: { waiting: 2, taken: 1, done: 0, failed: 0 },
    links: [{ session_id: 'a', role: 'producer', created_at: '' }, { session_id: 'b', role: 'worker', created_at: '' }],
  } as unknown as WorkQueue;
  const trigger = {
    id: 't', name: 'Hook', position_x: 0, position_y: 400, enabled: 0, fire_count: 0, created_at: '',
    targets: [{ target_id: 'q', target_kind: 'queue', created_at: '' }, { target_id: 'gone', target_kind: 'session', created_at: '' }],
  } as unknown as Trigger;
  const built = buildMapScene({
    sessions: [session('a', 0, 0), session('b', 800, 0)], containers: [], links: [], channels: [], hubs: [],
    queues: [queue], triggers: [trigger], flow: null,
  });
  assert.deepEqual(built.nodes.filter((n) => n.kind === 'queue' || n.kind === 'trigger').map((n) => [n.id, n.kind]), [['q', 'queue'], ['t', 'trigger']]);
  assert.match(built.nodes.find((n) => n.id === 'q')!.detail!, /2 waiting/);
  assert.equal(built.nodes.find((n) => n.id === 'q')!.waiting, 2, 'the gate shows one ship per waiting item');
  const hook = built.nodes.find((n) => n.id === 't')!;
  assert.deepEqual([hook.armed, hook.fired], [false, 0], 'an off trigger is a still pulsar');
  const byId = new Map(built.edges.map((e) => [e.id, e]));
  assert.deepEqual([byId.get('queue:q:producer:a')?.from, byId.get('queue:q:producer:a')?.to], ['a', 'q']);
  assert.deepEqual([byId.get('queue:q:worker:b')?.from, byId.get('queue:q:worker:b')?.to], ['q', 'b']);
  assert.equal(byId.get('trigger:t:q')?.faded, true, 'a trigger that is off fades its lines');
  assert.equal(byId.has('trigger:t:gone'), false, 'targets off this page are dropped');
});

check('a database points at its readers, and writers point at it', () => {
  const database = {
    id: 'd', name: 'Findings', position_x: 400, position_y: 400, created_at: '', table_count: 2, row_count: 9,
    links: [{ session_id: 'a', access: 'write', created_at: '' }, { session_id: 'b', access: 'read', created_at: '' }],
  } as unknown as DatabaseNode;
  const built = buildMapScene({
    sessions: [session('a', 0, 0), session('b', 800, 0)], containers: [], links: [], channels: [], hubs: [],
    databases: [database], flow: null,
  });
  const node = built.nodes.find((n) => n.id === 'd')!;
  assert.equal(node.kind, 'database');
  assert.equal(node.detail, 'SQLite database');
  const byId = new Map(built.edges.map((e) => [e.id, e]));
  assert.deepEqual([byId.get('database:d:write:a')?.from, byId.get('database:d:write:a')?.to], ['a', 'd']);
  assert.deepEqual([byId.get('database:d:read:b')?.from, byId.get('database:d:read:b')?.to], ['d', 'b']);
  assert.equal(byId.get('database:d:read:b')?.dashed, true, 'read-only lines are dashed');
});

check('sessions that can call a function point at it', () => {
  const fn = {
    id: 'f', name: 'Add', position_x: 400, position_y: 400, created_at: '', version: 3,
    links: [{ session_id: 'a', created_at: '' }, { session_id: 'gone', created_at: '' }],
  } as unknown as FunctionNode;
  const built = buildMapScene({
    sessions: [session('a', 0, 0)], containers: [], links: [], channels: [], hubs: [], functions: [fn], flow: null,
  });
  const node = built.nodes.find((n) => n.id === 'f')!;
  assert.equal(node.kind, 'function');
  assert.match(node.detail!, /v3/);
  const byId = new Map(built.edges.map((e) => [e.id, e]));
  assert.deepEqual([byId.get('function:f:a')?.from, byId.get('function:f:a')?.to], ['a', 'f']);
  assert.equal(byId.has('function:f:gone'), false, 'callers off this page are dropped');
});

check('space agents become orbital clock nodes', () => {
  const built = buildMapScene({
    sessions: [], containers: [], links: [], channels: [], hubs: [], flow: null,
    agents: [{ id: 'ag', name: 'Watcher', position_x: 100, position_y: 0, enabled: false, running: true, detail: 'Scheduled · Running now', created_at: '' }],
  });
  const node = built.nodes.find((n) => n.id === 'ag')!;
  assert.equal(node.kind, 'agent');
  assert.equal(node.armed, false);
  assert.equal(node.running, true);
  assert.equal(node.detail, 'Scheduled · Running now');
});

if (failed) { console.log(`map3d: ${failed} failed`); process.exit(1); }
console.log('map3d: all checks passed');
