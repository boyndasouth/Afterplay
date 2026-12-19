/**
 * DBSCAN (Ester et al., 1996) over 2D points, written out because it is ~40 lines and the
 * pipeline must stay deterministic. O(n²) neighbour search: fine for a playtest's few hundred
 * unzoned idle/death points. Visiting order is input order, so the same input gives the same labels.
 */
export type Point = { x: number; y: number };

export const NOISE = -1;

/** Returns one label per point: a cluster index from 0, or NOISE. */
export function dbscan(points: Point[], eps: number, minPts: number): number[] {
  const UNVISITED = -2;
  const labels: number[] = points.map(() => UNVISITED);
  const eps2 = eps * eps;
  const neighbours = (i: number): number[] => {
    const p = points[i];
    const out: number[] = [];
    if (!p) return out;
    points.forEach((q, j) => {
      const dx = p.x - q.x;
      const dy = p.y - q.y;
      if (dx * dx + dy * dy <= eps2) out.push(j); // includes i itself
    });
    return out;
  };

  let cluster = 0;
  for (let i = 0; i < points.length; i++) {
    if (labels[i] !== UNVISITED) continue;
    const seeds = neighbours(i);
    if (seeds.length < minPts) {
      labels[i] = NOISE;
      continue;
    }
    labels[i] = cluster;
    const queue = seeds.filter((j) => j !== i);
    for (let k = 0; k < queue.length; k++) {
      const j = queue[k];
      if (j === undefined) continue;
      if (labels[j] === NOISE) labels[j] = cluster; // border point
      if (labels[j] !== UNVISITED) continue;
      labels[j] = cluster;
      const more = neighbours(j);
      if (more.length >= minPts) for (const m of more) if (labels[m] === UNVISITED || labels[m] === NOISE) queue.push(m);
    }
    cluster++;
  }
  return labels;
}
