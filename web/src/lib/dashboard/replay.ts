/** Replay scrubber (SPEC §11): where a tester was at time t, and what they had said by then. Pure. */
import type { TimelineResponse } from '@afterplay/shared';
import { PATH_GAP_SEC, TELEPORT_UNITS } from './map.ts';

type Session = TimelineResponse['sessions'][number];

const last = (xs: number[]): number => xs.reduce((a, b) => Math.max(a, b), 0);

export function sessionLength(s: Session): number {
  return last([...s.positions.map((p) => p[0]), ...s.events.map((e) => e.t), ...s.utterances.map((u) => u.tEnd)]);
}

/** Respawn times of a session: the dot jumps there instead of sliding. */
export const respawnTimes = (s: Session): number[] => s.events.filter((e) => e.type === 'respawn').map((e) => e.t);

/**
 * Position at t, linearly between samples. Before the first sample: none. Between two samples more
 * than PATH_GAP_SEC apart, across a teleport or across a respawn, it holds the earlier one.
 */
export function positionAt(positions: [number, number, number][], t: number, respawns: number[] = []): { x: number; y: number } | null {
  if (positions.length === 0 || t < (positions[0]?.[0] ?? 0)) return null;
  let lo = 0;
  let hi = positions.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((positions[mid]?.[0] ?? 0) <= t) lo = mid;
    else hi = mid - 1;
  }
  const a = positions[lo];
  const b = positions[lo + 1];
  if (!a) return null;
  if (!b) return { x: a[1], y: a[2] };
  const respawned = respawns.some((r) => r > a[0] && r <= b[0]);
  if (respawned || b[0] - a[0] > PATH_GAP_SEC || Math.hypot(b[1] - a[1], b[2] - a[2]) > TELEPORT_UNITS) return { x: a[1], y: a[2] };
  const k = (t - a[0]) / (b[0] - a[0]);
  return { x: a[1] + (b[1] - a[1]) * k, y: a[2] + (b[2] - a[2]) * k };
}

/** Transcript lines started by t, newest last; `current` is true while the line is being said. */
export function linesBy(s: Session, t: number, max = 4): { id: string; t: number; text: string; current: boolean }[] {
  return s.utterances
    .filter((u) => u.tStart <= t)
    .slice(-max)
    .map((u) => ({ id: u.id, t: u.tStart, text: u.text, current: t <= u.tEnd }));
}
