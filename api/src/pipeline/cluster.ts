/**
 * Stage 3: group friction signals across sessions and score them (SPEC §10). Deterministic.
 *   1. Labeled: one cluster per zone_id (designer-defined AfterplayZone).
 *   2. Unlabeled: DBSCAN over unzoned idle and death points (eps DBSCAN_EPS_PX, minPts
 *      DBSCAN_MIN_PTS), kept only if the points come from at least DBSCAN_MIN_TESTERS testers.
 * Unzoned quits and backtracks without a zone have no place to group and are left out.
 * impact = testers_affected × seconds_lost.
 */
import { DBSCAN_EPS_PX, DBSCAN_MIN_PTS, DBSCAN_MIN_TESTERS } from '../config';
import { NOISE, dbscan } from './dbscan';
import type { Signal, SignalKind } from './signals';

export type LinkedUtterance = { id: string; session_id: string; t_start: number; friction_event_id: string | null };

export type ClusterDraft = {
  kind: 'zone' | 'hotspot';
  zoneId: string | null;
  cx: number | null;
  cy: number | null;
  testersAffected: number;
  secondsLost: number;
  impact: number;
  signals: Record<SignalKind, number>;
  /** Event ids of every signal, then the ids of utterances aligned to those signals. */
  evidence: string[];
};

const round1 = (v: number) => Math.round(v * 10) / 10;

function summarize(
  kind: ClusterDraft['kind'],
  zoneId: string | null,
  members: Signal[],
  utterances: LinkedUtterance[],
): ClusterDraft {
  const ordered = members.toSorted(
    (a, b) => a.sessionId.localeCompare(b.sessionId) || a.tStart - b.tStart || a.primaryEventId.localeCompare(b.primaryEventId),
  );
  const counts: Record<SignalKind, number> = { idle: 0, death: 0, quit: 0, backtrack: 0 };
  let secondsLost = 0;
  let sx = 0;
  let sy = 0;
  let n = 0;
  const eventIds: string[] = [];
  for (const s of ordered) {
    counts[s.kind]++;
    secondsLost += s.secondsLost;
    if (s.x !== null && s.y !== null) {
      sx += s.x;
      sy += s.y;
      n++;
    }
    for (const id of s.eventIds) if (!eventIds.includes(id)) eventIds.push(id);
  }
  const linked = new Set(eventIds);
  const quotes = utterances
    .filter((u) => u.friction_event_id !== null && linked.has(u.friction_event_id))
    .toSorted((a, b) => a.session_id.localeCompare(b.session_id) || a.t_start - b.t_start)
    .map((u) => u.id);
  const testersAffected = new Set(ordered.map((s) => s.sessionId)).size;
  secondsLost = round1(secondsLost);
  return {
    kind,
    zoneId,
    cx: n ? round1(sx / n) : null,
    cy: n ? round1(sy / n) : null,
    testersAffected,
    secondsLost,
    impact: round1(testersAffected * secondsLost),
    signals: counts,
    evidence: [...eventIds, ...quotes],
  };
}

/** Clusters for a playtest, highest impact first. `signals` spans all processed sessions. */
export function clusterSignals(signals: Signal[], utterances: LinkedUtterance[]): ClusterDraft[] {
  const byZone = new Map<string, Signal[]>();
  const unzoned: (Signal & { x: number; y: number })[] = [];
  for (const s of signals) {
    if (s.zoneId) {
      const list = byZone.get(s.zoneId) ?? [];
      list.push(s);
      byZone.set(s.zoneId, list);
    } else if ((s.kind === 'idle' || s.kind === 'death') && s.x !== null && s.y !== null) {
      unzoned.push({ ...s, x: s.x, y: s.y });
    }
  }

  const drafts: ClusterDraft[] = [];
  for (const [zoneId, members] of byZone) drafts.push(summarize('zone', zoneId, members, utterances));

  // Stable input order for DBSCAN: by session, then time.
  const points = unzoned.toSorted((a, b) => a.sessionId.localeCompare(b.sessionId) || a.tStart - b.tStart);
  const labels = dbscan(points, DBSCAN_EPS_PX, DBSCAN_MIN_PTS);
  const groups = new Map<number, Signal[]>();
  labels.forEach((label, i) => {
    const s = points[i];
    if (label === NOISE || !s) return;
    const list = groups.get(label) ?? [];
    list.push(s);
    groups.set(label, list);
  });
  for (const members of groups.values()) {
    if (new Set(members.map((m) => m.sessionId)).size < DBSCAN_MIN_TESTERS) continue;
    drafts.push(summarize('hotspot', null, members, utterances));
  }

  return drafts.toSorted(
    (a, b) => b.impact - a.impact || b.testersAffected - a.testersAffected || (a.zoneId ?? '').localeCompare(b.zoneId ?? ''),
  );
}
