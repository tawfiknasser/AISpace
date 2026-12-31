import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Html, MapControls, QuadraticBezierLine } from '@react-three/drei';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Bird, ChevronsDown, ChevronsUp, Crown, FileText, Globe, Info, LocateFixed, MessagesSquare, Minus, Move, Orbit, Plus,
  RotateCcw, RotateCw, Rocket, Users, ListOrdered, ListTodo, Zap, Database, SquareFunction, Link2,
  AlarmClock,
} from 'lucide-react';
import type { MessagingState, MessageHub, Session, SessionMessage } from '../../types';
import {
  DATABASE_COLOR_3D, FLOW_COLORS, LINK_COLORS, QUEUE_COLOR_3D, TRIGGER_COLOR_3D, MAX_PITCH, MESSAGE_COLOR, STATUS_COLORS, arcControl, cameraFor, flightsAt, flyDirection, flyLanding, flyStep,
  keepInRange, navigate, poseLookingAt, sceneAt,
  type FlightEvent, type FlyPose, type FlySpace, type MapEdge3D, type MapLimits, type MapMove, type MapNode3D, type MapPlatform3D, type MapScene3D, type Point3D,
} from '../../lib/graph/map3d';
import { mixColor, teamFlagsFor } from '../../lib/sessions/messagingView';
import { LIVE_FLIGHT_MS, Timeline, useMapTimeline, type MapClock } from './MapTimeline';
import { PatrolBadge, type Patrol } from './Patrol';
import { PatrolShip } from './Patrol3D';
import type { PatrolReport } from '../../lib/graph/patrol';
import { GlowMaterial, SPACE_OBJECT_KINDS, SPACE_OBJECT_LIFT, SPACE_OBJECT_REACH, SpaceObject, glow } from './SpaceObjects3D';
import { DEEP_STAR_VERTEX, FAR_GALAXY, GALAXY, SKY_FRAGMENT, SKY_VERTEX, STAR_FRAGMENT, STAR_VERTEX, makeDeepStars, makeStars } from '../../lib/graph/space';

const BACKGROUND = '#010206';
const MAX_FLIGHTS = 48;

export interface Map3DProps {
  scene: MapScene3D;
  sessions: Session[];
  hubs: MessageHub[];
  messaging: MessagingState | null;
  activeSessionId: string | null;
  /** Bumps when the sessions panel asks to show a session. */
  focusRequest: number;
  /** Changes when the user switches project tab: the camera frames the new map. */
  viewKey: string;
  onOpen: (node: MapNode3D) => void;
  onUnavailable: () => void;
  /** Shown in the bottom-left corner, beside the 3D controls. */
  corner?: React.ReactNode;
  /** The patrol ship, shared with the 2D map so its findings survive switching views. */
  patrol: Patrol;
}

const vec = (p: Point3D) => new THREE.Vector3(p.x, p.y, p.z);

interface CameraGoal { target: THREE.Vector3; position: THREE.Vector3 }

/**
 * Cards keep a readable size: they grow a little as you zoom in, but never
 * shrink to unreadable dots when the whole map is in view.
 */
function cardScale(cameraDistance: number): number {
  return Math.min(1.25, Math.max(0.8, 18 / Math.max(1, cameraDistance)));
}

function CardScale({ root }: { root: React.RefObject<HTMLDivElement> }) {
  const controls = useThree((state) => state.controls) as OrbitControlsImpl | null;
  const last = useRef(0);
  useFrame(({ camera }) => {
    if (!root.current || !controls) return;
    const scale = cardScale(camera.position.distanceTo(controls.target));
    if (Math.abs(scale - last.current) < 0.01) return;
    last.current = scale;
    root.current.style.setProperty('--map3d-card-scale', scale.toFixed(3));
  });
  return null;
}

/** Moves the camera smoothly to a goal; any mouse use cancels the move. */
function CameraRig({ goal, onDone }: { goal: CameraGoal | null; onDone: () => void }) {
  const controls = useThree((state) => state.controls) as OrbitControlsImpl | null;
  const camera = useThree((state) => state.camera);
  useEffect(() => {
    if (!controls) return;
    const stop = () => onDone();
    controls.addEventListener('start', stop);
    return () => controls.removeEventListener('start', stop);
  }, [controls, onDone]);
  useFrame((_, delta) => {
    if (!goal || !controls) return;
    const t = 1 - Math.pow(0.002, delta);
    controls.target.lerp(goal.target, t);
    camera.position.lerp(goal.position, t);
    controls.update();
    if (camera.position.distanceTo(goal.position) < 0.05 && controls.target.distanceTo(goal.target) < 0.05) onDone();
  });
  return null;
}

/** Things rise out of the floor when they appear. */
function GrowIn({ position, children }: { position: [number, number, number]; children: React.ReactNode }) {
  const group = useRef<THREE.Group>(null);
  const start = useRef<number | null>(null);
  useFrame(({ clock }) => {
    const g = group.current;
    if (!g || g.scale.x === 1) return;
    start.current ??= clock.elapsedTime;
    const t = Math.min(1, (clock.elapsedTime - start.current) / 0.6);
    g.scale.setScalar(t >= 1 ? 1 : Math.max(0.001, 1 - Math.pow(1 - t, 3)));
  });
  return <group ref={group} position={position} scale={0.001}>{children}</group>;
}

function Pulse({ color, speed }: { color: string; speed: number }) {
  const ring = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    if (!ring.current) return;
    const phase = (clock.elapsedTime * speed) % 1;
    ring.current.scale.setScalar(1 + phase * 1.8);
    (ring.current.material as THREE.MeshBasicMaterial).opacity = 0.6 * (1 - phase);
  });
  return (
    <mesh ref={ring} position-y={0.03} rotation-x={-Math.PI / 2}>
      <ringGeometry args={[0.6, 0.72, 48]} />
      <meshBasicMaterial color={color} transparent opacity={0.5} depthWrite={false} />
    </mesh>
  );
}

/** A turning arc around a group chat that is talking right now. */
function Spinner({ color }: { color: string }) {
  const arc = useRef<THREE.Mesh>(null);
  useFrame((_, delta) => { if (arc.current) arc.current.rotation.z += delta * 1.4; });
  return (
    <mesh ref={arc} position-y={0.07} rotation-x={-Math.PI / 2}>
      <torusGeometry args={[1.45, 0.05, 8, 64, Math.PI * 0.6]} />
      <meshBasicMaterial color={color} />
    </mesh>
  );
}

function Platform({ platform }: { platform: MapPlatform3D }) {
  const { center, width, depth, color } = platform;
  const outline = useMemo(() => new THREE.EdgesGeometry(new THREE.BoxGeometry(width, 0.1, depth)), [width, depth]);
  return (
    <group position={[center.x, center.y - 0.05, center.z]}>
      <mesh>
        <boxGeometry args={[width, 0.1, depth]} />
        <meshBasicMaterial color={color} transparent opacity={0.08 + platform.level * 0.04} depthWrite={false} />
      </mesh>
      <lineSegments geometry={outline}>
        <lineBasicMaterial color={color} transparent opacity={0.9} />
      </lineSegments>
      <Html position={[-width / 2, 0.1, depth / 2]} distanceFactor={32} zIndexRange={[9, 0]} pointerEvents="none">
        <div
          data-map3d-platform={platform.id}
          className="map3d-pop flex -translate-y-full items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider"
          style={{ color: mixColor(color, 0.75, '#ffffff'), borderColor: mixColor(color, 0.6, '#0b0f17'), background: mixColor(color, 0.18, '#0b0f17') }}
        >
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: color, boxShadow: `0 0 6px ${color}` }} />
          {platform.name}
          {platform.count > 0 && <span className="font-normal normal-case opacity-70">· {platform.count}</span>}
        </div>
      </Html>
    </group>
  );
}

/** Light that keeps running along a relationship, in the direction context or work flows. */
function Particles({ curve, color, mode, bright }: { curve: THREE.QuadraticBezierCurve3; color: string; mode: MapEdge3D['particles']; bright: boolean }) {
  const length = useMemo(() => Math.max(2, curve.getLength()), [curve]);
  const count = mode === 'none' ? 0 : Math.min(4, Math.max(1, Math.round(length / 6)));
  const items = useMemo(() => Array.from({ length: mode === 'both' ? count * 2 : count }, (_, i) => ({
    back: i >= count,
    offset: (i % count) / count + (i >= count ? 0.5 / count : 0),
  })), [mode, count]);
  const sprites = useRef<(THREE.Sprite | null)[]>([]);
  const point = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ clock }) => {
    items.forEach((item, i) => {
      const sprite = sprites.current[i];
      if (!sprite) return;
      const phase = (clock.elapsedTime * 2.6 / length + item.offset) % 1;
      curve.getPoint(item.back ? 1 - phase : phase, point);
      sprite.position.copy(point);
      (sprite.material as THREE.SpriteMaterial).opacity = (bright ? 1 : 0.75) * Math.sin(Math.PI * phase);
    });
  });
  return (
    <>
      {items.map((_, i) => (
        <sprite key={i} ref={(el) => { sprites.current[i] = el; }} scale={bright ? [0.6, 0.6, 1] : [0.42, 0.42, 1]}>
          <GlowMaterial color={color} opacity={0} />
        </sprite>
      ))}
    </>
  );
}

function Relationship({ edge, from, to, emphasis }: { edge: MapEdge3D; from: MapNode3D; to: MapNode3D; emphasis: 'normal' | 'high' | 'low' }) {
  const start = edge.low ? from.floor : from.card;
  const end = edge.low ? to.floor : to.card;
  const mid = arcControl(start, end, edge.low);
  const line = useRef<any>(null);
  const opacity = (edge.faded ? 0.3 : 0.8) * (emphasis === 'low' ? 0.2 : 1);
  useFrame((_, delta) => {
    if (edge.dashed && !edge.faded && line.current?.material) line.current.material.dashOffset -= delta * 0.6;
  });
  const curve = useMemo(() => new THREE.QuadraticBezierCurve3(vec(start), vec(mid), vec(end)), [start, mid, end]);
  const arrows = edge.arrows === 'none' ? [] : edge.arrows === 'end' ? [{ t: 0.55, dir: 1 }] : [{ t: 0.42, dir: -1 }, { t: 0.58, dir: 1 }];
  return (
    <group>
      <QuadraticBezierLine
        ref={line}
        start={vec(start)}
        end={vec(end)}
        mid={vec(mid)}
        color={edge.color}
        lineWidth={emphasis === 'high' ? 3.2 : edge.low ? 1.2 : 1.8}
        dashed={edge.dashed}
        dashSize={0.35}
        gapSize={0.25}
        transparent
        opacity={opacity}
      />
      {arrows.map(({ t, dir }) => {
        const point = curve.getPoint(t);
        const tangent = curve.getTangent(t).multiplyScalar(dir);
        const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), tangent.normalize());
        return (
          <mesh key={t} position={point} quaternion={quaternion}>
            <coneGeometry args={[0.15, 0.4, 14]} />
            <meshBasicMaterial color={edge.color} transparent opacity={opacity} />
          </mesh>
        );
      })}
      {emphasis !== 'low' && !edge.faded && <Particles curve={curve} color={edge.color} mode={edge.particles} bright={emphasis === 'high'} />}
    </group>
  );
}

/** Messages as sparks flying from sender to receiver (through the hub for group chats). */
function Flights({ events, replayEvents, nodeById, clock }: {
  events: FlightEvent[];
  /** The same messages placed on the timeline's 0–1 scale. */
  replayEvents: FlightEvent[];
  nodeById: Map<string, MapNode3D>;
  clock: React.MutableRefObject<MapClock>;
}) {
  const heads = useRef<(THREE.Sprite | null)[]>([]);
  const tails = useRef<(THREE.Sprite | null)[]>([]);
  const curve = useMemo(() => new THREE.QuadraticBezierCurve3(), []);
  const point = useMemo(() => new THREE.Vector3(), []);
  const anchor = (node: MapNode3D) => (node.kind === 'hub' ? { ...node.floor, y: node.floor.y + 0.4 } : node.card);
  useFrame(() => {
    const { live, position, span } = clock.current;
    const flights = !events.length ? []
      : (live ? flightsAt(events, Date.now(), LIVE_FLIGHT_MS) : flightsAt(replayEvents, position, span)).slice(-MAX_FLIGHTS);
    for (let i = 0; i < MAX_FLIGHTS; i++) {
      const head = heads.current[i];
      const tail = tails.current[i];
      if (!head || !tail) continue;
      const flight = flights[i];
      const from = flight && nodeById.get(flight.from);
      const to = flight && nodeById.get(flight.to);
      if (!flight || !from || !to) { head.visible = false; tail.visible = false; continue; }
      const a = anchor(from);
      const b = anchor(to);
      curve.v0.copy(vec(a)); curve.v1.copy(vec(arcControl(a, b, false))); curve.v2.copy(vec(b));
      const p = flight.progress < 0.5 ? 2 * flight.progress ** 2 : 1 - (-2 * flight.progress + 2) ** 2 / 2;
      curve.getPoint(p, point);
      head.position.copy(point);
      curve.getPoint(Math.max(0, p - 0.06), point);
      tail.position.copy(point);
      for (const sprite of [head, tail]) {
        sprite.visible = true;
        (sprite.material as THREE.SpriteMaterial).color.set(flight.color);
      }
    }
  });
  return (
    <>
      {Array.from({ length: MAX_FLIGHTS }, (_, i) => (
        <group key={i}>
          <sprite ref={(el) => { heads.current[i] = el; }} visible={false} scale={[1.1, 1.1, 1]}>
            <GlowMaterial color={MESSAGE_COLOR} />
          </sprite>
          <sprite ref={(el) => { tails.current[i] = el; }} visible={false} scale={[0.6, 0.6, 1]}>
            <GlowMaterial color={MESSAGE_COLOR} opacity={0.5} />
          </sprite>
        </group>
      ))}
    </>
  );
}

function statusLabel(status: Session['status']): string {
  return status === 'running' ? 'Running' : status === 'waiting' ? 'Waiting' : 'Idle';
}

function NodeCard({ node, session, hub, messaging, active, dim, patrol, scanning, onOpen, onHover }: {
  node: MapNode3D;
  /** The patrol ship's last check of this node. */
  patrol?: PatrolReport;
  /** True while the patrol ship scans this node. */
  scanning?: boolean;
  session?: Session;
  hub?: MessageHub;
  messaging: MessagingState | null;
  active: boolean;
  dim: boolean;
  onOpen: () => void;
  onHover: (hovering: boolean) => void;
}) {
  const flags = node.kind === 'session' ? teamFlagsFor(messaging, node.id) : [];
  const accent = node.kind === 'hub' ? node.color : node.status ? STATUS_COLORS[node.status] : node.color;
  let detail: React.ReactNode;
  if (hub) {
    const working = hub.members.filter((member) => !member.muted).length;
    detail = <>{hub.is_team ? <Users size={10} /> : <MessagesSquare size={10} />}{hub.is_team ? 'Team' : 'Group chat'} · {working} member{working === 1 ? '' : 's'}{hub.activity === 'talking' && ' · talking'}</>;
  } else if (node.detail) {
    detail = <>{node.kind === 'queue' ? <ListOrdered size={10} /> : node.kind === 'database' ? <Database size={10} /> : node.kind === 'function' ? <SquareFunction size={10} /> : node.kind === 'source' ? <Link2 size={10} /> : node.kind === 'todoList' ? <ListTodo size={10} /> : node.kind === 'agent' ? <AlarmClock size={10} /> : <Zap size={10} />}{node.detail}</>;
  } else if (node.kind === 'document') {
    detail = <><FileText size={10} />Document{session?.document ? ` · ${session.document.line_count} lines` : ''}</>;
  } else if (session) {
    detail = <>{statusLabel(session.status)}{session.machine_id && <><span>·</span><Globe size={10} />Remote</>}</>;
  }
  return (
    <div
      style={{
        transform: 'translate(-50%, calc(-100% - 6px)) scale(var(--map3d-card-scale, 1))',
        transformOrigin: '50% 100%',
        opacity: dim ? 0.3 : 1,
        transition: 'opacity 200ms',
      }}
    >
      <button
        type="button"
        data-map3d-node={node.id}
        data-map3d-kind={node.kind}
        data-map3d-dim={dim ? '' : undefined}
        onClick={(event) => { event.stopPropagation(); onOpen(); }}
        onPointerEnter={() => onHover(true)}
        onPointerLeave={() => onHover(false)}
        title={`${node.name}\nClick to open`}
        style={{
          borderColor: active ? '#818cf8' : mixColor(accent, 0.55, '#263042'),
          boxShadow: `0 0 0 1px ${mixColor(accent, 0.15, '#000000')}, 0 8px 28px -6px ${mixColor(accent, 0.75, '#000000')}, inset 0 1px 0 rgba(255,255,255,0.06)`,
          background: node.kind === 'hub'
            ? `linear-gradient(160deg, ${mixColor(node.color, 0.32, '#0b0f17')}, ${mixColor(node.color, 0.12, '#0b0f17')})`
            : `linear-gradient(160deg, rgba(30,38,52,0.95), rgba(13,17,26,0.95))`,
        }}
        className={`map3d-pop relative block w-max min-w-[110px] max-w-[190px] select-none rounded-lg border px-2 py-1 text-left backdrop-blur transition-transform hover:scale-110 ${active ? 'ring-2 ring-indigo-400/70' : scanning ? 'ring-2 ring-cyan-300/70' : ''}`}
      >
        <PatrolBadge report={patrol} scanning={!!scanning} />
        {flags.length > 0 && (
          <span className="mb-0.5 flex gap-1">
            {flags.slice(0, 3).map((flag) => (
              <span
                key={flag.hubId}
                className={`flex max-w-[90px] items-center gap-0.5 rounded px-1 text-[8px] font-semibold leading-[13px] ${flag.inactive ? 'opacity-45' : ''}`}
                style={{ background: mixColor(flag.color, 0.28), color: mixColor(flag.color, 0.45, '#ffffff') }}
              >
                <span className="truncate">{flag.name}</span>
                {flag.lead && <Crown size={8} strokeWidth={2.5} className="shrink-0" />}
              </span>
            ))}
            {flags.length > 3 && <span className="text-[8px] text-canvas-muted">+{flags.length - 3}</span>}
          </span>
        )}
        <span className="flex items-center gap-1.5">
          {node.status && (
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${node.status !== 'idle' ? 'animate-pulse' : ''}`}
              style={{ background: STATUS_COLORS[node.status], boxShadow: node.status !== 'idle' ? `0 0 6px ${STATUS_COLORS[node.status]}` : undefined }}
            />
          )}
          <span className="truncate text-[11px] font-semibold text-canvas-text">{node.name}</span>
        </span>
        {detail && <span className="mt-0.5 flex items-center gap-1 text-[9px] text-canvas-muted">{detail}</span>}
      </button>
    </div>
  );
}

function MapNode({ node, ...card }: { node: MapNode3D } & Omit<React.ComponentProps<typeof NodeCard>, 'node'>) {
  const color = node.kind === 'hub' ? node.color : node.status ? STATUS_COLORS[node.status] : node.color;
  const height = node.card.y - node.floor.y;
  const fade = card.dim ? 0.25 : 1;
  const orb = useRef<THREE.Sprite>(null);
  useFrame(({ clock }) => {
    if (!orb.current || node.status !== 'running') return;
    const size = 1.3 + Math.sin(clock.elapsedTime * 4) * 0.35;
    orb.current.scale.set(size, size, 1);
  });
  return (
    <GrowIn position={[node.floor.x, node.floor.y, node.floor.z]}>
      <mesh position-y={0.015} rotation-x={-Math.PI / 2}>
        <planeGeometry args={node.kind === 'hub' ? [4, 4] : [2.6, 2.6]} />
        <meshBasicMaterial map={glow()} color={color} transparent opacity={0.5 * fade} depthWrite={false} blending={THREE.AdditiveBlending} />
      </mesh>
      {SPACE_OBJECT_KINDS.has(node.kind) ? (
        <>
          <mesh position-y={(SPACE_OBJECT_LIFT - (SPACE_OBJECT_REACH[node.kind] ?? 0)) / 2}>
            <cylinderGeometry args={[0.01, 0.05, SPACE_OBJECT_LIFT - (SPACE_OBJECT_REACH[node.kind] ?? 0), 8, 1, true]} />
            <meshBasicMaterial color={color} transparent opacity={0.3 * fade} depthWrite={false} blending={THREE.AdditiveBlending} />
          </mesh>
          <group position-y={SPACE_OBJECT_LIFT}>
            <SpaceObject node={node} fade={fade} />
          </group>
        </>
      ) : node.kind === 'hub' ? (
        <>
          <mesh position-y={0.05} rotation-x={-Math.PI / 2}>
            <torusGeometry args={[1.1, 0.07, 12, 64]} />
            <meshBasicMaterial color={color} transparent opacity={fade} />
          </mesh>
          {card.hub?.activity === 'talking' && <Spinner color={color} />}
        </>
      ) : (
        <mesh position-y={0.03} rotation-x={-Math.PI / 2}>
          <ringGeometry args={[0.5, 0.58, 48]} />
          <meshBasicMaterial color={color} transparent opacity={0.85 * fade} depthWrite={false} />
        </mesh>
      )}
      {node.status === 'running' && <Pulse color={color} speed={0.8} />}
      {node.status === 'waiting' && <Pulse color={color} speed={0.4} />}
      {!SPACE_OBJECT_KINDS.has(node.kind) && <>
      <mesh position-y={height / 2}>
        <cylinderGeometry args={[0.025, 0.06, height, 8, 1, true]} />
        <meshBasicMaterial color={color} transparent opacity={0.45 * fade} depthWrite={false} blending={THREE.AdditiveBlending} />
      </mesh>
      <mesh position-y={height}>
        <sphereGeometry args={[0.1, 16, 16]} />
        <meshBasicMaterial color={mixColor(color, 0.6, '#ffffff')} transparent opacity={fade} />
      </mesh>
      <sprite ref={orb} position-y={height} scale={[1.2, 1.2, 1]}>
        <GlowMaterial color={color} opacity={0.9 * fade} />
      </sprite>
      </>}
      <Html position={[0, height, 0]} zIndexRange={[40, 10]}>
        <NodeCard node={node} {...card} />
      </Html>
    </GrowIn>
  );
}

/**
 * The Milky Way, its dust and gas clouds and a far galaxy, painted once into a
 * sky box that sits infinitely far away (it never shifts as you move).
 */
function SkyBox() {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  useEffect(() => {
    // Half-float keeps the faint glow smooth instead of in visible steps.
    const target = new THREE.WebGLCubeRenderTarget(1024, { type: THREE.HalfFloatType, generateMipmaps: false, minFilter: THREE.LinearFilter });
    const painter = new THREE.Scene();
    const geometry = new THREE.SphereGeometry(10, 64, 32);
    const material = new THREE.ShaderMaterial({
      vertexShader: SKY_VERTEX,
      fragmentShader: SKY_FRAGMENT,
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uCore: { value: new THREE.Vector3(...GALAXY.core) },
        uNormal: { value: new THREE.Vector3(...GALAXY.normal) },
        uSide: { value: new THREE.Vector3(...GALAXY.side) },
        uFarGalaxy: { value: new THREE.Vector3(...FAR_GALAXY) },
      },
    });
    painter.add(new THREE.Mesh(geometry, material));
    new THREE.CubeCamera(1, 100, target).update(gl, painter);
    geometry.dispose();
    material.dispose();
    const previous = scene.background;
    scene.background = target.texture;
    return () => {
      scene.background = previous;
      target.dispose();
    };
  }, [gl, scene]);
  return null;
}

const STAR_RADIUS = 1000;

/** Thousands of sharp stars in true colors; they travel with the camera so they stay at infinity. */
function StarField() {
  const gl = useThree((state) => state.gl);
  const group = useRef<THREE.Group>(null);
  const { geometry, material } = useMemo(() => {
    const stars = makeStars(9000);
    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(stars.directions.length);
    for (let i = 0; i < positions.length; i++) positions[i] = stars.directions[i] * STAR_RADIUS;
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('starColor', new THREE.BufferAttribute(stars.colors, 3));
    geometry.setAttribute('size', new THREE.BufferAttribute(stars.sizes, 1));
    geometry.setAttribute('intensity', new THREE.BufferAttribute(stars.intensities, 1));
    geometry.setAttribute('spike', new THREE.BufferAttribute(stars.spikes, 1));
    const material = new THREE.ShaderMaterial({
      vertexShader: STAR_VERTEX,
      fragmentShader: STAR_FRAGMENT,
      uniforms: { uPixelRatio: { value: 1 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    return { geometry, material };
  }, []);
  useEffect(() => () => {
    geometry.dispose();
    material.dispose();
  }, [geometry, material]);
  useFrame(({ camera }) => {
    material.uniforms.uPixelRatio.value = gl.getPixelRatio();
    group.current?.position.copy(camera.position);
  });
  return (
    <group ref={group}>
      <points geometry={geometry} material={material} frustumCulled={false} renderOrder={-10} />
    </group>
  );
}

/**
 * Stars spread through the space around the map. Unlike the far sky they stay
 * where they are, so zooming in flies you toward them and turning shifts the
 * near ones against the far ones.
 */
function DeepStarField({ center, radius }: { center: Point3D; radius: number }) {
  const gl = useThree((state) => state.gl);
  const size = useThree((state) => state.size);
  const reach = Math.round(radius);
  const { geometry, material } = useMemo(() => {
    const outer = Math.min(2500, Math.max(60, reach * 8) * 1.5);
    const stars = makeDeepStars(3000, reach * 0.6, outer, 8);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(stars.positions, 3));
    geometry.setAttribute('starColor', new THREE.BufferAttribute(stars.colors, 3));
    geometry.setAttribute('size', new THREE.BufferAttribute(stars.sizes, 1));
    geometry.setAttribute('intensity', new THREE.BufferAttribute(stars.intensities, 1));
    const material = new THREE.ShaderMaterial({
      vertexShader: DEEP_STAR_VERTEX,
      fragmentShader: STAR_FRAGMENT,
      uniforms: { uPixelRatio: { value: 1 }, uProjScale: { value: 1000 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    return { geometry, material };
  }, [reach]);
  useEffect(() => () => {
    geometry.dispose();
    material.dispose();
  }, [geometry, material]);
  useFrame(({ camera }) => {
    material.uniforms.uPixelRatio.value = gl.getPixelRatio();
    const fov = (camera as THREE.PerspectiveCamera).fov ?? 45;
    material.uniforms.uProjScale.value = size.height / (2 * Math.tan(THREE.MathUtils.degToRad(fov) / 2));
  });
  return <points position={[center.x, center.y, center.z]} geometry={geometry} material={material} frustumCulled={false} renderOrder={-5} />;
}

/** What the arrow keys and the on-screen pad are holding down right now. */
interface HeldMoves { keys: Set<string>; pad: MapMove | null }

const KEY_MOVES: Record<string, Partial<MapMove>> = {
  arrowleft: { x: -1 }, a: { x: -1 },
  arrowright: { x: 1 }, d: { x: 1 },
  arrowup: { z: 1 }, w: { z: 1 },
  arrowdown: { z: -1 }, s: { z: -1 },
  q: { turn: -1 }, e: { turn: 1 },
  '+': { zoom: 1 }, '=': { zoom: 1 },
  '-': { zoom: -1 }, _: { zoom: -1 },
  // In fly mode zoom means up/down, so R/F rise and sink too.
  r: { zoom: 1 }, f: { zoom: -1 },
};

function heldMove(held: HeldMoves): MapMove {
  const move: MapMove = { x: 0, z: 0, turn: 0, zoom: 0 };
  const names = Object.keys(move) as (keyof MapMove)[];
  for (const key of held.keys) {
    const part = KEY_MOVES[key];
    if (part) for (const name of names) move[name] += part[name] ?? 0;
  }
  if (held.pad) for (const name of names) move[name] += held.pad[name];
  for (const name of names) move[name] = Math.max(-1, Math.min(1, move[name]));
  return move;
}

/** Moves the camera while keys or pad buttons are held, and keeps the view near the map. */
function Navigator({ held, limits, enabled, onMove }: { held: React.MutableRefObject<HeldMoves>; limits: MapLimits; enabled: boolean; onMove: () => void }) {
  const camera = useThree((state) => state.camera);
  const controls = useThree((state) => state.controls) as OrbitControlsImpl | null;
  useFrame((_, delta) => {
    if (!controls || !enabled) return;
    const move = heldMove(held.current);
    if (move.x || move.z || move.turn || move.zoom) {
      onMove();
      const next = navigate({ camera: camera.position, target: controls.target }, move, Math.min(delta, 0.05), limits);
      camera.position.set(next.camera.x, next.camera.y, next.camera.z);
      controls.target.set(next.target.x, next.target.y, next.target.z);
      controls.update();
      return;
    }
    // Dragging can't push the view off into empty space either.
    const kept = keepInRange(controls.target, limits);
    if (kept.x !== controls.target.x || kept.z !== controls.target.z) {
      camera.position.x += kept.x - controls.target.x;
      camera.position.z += kept.z - controls.target.z;
      controls.target.set(kept.x, kept.y, kept.z);
      controls.update();
    }
  });
  return null;
}

/** Radians the view turns per pixel dragged in fly mode. */
const FLY_LOOK_SPEED = 0.004;

/**
 * Fly mode: fly through the space like a bird. Drag to look around, keys or
 * the pad to fly, scroll to glide forward or back. The map controls stay
 * mounted but switched off; this runs after them each frame and places the
 * camera itself. While the camera is flying to a card (`busy`) it just
 * follows along.
 */
function FlyControls({ held, limits, busy, onMove }: {
  held: React.MutableRefObject<HeldMoves>;
  limits: MapLimits;
  busy: boolean;
  onMove: () => void;
}) {
  const camera = useThree((state) => state.camera);
  const gl = useThree((state) => state.gl);
  const controls = useThree((state) => state.controls) as OrbitControlsImpl | null;
  const pose = useRef<FlyPose | null>(null);
  const velocity = useRef<Point3D>({ x: 0, y: 0, z: 0 });
  const look = useRef({ yaw: 0, pitch: 0, glide: 0 });
  const roll = useRef(0);
  const moved = useRef(onMove);
  moved.current = onMove;
  const space = useMemo<FlySpace>(() => ({
    center: limits.center,
    range: limits.range * 1.5,
    floor: limits.center.y + 0.4,
    ceiling: limits.center.y + limits.maxDistance,
    speed: Math.min(40, Math.max(6, limits.range * 0.4)),
  }), [limits]);

  const sync = useCallback(() => {
    const ahead = camera.getWorldDirection(new THREE.Vector3()).add(camera.position);
    pose.current = poseLookingAt(camera.position, ahead);
    velocity.current = { x: 0, y: 0, z: 0 };
  }, [camera]);

  useEffect(() => {
    const element = gl.domElement;
    let drag: { id: number; x: number; y: number } | null = null;
    element.style.cursor = 'grab';
    const down = (event: PointerEvent) => {
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
      element.setPointerCapture(event.pointerId);
      element.style.cursor = 'grabbing';
    };
    const move = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      look.current.yaw -= (event.clientX - drag.x) * FLY_LOOK_SPEED;
      look.current.pitch -= (event.clientY - drag.y) * FLY_LOOK_SPEED;
      drag.x = event.clientX;
      drag.y = event.clientY;
      moved.current();
    };
    const up = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      drag = null;
      element.style.cursor = 'grab';
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      look.current.glide -= event.deltaY;
      moved.current();
    };
    element.addEventListener('pointerdown', down);
    element.addEventListener('pointermove', move);
    element.addEventListener('pointerup', up);
    element.addEventListener('pointercancel', up);
    element.addEventListener('wheel', wheel, { passive: false });
    return () => {
      element.removeEventListener('pointerdown', down);
      element.removeEventListener('pointermove', move);
      element.removeEventListener('pointerup', up);
      element.removeEventListener('pointercancel', up);
      element.removeEventListener('wheel', wheel);
      element.style.cursor = '';
    };
  }, [gl]);

  useFrame((_, delta) => {
    if (!pose.current || busy) {
      sync();
      look.current = { yaw: 0, pitch: 0, glide: 0 };
      return;
    }
    const seconds = Math.min(delta, 0.05);
    const keys = heldMove(held.current);
    if (keys.x || keys.z || keys.turn || keys.zoom) moved.current();
    const before = pose.current;
    const turned = {
      ...before,
      yaw: before.yaw + look.current.yaw,
      pitch: Math.max(-MAX_PITCH, Math.min(MAX_PITCH, before.pitch + look.current.pitch)),
    };
    if (look.current.glide) {
      // One scroll notch gives a push that glides a few units.
      const push = (Math.max(-400, Math.min(400, look.current.glide)) / 100) * space.speed * 1.5;
      const ahead = flyDirection(turned.yaw, turned.pitch);
      velocity.current = { x: velocity.current.x + ahead.x * push, y: velocity.current.y + ahead.y * push, z: velocity.current.z + ahead.z * push };
    }
    look.current = { yaw: 0, pitch: 0, glide: 0 };
    const next = flyStep(turned, velocity.current, { forward: keys.z, right: keys.x, up: keys.zoom, turn: keys.turn }, seconds, space);
    pose.current = next.pose;
    velocity.current = next.velocity;
    // Lean into turns a little, like a bird banking.
    const turnRate = seconds > 0 ? (next.pose.yaw - before.yaw) / seconds : 0;
    const lean = Math.max(-0.3, Math.min(0.3, turnRate * 0.12));
    roll.current += (lean - roll.current) * (1 - Math.exp(-5 * seconds));
    const { position, yaw, pitch } = next.pose;
    camera.position.set(position.x, position.y, position.z);
    camera.rotation.set(pitch, yaw, roll.current, 'YXZ');
    if (controls) {
      const landing = flyLanding(next.pose, limits.center.y, limits.minDistance, limits.maxDistance / 2);
      controls.target.set(landing.x, landing.y, landing.z);
    }
  });
  return null;
}

interface SceneProps extends Map3DProps {
  root: React.RefObject<HTMLDivElement>;
  flightEvents: FlightEvent[];
  replayEvents: FlightEvent[];
  /** Show the map as it was at this time; Infinity shows it now. */
  at: number;
  clock: React.MutableRefObject<MapClock>;
  autoRotate: boolean;
  held: React.MutableRefObject<HeldMoves>;
  fly: boolean;
}

function Scene({
  scene, sessions, hubs, messaging, activeSessionId, focusRequest, viewKey, onOpen, at, clock, autoRotate, root, flightEvents, replayEvents, held, fly, patrol,
}: SceneProps) {
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);
  const controls = useThree((state) => state.controls) as OrbitControlsImpl | null;
  const [goal, setGoal] = useState<CameraGoal | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const nodeById = useMemo(() => new Map(scene.nodes.map((node) => [node.id, node])), [scene.nodes]);
  const sessionById = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);
  const hubById = useMemo(() => new Map(hubs.map((hub) => [hub.id, hub])), [hubs]);
  const framed = useRef<string | null>(null);
  const shownAt = useMemo(() => sceneAt(scene, at), [scene, at]);
  const shownKey = `${shownAt.nodes.length}:${shownAt.platforms.length}:${shownAt.edges.length}`;
  // Keep the same arrays while nothing appears, so a playing timeline does not re-render every card.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const shown = useMemo(() => shownAt, [scene, shownKey]);

  // Frame the whole map when a tab opens (instantly the first time).
  useEffect(() => {
    if (!controls || framed.current === viewKey) return;
    const first = framed.current === null;
    framed.current = viewKey;
    const target = vec(scene.center);
    const position = vec(cameraFor(scene.center, scene, size.width / Math.max(1, size.height)));
    if (first) {
      camera.position.copy(position);
      controls.target.copy(target);
      controls.update();
    } else {
      setGoal({ target, position });
    }
  }, [controls, viewKey, scene, camera, size]);

  const limits = useMemo<MapLimits>(() => ({
    center: scene.center,
    range: scene.radius * 1.5 + 10,
    minDistance: 3,
    maxDistance: Math.max(60, scene.radius * 8),
  }), [scene.center, scene.radius]);
  const stopFlying = useCallback(() => setGoal((current) => (current ? null : current)), []);

  // Landing glides back to the usual map view over the spot you were looking at.
  const wasFlying = useRef(fly);
  useEffect(() => {
    if (wasFlying.current && !fly && controls) {
      const target = keepInRange(controls.target, limits);
      const heading = new THREE.Vector3(target.x - camera.position.x, 0, target.z - camera.position.z);
      if (heading.lengthSq() < 1e-6) camera.getWorldDirection(heading).setY(0);
      if (heading.lengthSq() < 1e-6) heading.set(0, 0, -1);
      heading.normalize();
      const distance = Math.min(limits.maxDistance, Math.max(14, camera.position.distanceTo(vec(target))));
      setGoal({
        target: vec(target),
        position: new THREE.Vector3(target.x - heading.x * distance * 0.7, target.y + distance * 0.72, target.z - heading.z * distance * 0.7),
      });
    }
    wasFlying.current = fly;
  }, [fly, controls, limits, camera]);

  const flyTo = useCallback((node: MapNode3D) => {
    setGoal({ target: vec(node.floor), position: vec({ x: node.floor.x, y: node.floor.y + 8, z: node.floor.z + 10 }) });
  }, []);

  // The sessions panel asked to show a session: fly to it.
  useEffect(() => {
    if (!focusRequest || !activeSessionId) return;
    const node = nodeById.get(activeSessionId);
    if (node) flyTo(node);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest]);

  useEffect(() => {
    const reset = () => setGoal({ target: vec(scene.center), position: vec(cameraFor(scene.center, scene, size.width / Math.max(1, size.height))) });
    window.addEventListener('map3d:reset', reset);
    return () => window.removeEventListener('map3d:reset', reset);
  }, [scene, size]);

  const focus = useMemo(() => {
    if (!hovered) return null;
    const edges = new Set<string>();
    const nodes = new Set([hovered]);
    for (const edge of shown.edges) {
      if (edge.from !== hovered && edge.to !== hovered) continue;
      edges.add(edge.id);
      nodes.add(edge.from);
      nodes.add(edge.to);
    }
    return { edges, nodes };
  }, [hovered, shown.edges]);

  return (
    <>
      <fog attach="fog" args={[BACKGROUND, scene.radius * 2.4, scene.radius * 7]} />
      <SkyBox />
      <StarField />
      <DeepStarField center={scene.center} radius={scene.radius} />
      {/* Map-style controls: drag moves, right-drag (or Shift+drag) turns, scroll zooms toward the pointer. */}
      <MapControls
        makeDefault
        enabled={!fly}
        enableDamping
        dampingFactor={0.08}
        maxPolarAngle={Math.PI / 2.1}
        minDistance={limits.minDistance}
        maxDistance={limits.maxDistance}
        zoomToCursor
        autoRotate={autoRotate && !fly}
        autoRotateSpeed={0.5}
      />
      <CameraRig goal={goal} onDone={() => setGoal(null)} />
      <Navigator held={held} limits={limits} enabled={!fly} onMove={stopFlying} />
      {fly && <FlyControls held={held} limits={limits} busy={!!goal} onMove={stopFlying} />}
      <CardScale root={root} />
      {shown.platforms.map((platform) => <Platform key={platform.id} platform={platform} />)}
      {shown.edges.map((edge) => {
        const from = nodeById.get(edge.from);
        const to = nodeById.get(edge.to);
        if (!from || !to) return null;
        return (
          <Relationship
            key={edge.id}
            edge={edge}
            from={from}
            to={to}
            emphasis={!focus ? 'normal' : focus.edges.has(edge.id) ? 'high' : 'low'}
          />
        );
      })}
      <Flights events={flightEvents} replayEvents={replayEvents} nodeById={nodeById} clock={clock} />
      {patrol.visible && <PatrolShip patrol={patrol} nodeById={nodeById} center={scene.center} />}
      {shown.nodes.map((node) => (
        <MapNode
          key={node.id}
          node={node}
          session={sessionById.get(node.id)}
          hub={hubById.get(node.id)}
          messaging={messaging}
          active={activeSessionId === node.id}
          dim={!!focus && !focus.nodes.has(node.id)}
          patrol={patrol.visible ? patrol.reports.get(node.id) : undefined}
          scanning={patrol.visible && patrol.leg?.phase === 'scanning' && patrol.leg.id === node.id}
          onOpen={() => { flyTo(node); onOpen(node); }}
          onHover={(hovering) => setHovered((current) => (hovering ? node.id : current === node.id ? null : current))}
        />
      ))}
    </>
  );
}

class WebGLBoundary extends React.Component<{ onUnavailable: () => void; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) { console.error('3D map failed', error); }
  render() {
    return this.state.failed ? <Unavailable onBack={this.props.onUnavailable} /> : this.props.children;
  }
}

function Unavailable({ onBack }: { onBack: () => void }) {
  return (
    <div role="alert" className="flex h-full items-center justify-center bg-canvas-bg">
      <div className="max-w-sm rounded-xl border border-canvas-border bg-canvas-surface p-4 text-center text-sm text-canvas-muted">
        The 3D map could not start on this browser (WebGL is not available).
        <button type="button" onClick={onBack} className="mt-3 block w-full rounded-md bg-canvas-accent px-3 py-1.5 text-xs font-semibold text-white">
          Back to 2D
        </button>
      </div>
    </div>
  );
}

function webglAvailable(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return !!(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

const overlayButton = 'pointer-events-auto flex items-center gap-1.5 rounded-md border border-canvas-border bg-canvas-surface/90 px-2 py-1 text-[10px] font-medium text-canvas-muted backdrop-blur hover:text-canvas-text';

function Legend() {
  const line = (color: string, dashed = false) => (
    <span className="inline-block h-0 w-5 border-t-2" style={{ borderColor: color, borderStyle: dashed ? 'dashed' : 'solid' }} />
  );
  const dot = (color: string) => <span className="inline-block h-2 w-2 rounded-full" style={{ background: color, boxShadow: `0 0 6px ${color}` }} />;
  const rows: [React.ReactNode, string][] = [
    [dot(STATUS_COLORS.running), 'Running: floats highest and pulses'],
    [dot(STATUS_COLORS.waiting), 'Waiting for you: floats a bit higher'],
    [dot(STATUS_COLORS.idle), 'Idle: rests lowest'],
    [line(LINK_COLORS.full_history), 'Full history'],
    [line(LINK_COLORS.summary, true), 'Summary'],
    [line(LINK_COLORS.worktree), 'Worktree'],
    [line(LINK_COLORS.boundary, true), 'Boundary (no sharing)'],
    [line(MESSAGE_COLOR, true), 'Messaging connection; sparks are messages'],
    [line(FLOW_COLORS.success), 'Agent flow step'],
    [<span key="ring" className="inline-block h-3 w-3 rounded-full border-2 border-fuchsia-400" />, 'Team or group chat'],
    [<Database key="db" size={12} style={{ color: DATABASE_COLOR_3D }} />, 'Ringed planet: database; lights on the ring are data'],
    [<ListOrdered key="queue" size={12} style={{ color: QUEUE_COLOR_3D }} />, 'Star gate: queue; each ship is a waiting item'],
    [<Zap key="trigger" size={12} style={{ color: TRIGGER_COLOR_3D }} />, 'Pulsar: trigger; spins when on, sends a shockwave when it fires'],
    [<Rocket key="ship" size={12} className="text-cyan-300" />, 'Patrol ship: checks each node; ✓ good, ! needs a look, ✕ problem'],
  ];
  return (
    <div data-map3d-legend="" className="pointer-events-auto w-64 rounded-xl border border-canvas-border bg-canvas-surface/95 p-3 text-[10px] text-canvas-muted shadow-lg backdrop-blur">
      <div className="mb-1.5 text-[11px] font-semibold text-canvas-text">How to read the 3D map</div>
      <ul className="space-y-1">
        {rows.map(([icon, text]) => <li key={text} className="flex items-center gap-2"><span className="flex w-5 justify-center">{icon}</span>{text}</li>)}
      </ul>
      <p className="mt-2 border-t border-canvas-border pt-2">
        Lights run along each line the way context and work flow. Press play on the timeline to watch the map grow; drag it to go back in time.
      </p>
      <p className="mt-1.5">
        Drag to move · right-drag or Shift+drag to turn · scroll to zoom · arrow keys or WASD move, Q/E turn, +/− zoom · click a card to open it · switch to 2D to edit.
      </p>
      <p className="mt-1.5">
        <b className="text-canvas-text">Fly</b> lets you fly through the space like a bird: drag to look around, W/S fly where you look, A/D slide, R/F or +/− go up and down, scroll to glide, Esc to land.
      </p>
    </div>
  );
}

const NAV_BUTTONS: { id: string; label: string; keys: string; move: Partial<MapMove>; icon: React.ReactNode }[] = [
  { id: 'turn-left', label: 'Turn left', keys: 'Q', move: { turn: -1 }, icon: <RotateCcw size={13} /> },
  { id: 'up', label: 'Move forward', keys: '↑ or W', move: { z: 1 }, icon: <ArrowUp size={13} /> },
  { id: 'turn-right', label: 'Turn right', keys: 'E', move: { turn: 1 }, icon: <RotateCw size={13} /> },
  { id: 'left', label: 'Move left', keys: '← or A', move: { x: -1 }, icon: <ArrowLeft size={13} /> },
  { id: 'center', label: '', keys: '', move: {}, icon: <Move size={12} /> },
  { id: 'right', label: 'Move right', keys: '→ or D', move: { x: 1 }, icon: <ArrowRight size={13} /> },
  { id: 'zoom-out', label: 'Zoom out', keys: '−', move: { zoom: -1 }, icon: <Minus size={13} /> },
  { id: 'down', label: 'Move back', keys: '↓ or S', move: { z: -1 }, icon: <ArrowDown size={13} /> },
  { id: 'zoom-in', label: 'Zoom in', keys: '+', move: { zoom: 1 }, icon: <Plus size={13} /> },
];

/** In fly mode the same buttons fly: forward/back where you look, and the zoom buttons rise and sink. */
const FLY_BUTTONS: Record<string, { label: string; keys: string; icon?: React.ReactNode }> = {
  up: { label: 'Fly forward', keys: '↑ or W' },
  down: { label: 'Fly back', keys: '↓ or S' },
  left: { label: 'Slide left', keys: '← or A' },
  right: { label: 'Slide right', keys: '→ or D' },
  center: { label: '', keys: '', icon: <Bird size={12} /> },
  'zoom-in': { label: 'Fly up', keys: 'R or +', icon: <ChevronsUp size={13} /> },
  'zoom-out': { label: 'Fly down', keys: 'F or −', icon: <ChevronsDown size={13} /> },
};

/** On-screen arrows: press and hold to keep moving, turning or zooming (or flying). */
function NavPad({ held, fly }: { held: React.MutableRefObject<HeldMoves>; fly: boolean }) {
  const [active, setActive] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  const release = () => {
    held.current.pad = null;
    setActive(null);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => release, []); // eslint-disable-line react-hooks/exhaustive-deps
  const press = (button: (typeof NAV_BUTTONS)[number]) => {
    held.current.pad = { x: 0, z: 0, turn: 0, zoom: 0, ...button.move };
    setActive(button.id);
  };
  return (
    <div
      data-map3d-nav=""
      role="group"
      aria-label={fly ? 'Fly around the map' : 'Move around the map'}
      className="pointer-events-auto grid grid-cols-3 gap-0.5 rounded-xl border border-canvas-border bg-canvas-surface/85 p-1 shadow-lg backdrop-blur"
    >
      {NAV_BUTTONS.map((base) => (fly && FLY_BUTTONS[base.id] ? { ...base, ...FLY_BUTTONS[base.id], icon: FLY_BUTTONS[base.id].icon ?? base.icon } : base)).map((button) => button.id === 'center' ? (
        <span key={button.id} className="flex h-7 w-7 items-center justify-center text-canvas-muted/60" aria-hidden="true">{button.icon}</span>
      ) : (
        <button
          key={button.id}
          type="button"
          data-map3d-nav-button={button.id}
          aria-label={button.label}
          title={`${button.label} (${button.keys}) · hold to keep going`}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            press(button);
          }}
          onPointerUp={release}
          onPointerCancel={release}
          onLostPointerCapture={release}
          onClick={(event) => {
            // Keyboard users (Enter/Space) get a short nudge.
            if (event.detail !== 0) return;
            press(button);
            timer.current = window.setTimeout(release, 300);
          }}
          className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
            active === button.id ? 'bg-indigo-500/30 text-indigo-200' : 'text-canvas-muted hover:bg-canvas-border hover:text-canvas-text'
          }`}
        >
          {button.icon}
        </button>
      ))}
    </div>
  );
}

/** True when the key press belongs to a text field, a menu or an open dialog, not the map. */
function keyBelongsElsewhere(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return true;
  const target = event.target as HTMLElement | null;
  if (!target || target === document.body) return !!document.querySelector('[role="dialog"][aria-modal="true"]');
  if (target.isContentEditable || target.closest('input, textarea, select, [role="dialog"], [role="menu"], [role="listbox"], .xterm')) return true;
  return !!document.querySelector('[role="dialog"][aria-modal="true"]');
}

const NO_MESSAGES: SessionMessage[] = [];

export default function Map3D(props: Map3DProps) {
  const [supported] = useState(webglAvailable);
  const [autoRotate, setAutoRotate] = useState(false);
  const [fly, setFly] = useState(false);
  const [legend, setLegend] = useState(false);
  const { patrol } = props;
  const root = useRef<HTMLDivElement>(null);
  const held = useRef<HeldMoves>({ keys: new Set(), pad: null });

  // Arrow keys / WASD move, Q/E turn, +/- zoom while the 3D map is showing.
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (key === 'escape' && !keyBelongsElsewhere(event)) { setFly(false); return; }
      if (!KEY_MOVES[key] || keyBelongsElsewhere(event)) return;
      event.preventDefault();
      held.current.keys.add(key);
    };
    const up = (event: KeyboardEvent) => { held.current.keys.delete(event.key.toLowerCase()); };
    const clear = () => { held.current.keys.clear(); };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', clear);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', clear);
    };
  }, []);

  const timeline = useMapTimeline(props.scene, props.messaging?.messages ?? NO_MESSAGES, props.hubs);
  if (!supported) return <div className="absolute inset-0"><Unavailable onBack={props.onUnavailable} /></div>;
  return (
    <div ref={root} className="absolute inset-0 isolate" data-map3d="" style={{ background: BACKGROUND }}>
      <WebGLBoundary onUnavailable={props.onUnavailable}>
        <Canvas
          camera={{ fov: 45, near: 0.1, far: 4000, position: [0, 30, 30] }}
          dpr={[1, 2]}
          flat
          gl={{ antialias: true }}
          onContextMenu={(event) => event.preventDefault()}
        >
          <Scene
            {...props}
            at={timeline.at}
            clock={timeline.clock}
            autoRotate={autoRotate}
            root={root}
            flightEvents={timeline.flightEvents}
            replayEvents={timeline.replayEvents}
            held={held}
            fly={fly}
            patrol={patrol}
          />
        </Canvas>
      </WebGLBoundary>
      <div className="pointer-events-none absolute bottom-3 left-3 z-50 flex flex-col items-start gap-2">
        {fly && (
          <div data-map3d-fly-hint="" className="rounded-md border border-canvas-border bg-canvas-surface/85 px-2 py-1 text-[10px] text-canvas-muted backdrop-blur">
            Drag to look · W/S fly · A/D slide · R/F up/down · scroll to glide · Esc to land
          </div>
        )}
        <div className="flex items-end gap-2">
          <NavPad held={held} fly={fly} />
          {props.corner}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => window.dispatchEvent(new Event('map3d:reset'))} className={overlayButton} title="Show the whole map again">
            <LocateFixed size={12} />
            Reset view
          </button>
          <button
            type="button"
            data-map3d-fly=""
            aria-pressed={fly}
            onClick={() => { setFly((on) => !on); setAutoRotate(false); }}
            className={`${overlayButton} ${fly ? '!border-indigo-400/60 !text-indigo-300' : ''}`}
            title={fly ? 'Land: back to the map view (Esc)' : 'Fly through the space like a bird'}
          >
            <Bird size={12} />
            {fly ? 'Land' : 'Fly'}
          </button>
          <button
            type="button"
            data-map3d-orbit=""
            aria-pressed={autoRotate}
            disabled={fly}
            onClick={() => setAutoRotate((on) => !on)}
            className={`${overlayButton} ${autoRotate ? '!text-indigo-300' : ''} disabled:opacity-40`}
            title={fly ? 'Land first to orbit the map' : 'Slowly turn the map'}
          >
            <Orbit size={12} />
            Orbit
          </button>
        </div>
      </div>
      <div className="pointer-events-none absolute bottom-3 left-1/2 z-50 -translate-x-1/2">
        <Timeline timeline={timeline} view="3d" />
      </div>
      <div className="pointer-events-none absolute bottom-3 right-3 z-50 flex flex-col items-end gap-2">
        {legend && <Legend />}
        <div className="flex items-center gap-2">
          <button type="button" data-map3d-legend-toggle="" aria-pressed={legend} onClick={() => setLegend((on) => !on)} className={overlayButton} title="What the shapes and colors mean">
            <Info size={12} />
            Legend
          </button>
        </div>
      </div>
    </div>
  );
}
