/**
 * Stable finding keys (Day 5 decisions design). Re-running synthesis replaces clusters and
 * findings, so decisions hang off a key that means "the same friction" across runs:
 *   zone clusters     'zone:<zone_id>'
 *   hotspot clusters  'hotspot:<x>,<y>', the centroid where the hotspot first appeared. A later
 *                     run reuses the nearest known hotspot key within DBSCAN_EPS_PX of the new
 *                     centroid; each key goes to at most one cluster per run.
 * Deterministic: same clusters and known keys give the same keys.
 */
import { DBSCAN_EPS_PX } from '../config';

export type KeyedCluster = { kind: 'zone' | 'hotspot'; zoneId: string | null; cx: number | null; cy: number | null };

/** A hotspot key seen before, at its latest known position. */
export type KnownHotspot = { key: string; cx: number; cy: number };

/** The anchor written into a hotspot key, or null if `key` is not one. */
export function hotspotAnchor(key: string): { cx: number; cy: number } | null {
  const m = /^hotspot:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:#\d+)?$/.exec(key);
  return m ? { cx: Number(m[1]), cy: Number(m[2]) } : null;
}

/** Keys for `clusters` (given highest impact first), reusing `known` hotspot keys when close. */
export function assignFindingKeys(clusters: KeyedCluster[], known: KnownHotspot[], eps: number = DBSCAN_EPS_PX): string[] {
  const used = new Set<string>();
  return clusters.map((c) => {
    if (c.kind === 'zone' || c.cx === null || c.cy === null) {
      const key = c.zoneId ? `zone:${c.zoneId}` : `hotspot:unplaced`;
      return unique(key, used);
    }
    const { cx, cy } = c;
    let best: KnownHotspot | null = null;
    let bestDist = Infinity;
    for (const k of known) {
      if (used.has(k.key)) continue;
      const d = Math.hypot(k.cx - cx, k.cy - cy);
      if (d <= eps && (d < bestDist || (d === bestDist && best !== null && k.key < best.key))) {
        best = k;
        bestDist = d;
      }
    }
    if (best) {
      used.add(best.key);
      return best.key;
    }
    return unique(`hotspot:${Math.round(cx)},${Math.round(cy)}`, used);
  });
}

function unique(key: string, used: Set<string>): string {
  let candidate = key;
  for (let i = 2; used.has(candidate); i++) candidate = `${key}#${i}`;
  used.add(candidate);
  return candidate;
}
