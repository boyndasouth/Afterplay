/**
 * Map geometry for the dashboard: zone outlines and the world area to draw. Pure: no I/O.
 *
 * Zone rectangles come from the map manifest (maps/{playtestId}.json, written by the addon's
 * command-line capture tool) when there is one. Otherwise they are estimated from where testers
 * were while inside each zone (positions.zone_id), padded, and marked source 'observed'.
 */
import type { MapManifest, MapZone, WorldRect } from '@afterplay/shared';

export type ZonePoint = { zoneId: string; x: number; y: number };
export type ZoneLabel = { zoneId: string; name: string | null; sceneNode: string | null };

/** Padding around observed zone extents and the observed world, in game units. */
export const OBSERVED_ZONE_PAD = 24;
export const OBSERVED_WORLD_PAD = 64;

const round1 = (v: number) => Math.round(v * 10) / 10;

export function boundsOf(points: { x: number; y: number }[], pad: number): WorldRect | null {
  if (points.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  if (minX === Infinity) return null;
  return { x: round1(minX - pad), y: round1(minY - pad), w: round1(maxX - minX + 2 * pad), h: round1(maxY - minY + 2 * pad) };
}

/** Zones from the manifest, with names from telemetry when the manifest has none. */
export function manifestZones(manifest: MapManifest, labels: ZoneLabel[]): MapZone[] {
  const byId = new Map(labels.map((l) => [l.zoneId, l]));
  return manifest.zones.map((z) => ({
    zoneId: z.zone_id,
    name: z.display_name || byId.get(z.zone_id)?.name || z.zone_id,
    sceneNode: z.node_path ?? byId.get(z.zone_id)?.sceneNode ?? null,
    rect: { x: z.x, y: z.y, w: z.w, h: z.h },
    source: 'manifest' as const,
  }));
}

/** Zones estimated from tester positions inside each zone. */
export function observedZones(points: ZonePoint[], labels: ZoneLabel[]): MapZone[] {
  const byZone = new Map<string, ZonePoint[]>();
  for (const p of points) {
    const list = byZone.get(p.zoneId);
    if (list) list.push(p);
    else byZone.set(p.zoneId, [p]);
  }
  const byId = new Map(labels.map((l) => [l.zoneId, l]));
  const zones: MapZone[] = [];
  for (const [zoneId, pts] of byZone) {
    const rect = boundsOf(pts, OBSERVED_ZONE_PAD);
    if (!rect) continue;
    const label = byId.get(zoneId);
    zones.push({ zoneId, name: label?.name || zoneId, sceneNode: label?.sceneNode ?? null, rect, source: 'observed' });
  }
  return zones.toSorted((a, b) => a.rect.x - b.rect.x || a.zoneId.localeCompare(b.zoneId));
}

export function mapGeometry(
  manifest: MapManifest | null,
  points: ZonePoint[],
  allPoints: { x: number; y: number }[],
  labels: ZoneLabel[],
): { world: WorldRect | null; zones: MapZone[] } {
  if (manifest) return { world: manifest.world, zones: manifestZones(manifest, labels) };
  return { world: boundsOf(allPoints, OBSERVED_WORLD_PAD), zones: observedZones(points, labels) };
}
