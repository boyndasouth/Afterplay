/**
 * Key figures for the dashboard (SPEC §11): finished, quit, deaths, median finish time, seconds
 * stuck. Computed here instead of in the browser with DuckDB-WASM (SPEC §14 cut order): the wasm
 * bundle is ~36 MB, over the 25 MiB Workers Static Assets file limit. Pure: no I/O.
 *
 * "Stuck" uses the pipeline's own idle signal (extractSignals, idle stretches >= IDLE_MIN_SEC), so
 * the figure and the findings agree on what counts.
 */
import type { KeyFigures, SessionResult } from '@afterplay/shared';
import { extractSignals, type EventRow } from '../pipeline/signals';

export type SessionFacts = {
  result: SessionResult;
  /** Session-clock seconds when the level was completed; null unless finished. */
  finishSec: number | null;
  deaths: number;
  stuckSec: number;
};

function dataOf(ev: EventRow): Record<string, unknown> {
  if (!ev.data) return {};
  try {
    const parsed: unknown = JSON.parse(ev.data);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Facts for ONE session from its events (any order). */
export function sessionFacts(events: EventRow[]): SessionFacts {
  let finishSec: number | null = null;
  let quit = false;
  let deaths = 0;
  for (const ev of events) {
    if (ev.type === 'death') deaths++;
    else if (ev.type === 'quit') quit = true;
    else if (ev.type === 'level_end') {
      const d = dataOf(ev);
      if (d['result'] === 'complete') {
        // The addon's level_end duration is measured from level_start; fall back to the clock.
        const duration = d['duration'];
        const sec = typeof duration === 'number' && Number.isFinite(duration) ? duration : ev.t;
        finishSec = finishSec === null ? sec : Math.min(finishSec, sec);
      } else if (d['result'] === 'quit') quit = true;
    }
  }
  const stuckSec = extractSignals(events)
    .filter((s) => s.kind === 'idle')
    .reduce((sum, s) => sum + s.secondsLost, 0);
  return {
    result: finishSec !== null ? 'finished' : quit ? 'quit' : 'unfinished',
    finishSec: finishSec === null ? null : round1(finishSec),
    deaths,
    stuckSec: round1(stuckSec),
  };
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = values.toSorted((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const v = s.length % 2 === 1 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
  return round1(v);
}

export function keyFigures(facts: SessionFacts[]): KeyFigures {
  return {
    sessions: facts.length,
    finished: facts.filter((f) => f.result === 'finished').length,
    quit: facts.filter((f) => f.result === 'quit').length,
    deaths: facts.reduce((n, f) => n + f.deaths, 0),
    medianFinishSec: median(facts.flatMap((f) => (f.finishSec === null ? [] : [f.finishSec]))),
    secondsStuck: round1(facts.reduce((n, f) => n + f.stuckSec, 0)),
  };
}
