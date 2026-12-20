/**
 * Stage 5 fallback (CLAUDE.md "Validate, then trust"): when the LLM reply fails validation twice,
 * or the model is gone, the finding is built from the cluster stats alone. No model, no
 * hypothesis: the text only restates numbers and cites the evidence, so it always validates.
 */
import type { FindingDraft, Severity } from '@afterplay/shared';
import type { WriteupEvidence } from './evidence';

export const TEMPLATE_VERSION = 'template';
export const TEMPLATE_MODEL = 'template';

/** Citations: up to 8 events and 2 quotes, in evidence order. */
const TEMPLATE_EVENT_CITATIONS = 8;
const TEMPLATE_QUOTE_CITATIONS = 2;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Same rule the prompt gives the model (writeup.v2 rule 9), computed here. */
export function templateSeverity(ev: WriteupEvidence): Severity {
  const c = ev.cluster;
  if (c.signals.quit > 0 || (c.testers_affected * 2 >= c.sessions_total && c.seconds_lost >= 60)) return 'high';
  if (c.seconds_lost < 20) return 'low';
  return 'medium';
}

/** "Deaths and idling", from the signal kinds present (no numbers, so the title always validates). */
export function templateFriction(ev: WriteupEvidence): string {
  const s = ev.cluster.signals;
  const kinds = [s.death ? 'deaths' : null, s.idle ? 'idling' : null, s.quit ? 'quits' : null, s.backtrack ? 'backtracking' : null].filter(
    (k): k is string => k !== null,
  );
  const text = kinds.length > 1 ? `${kinds.slice(0, -1).join(', ')} and ${kinds.at(-1)}` : (kinds[0] ?? 'stalls');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Coordinates are left out on purpose: the summary may only state cluster stats (stage 5 rule 4). */
export function templateFinding(ev: WriteupEvidence): FindingDraft {
  const c = ev.cluster;
  const place = c.zone_id ? `zone ${c.zone_id}` : 'an unlabeled spot (see the map)';
  const parts = [
    c.signals.death ? plural(c.signals.death, 'death', 'deaths') : null,
    c.signals.idle ? plural(c.signals.idle, 'idle stretch', 'idle stretches') : null,
    c.signals.quit ? plural(c.signals.quit, 'quit', 'quits') : null,
    c.signals.backtrack ? plural(c.signals.backtrack, 'backtrack', 'backtracks') : null,
  ].filter((p): p is string => p !== null);
  const citations = [
    ...ev.events.slice(0, TEMPLATE_EVENT_CITATIONS).map((e) => e.id),
    ...ev.quotes.slice(0, TEMPLATE_QUOTE_CITATIONS).map((q) => q.id),
  ];
  return {
    title: `${templateFriction(ev)} ${c.zone_id ? `in ${c.zone_id}` : 'at an unlabeled spot'}`,
    summary:
      `${c.testers_affected} of ${c.sessions_total} testers hit friction in ${place}: ` +
      `${parts.join(', ') || 'no signals'}, ${c.seconds_lost} seconds lost.`,
    possible_cause: 'No cause suggested: the AI write-up did not pass validation. The cited evidence may show what happened.',
    ask_next: 'What were you trying to do here, and what made it hard?',
    severity: templateSeverity(ev),
    citations,
  };
}
