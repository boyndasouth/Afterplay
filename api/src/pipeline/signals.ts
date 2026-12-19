/**
 * Friction signals per session (SPEC §10 stage 3). Pure and deterministic: no LLM, no I/O.
 *   idle       idle_start → idle_end stretches of at least IDLE_MIN_SEC
 *   death      each death event (charged DEATH_PENALTY_SEC)
 *   quit       the quit event (no seconds charged; still evidence)
 *   backtrack  re-entering a zone already left, with no checkpoint (or death/respawn, which
 *              teleport the player) in between; charged the time away from that zone
 */
import { BACKTRACK_MIN_SEC, DEATH_PENALTY_SEC, IDLE_MIN_SEC, RESPAWN_EXIT_GRACE_SEC } from '../config';

/** The columns of `events` the pipeline reads. `data` is the stored JSON text. */
export type EventRow = {
  id: string;
  session_id: string;
  t: number;
  type: string;
  x: number | null;
  y: number | null;
  zone_id: string | null;
  data: string | null;
};

export type SignalKind = 'idle' | 'death' | 'quit' | 'backtrack';

export type Signal = {
  kind: SignalKind;
  sessionId: string;
  /** The event an utterance links to and a finding cites first. */
  primaryEventId: string;
  /** Every event id that backs this signal (e.g. idle_start and idle_end). */
  eventIds: string[];
  tStart: number;
  tEnd: number;
  secondsLost: number;
  /** Zone the signal is grouped under; for a backtrack, the zone the player turned around in. */
  zoneId: string | null;
  x: number | null;
  y: number | null;
};

/** Event types the pipeline loads (everything but 'pos', which lives in `positions`). */
export const PIPELINE_EVENT_TYPES = [
  'idle_start',
  'idle_end',
  'death',
  'respawn',
  'quit',
  'zone_enter',
  'zone_exit',
  'checkpoint',
  'level_start',
] as const;

function dataNumber(ev: EventRow, key: string): number | null {
  if (!ev.data) return null;
  try {
    const parsed: unknown = JSON.parse(ev.data);
    if (parsed && typeof parsed === 'object' && key in parsed) {
      const v: unknown = (parsed as Record<string, unknown>)[key];
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    }
  } catch {
    // Stored data was validated as JSON on ingest; treat anything else as absent.
  }
  return null;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Signals for ONE session. `events` may be in any order. */
export function extractSignals(events: EventRow[]): Signal[] {
  const sorted = events.toSorted((a, b) => a.t - b.t || a.id.localeCompare(b.id));
  const signals: Signal[] = [];
  const lastT = sorted[sorted.length - 1]?.t ?? 0;

  let idleStart: EventRow | null = null;
  // Backtracks: zone -> its last zone_exit since the last checkpoint/teleport, in exit order.
  let exits = new Map<string, EventRow>();
  let respawnT = -Infinity;

  const pushIdle = (start: EventRow | null, end: EventRow | null, duration: number) => {
    const anchor = start ?? end;
    if (!anchor || duration < IDLE_MIN_SEC) return;
    const tEnd = end?.t ?? anchor.t + duration;
    signals.push({
      kind: 'idle',
      sessionId: anchor.session_id,
      primaryEventId: anchor.id,
      eventIds: [start?.id, end?.id].filter((id): id is string => id !== undefined),
      tStart: round1(tEnd - duration),
      tEnd,
      secondsLost: round1(duration),
      zoneId: start?.zone_id ?? end?.zone_id ?? null,
      x: anchor.x,
      y: anchor.y,
    });
  };

  for (const ev of sorted) {
    switch (ev.type) {
      case 'idle_start':
        idleStart = ev;
        break;
      case 'idle_end': {
        const duration = dataNumber(ev, 'duration') ?? (idleStart ? ev.t - idleStart.t : 0);
        pushIdle(idleStart, ev, duration);
        idleStart = null;
        break;
      }
      case 'death':
      case 'quit':
        signals.push({
          kind: ev.type,
          sessionId: ev.session_id,
          primaryEventId: ev.id,
          eventIds: [ev.id],
          tStart: ev.t,
          tEnd: ev.t,
          secondsLost: ev.type === 'death' ? DEATH_PENALTY_SEC : 0,
          zoneId: ev.zone_id,
          x: ev.x,
          y: ev.y,
        });
        if (ev.type === 'death') exits = new Map();
        break;
      case 'respawn':
        respawnT = ev.t;
        exits = new Map();
        break;
      case 'checkpoint':
      case 'level_start':
        exits = new Map();
        break;
      case 'zone_exit':
        // The addon reports the teleport out of a zone as an exit; that is not the player leaving.
        if (ev.zone_id && ev.t - respawnT > RESPAWN_EXIT_GRACE_SEC) {
          exits.delete(ev.zone_id);
          exits.set(ev.zone_id, ev); // re-insert so Map order is exit order
        }
        break;
      case 'zone_enter': {
        const zone = ev.zone_id;
        const left = zone ? exits.get(zone) : undefined;
        if (!zone || !left) break;
        const away = ev.t - left.t;
        if (away >= BACKTRACK_MIN_SEC) {
          // The zone the player turned around in: the latest other zone exited since leaving this one.
          let turnaround: string = zone;
          for (const [z, exit] of exits) if (z !== zone && exit.t >= left.t) turnaround = z;
          signals.push({
            kind: 'backtrack',
            sessionId: ev.session_id,
            primaryEventId: ev.id,
            eventIds: [left.id, ev.id],
            tStart: left.t,
            tEnd: ev.t,
            secondsLost: round1(away),
            zoneId: turnaround,
            x: ev.x,
            y: ev.y,
          });
        }
        exits.delete(zone);
        break;
      }
      default:
        break;
    }
  }
  // Still idle when the session ended: count the stretch up to the last event.
  if (idleStart) pushIdle(idleStart, null, lastT - idleStart.t);
  return signals.toSorted((a, b) => a.tStart - b.tStart || a.primaryEventId.localeCompare(b.primaryEventId));
}
