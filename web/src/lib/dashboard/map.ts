/**
 * Map layers (SPEC §11): tester paths, confusion heat (idle), deaths, and zone outlines, in game
 * world coordinates (Godot 2D: y down, same as SVG). Pure: the component only draws the result.
 */
import type { DashboardResponse, TimelineResponse, WorldRect } from '@afterplay/shared';

/** Samples further apart than this in time start a new path segment (tab hidden, pause). */
export const PATH_GAP_SEC = 2.5;
/** A jump longer than this between two samples is a teleport (respawn), not movement. */
export const TELEPORT_UNITS = 400;
const WORLD_PAD = 64;

export type PathLayer = { label: string; d: string; samples: number };
export type HeatPoint = { label: string; x: number; y: number; sec: number; r: number; t: number; zoneId: string | null };
export type DeathMark = { label: string; x: number; y: number; t: number; cause: string | null; zoneId: string | null };
export type ZoneOutline = {
  zoneId: string;
  name: string;
  /** The name, shortened with … to fit inside the outline (the full name is the tooltip). */
  label: string;
  rect: WorldRect;
  estimated: boolean;
  /** Selected finding's zone. */
  highlighted: boolean;
};
export type MapModel = {
  world: WorldRect;
  paths: PathLayer[];
  heat: HeatPoint[];
  deaths: DeathMark[];
  zones: ZoneOutline[];
  /** World units per screen-ish unit, so strokes and marks keep a readable size at any level size. */
  unit: number;
};

const r1 = (v: number) => Math.round(v * 10) / 10;

/** SVG path data for one tester; a time gap, a teleport or a respawn starts a new segment. */
export function pathData(positions: [number, number, number][], respawnTimes: number[] = []): string {
  const parts: string[] = [];
  let prev: [number, number, number] | null = null;
  let r = 0;
  const respawns = respawnTimes.toSorted((a, b) => a - b);
  for (const p of positions) {
    let jump = prev === null;
    if (prev) {
      while (r < respawns.length && (respawns[r] ?? Infinity) <= prev[0]) r++;
      const respawned = r < respawns.length && (respawns[r] ?? Infinity) <= p[0];
      jump = respawned || p[0] - prev[0] > PATH_GAP_SEC || Math.hypot(p[1] - prev[1], p[2] - prev[2]) > TELEPORT_UNITS;
    }
    parts.push(`${jump ? 'M' : 'L'}${r1(p[1])} ${r1(p[2])}`);
    prev = p;
  }
  return parts.join(' ');
}

/** Zone labels are 12 units tall with 6 units of padding each side; ~0.6 em per character. */
export function fitLabel(name: string, rectW: number, unit: number): string {
  const max = Math.floor((rectW - 12 * unit) / (0.6 * 12 * unit));
  if (name.length <= max) return name;
  return max >= 3 ? `${name.slice(0, max - 1).trimEnd()}…` : '';
}

/** Heat radius in world units: grows with the square root of the time spent idle. */
export function heatRadius(sec: number, unit: number): number {
  return r1(unit * (10 + 4 * Math.sqrt(Math.max(0, sec))));
}

function worldFrom(timeline: TimelineResponse): WorldRect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const add = (x: number | null, y: number | null) => {
    if (x === null || y === null) return;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };
  for (const s of timeline.sessions) {
    for (const p of s.positions) add(p[1], p[2]);
    for (const e of s.events) add(e.x, e.y);
  }
  if (minX === Infinity) return null;
  return { x: minX - WORLD_PAD, y: minY - WORLD_PAD, w: maxX - minX + 2 * WORLD_PAD, h: maxY - minY + 2 * WORLD_PAD };
}

export function buildMap(
  map: DashboardResponse['map'],
  timeline: TimelineResponse | null,
  highlightZone: string | null = null,
): MapModel | null {
  const world = map.world ?? (timeline ? worldFrom(timeline) : null);
  if (!world) return null;
  // ~1 screen unit when the map is drawn about 1000 px wide.
  const unit = Math.max(world.w, world.h * 2) / 1000;
  const sessions = timeline?.sessions ?? [];

  const paths = sessions
    .filter((s) => s.positions.length > 1)
    .map((s) => ({
      label: s.label,
      d: pathData(
        s.positions,
        s.events.filter((e) => e.type === 'respawn').map((e) => e.t),
      ),
      samples: s.positions.length,
    }));

  const heat: HeatPoint[] = [];
  const deaths: DeathMark[] = [];
  for (const s of sessions) {
    let start: (typeof s.events)[number] | null = null;
    for (const e of s.events) {
      if (e.type === 'idle_start') start = e;
      else if (e.type === 'idle_end') {
        const anchor = start ?? e;
        const d = e.data?.['duration'];
        const sec = typeof d === 'number' ? d : start ? e.t - start.t : 0;
        if (anchor.x !== null && anchor.y !== null && sec > 0) {
          heat.push({ label: s.label, x: anchor.x, y: anchor.y, sec: r1(sec), r: heatRadius(sec, unit), t: anchor.t, zoneId: anchor.zoneId ?? e.zoneId });
        }
        start = null;
      } else if (e.type === 'death' && e.x !== null && e.y !== null) {
        const cause = e.data?.['cause'];
        deaths.push({ label: s.label, x: e.x, y: e.y, t: e.t, cause: typeof cause === 'string' ? cause : null, zoneId: e.zoneId });
      }
    }
  }

  return {
    world,
    paths,
    // Biggest first so small heat spots draw on top and stay hoverable.
    heat: heat.toSorted((a, b) => b.sec - a.sec),
    deaths,
    zones: map.zones.map((z) => ({
      zoneId: z.zoneId,
      name: z.name,
      rect: z.rect,
      estimated: z.source === 'observed',
      label: fitLabel(z.name, z.rect.w, unit),
      highlighted: z.zoneId === highlightZone,
    })),
    unit,
  };
}
