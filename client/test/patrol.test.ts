import assert from 'node:assert/strict';
import { flightMs, nextPatrolTarget, readPatrolPref, readPatrolSilentPref, tallyReports } from '../src/lib/graph/patrol';

const stops = [
  { id: 'far', at: { x: 20, y: 0, z: 0 } },
  { id: 'near', at: { x: 2, y: 0, z: 0 } },
  { id: 'mid', at: { x: 8, y: 0, z: 0 } },
];
const origin = { x: 0, y: 0, z: 0 };
assert.equal(nextPatrolTarget(stops, origin, new Map()), 'near', 'unchecked nodes: the nearest goes first');
assert.equal(nextPatrolTarget(stops, origin, new Map([['near', 5]])), 'mid', 'checked nodes wait for the unchecked ones');
assert.equal(nextPatrolTarget(stops, origin, new Map([['near', 5], ['mid', 3], ['far', 9]])), 'mid', 'then the one checked longest ago');
assert.equal(nextPatrolTarget(stops, origin, new Map(), 'near'), 'mid', 'never the node it is leaving');
assert.equal(nextPatrolTarget([stops[0]], origin, new Map([['far', 1]]), 'far'), 'far', 'a single node is checked again');
assert.equal(nextPatrolTarget([], origin, new Map()), null);

assert.equal(flightMs(0), 1400, 'short hops still take a moment');
assert.equal(flightMs(1000), 6000, 'long trips are capped');
assert.ok(flightMs(10) > flightMs(2));
assert.ok(flightMs(10, 'slow') > flightMs(10) && flightMs(10) > flightMs(10, 'fast'), 'speed setting changes the flight time');

const report = (verdict: 'healthy' | 'attention' | 'problem') => ({ session_id: verdict, name: '', kind: 'session' as const, verdict, summary: '', checks: [], checked_at: '' });
assert.deepEqual(tallyReports([report('healthy'), report('problem'), report('problem')]), { healthy: 1, attention: 0, problem: 2 });

assert.equal(readPatrolPref({ getItem: () => null }), false, 'the patrol is off by default');
assert.equal(readPatrolPref({ getItem: () => 'on' }), true);
assert.equal(readPatrolSilentPref({ getItem: (key: string) => (key === 'ai-space.patrol' ? 'on' : null) }), false, 'turning the patrol on does not make it silent');
assert.equal(readPatrolSilentPref({ getItem: (key: string) => (key === 'ai-space.patrolSilent' ? 'on' : null) }), true);

console.log('patrol tests passed');

{
  const { arcPoint, flightMs2D, hoverPoint2D } = await import('../src/components/graph/Patrol2D');
  const hover = hoverPoint2D({ x: 100, y: 200, width: 240, height: 120 });
  assert.deepEqual(hover, { x: 220, y: 170 }, '2D ship hovers above the middle of the card');
  const a = { x: 0, y: 0 };
  const b = { x: 400, y: 0 };
  assert.deepEqual(arcPoint(a, b, 0), a);
  assert.deepEqual(arcPoint(a, b, 1), b);
  assert.ok(arcPoint(a, b, 0.5).y < 0, '2D flight bows upward instead of sliding along the line');
  assert.ok(flightMs2D(2000, 'slow') > flightMs2D(2000, 'fast'), '2D flights follow the speed setting');
  console.log('patrol 2D tests passed');
}
