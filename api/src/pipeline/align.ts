/**
 * Stage 2: align speech with play (SPEC §10). Each utterance links to the nearest friction
 * signal within ±ALIGN_WINDOW_SEC and to the zone the player was in at its start. Pure.
 */
import { ALIGN_WINDOW_SEC } from '../config';
import type { Signal } from './signals';

export type UtteranceTime = { id: string; t_start: number };
export type PositionSample = { t: number; zone_id: string | null };

export type Alignment = { id: string; frictionEventId: string | null; zoneId: string | null };

/** Seconds from `t` to the signal: 0 inside an idle stretch or backtrack, else to the nearer end. */
export function distanceToSignal(t: number, s: Signal): number {
  if (t >= s.tStart && t <= s.tEnd) return 0;
  return Math.min(Math.abs(t - s.tStart), Math.abs(t - s.tEnd));
}

export function nearestSignal(t: number, signals: Signal[], window = ALIGN_WINDOW_SEC): Signal | null {
  let best: Signal | null = null;
  let bestD = Infinity;
  for (const s of signals) {
    const d = distanceToSignal(t, s);
    // Strictly closer wins, so ties keep the earlier signal (signals come sorted by tStart).
    if (d <= window && d < bestD) {
      best = s;
      bestD = d;
    }
  }
  return best;
}

/** Zone of the latest position sample at or before `t` (the first sample if speech came first). */
export function zoneAt(t: number, positions: PositionSample[]): string | null {
  if (positions.length === 0) return null;
  let lo = 0;
  let hi = positions.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((positions[mid]?.t ?? Infinity) <= t) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return positions[Math.max(found, 0)]?.zone_id ?? null;
}

/** `positions` must be sorted by t (the SQL orders them). */
export function alignUtterances(utterances: UtteranceTime[], signals: Signal[], positions: PositionSample[]): Alignment[] {
  return utterances.map((u) => ({
    id: u.id,
    frictionEventId: nearestSignal(u.t_start, signals)?.primaryEventId ?? null,
    zoneId: zoneAt(u.t_start, positions),
  }));
}
