/**
 * Stage 4 input (SPEC §10): the structured evidence for one cluster. This is everything the LLM
 * sees: cluster stats, the cluster's friction events (id, tester label, type, time, cause) and at
 * most MAX_EVIDENCE_QUOTES think-aloud quotes. No raw logs, positions, session ids or anything
 * that identifies a tester beyond their T-label (CLAUDE.md privacy rules).
 */
import { MAX_EVIDENCE_EVENTS, MAX_EVIDENCE_QUOTES, MAX_QUOTE_CHARS } from '../config';
import type { SignalKind } from './signals';

export type EvidenceEvent = { id: string; tester: string; type: string; t: number; cause?: string };
export type EvidenceQuote = { id: string; tester: string; t: number; text: string };

export type WriteupEvidence = {
  cluster: {
    kind: 'zone' | 'hotspot';
    zone_id: string | null;
    scene_node: string | null;
    testers_affected: number;
    sessions_total: number;
    seconds_lost: number;
    signals: Record<SignalKind, number>;
  };
  events: EvidenceEvent[];
  quotes: EvidenceQuote[];
};

export type ClusterRow = {
  id: string;
  playtest_id: string;
  kind: 'zone' | 'hotspot';
  zone_id: string | null;
  testers_affected: number;
  seconds_lost: number;
  impact: number;
  signals: string;
  evidence: string;
};

type EventEvidenceRow = { id: string; type: string; t: number; node_path: string | null; data: string | null; tester: string };
type QuoteEvidenceRow = { id: string; t: number; text: string | null; tester: string };

const round1 = (v: number) => Math.round(v * 10) / 10;

/** `data.cause` if it is a short string (designer-defined, e.g. "fell"); nothing else from data. */
function causeOf(data: string | null): string | undefined {
  if (!data) return undefined;
  try {
    const parsed: unknown = JSON.parse(data);
    if (parsed && typeof parsed === 'object' && 'cause' in parsed) {
      const cause = (parsed as { cause: unknown }).cause;
      if (typeof cause === 'string' && cause.length > 0 && cause.length <= 40) return cause;
    }
  } catch {
    // Malformed data is not evidence.
  }
  return undefined;
}

/** Up to `max` quotes, taken round-robin across testers so one talkative tester can't fill them. */
export function pickQuotes(quotes: EvidenceQuote[], max: number): EvidenceQuote[] {
  const byTester = new Map<string, EvidenceQuote[]>();
  for (const q of quotes.toSorted((a, b) => a.t - b.t)) {
    const list = byTester.get(q.tester) ?? [];
    list.push(q);
    byTester.set(q.tester, list);
  }
  const picked: EvidenceQuote[] = [];
  const lists = [...byTester.entries()].toSorted(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }));
  for (let i = 0; picked.length < max; i++) {
    let any = false;
    for (const [, list] of lists) {
      const q = list[i];
      if (!q) continue;
      any = true;
      if (picked.length < max) picked.push(q);
    }
    if (!any) break;
  }
  return picked.toSorted((a, b) => a.tester.localeCompare(b.tester, 'en', { numeric: true }) || a.t - b.t);
}

/** Builds the evidence for `cluster` from D1 (two reads, both bounded by the cluster's ids). */
export async function loadEvidence(db: D1Database, cluster: ClusterRow): Promise<WriteupEvidence> {
  const ids = cluster.evidence;
  const [eventsRes, quotesRes, totalRes] = await db.batch([
    db.prepare(
      `SELECT e.id, e.type, e.t, e.node_path, e.data, s.tester_label AS tester
         FROM json_each(?1) AS j JOIN events e ON e.id = j.value JOIN sessions s ON s.id = e.session_id
        ORDER BY j.key`,
    ).bind(ids),
    db.prepare(
      `SELECT u.id, u.t_start AS t, u.text, s.tester_label AS tester
         FROM json_each(?1) AS j JOIN utterances u ON u.id = j.value JOIN sessions s ON s.id = u.session_id
        ORDER BY j.key`,
    ).bind(ids),
    db.prepare(`SELECT COUNT(*) AS n FROM sessions WHERE playtest_id = ?1 AND status = 'processed'`).bind(cluster.playtest_id),
  ]);
  const eventRows = (eventsRes?.results ?? []) as EventEvidenceRow[];
  const quoteRows = (quotesRes?.results ?? []) as QuoteEvidenceRow[];
  const sessionsTotal = ((totalRes?.results ?? [])[0] as { n: number } | undefined)?.n ?? 0;

  const events: EvidenceEvent[] = eventRows.slice(0, MAX_EVIDENCE_EVENTS).map((e) => {
    const ev: EvidenceEvent = { id: e.id, tester: e.tester, type: e.type, t: round1(e.t) };
    const cause = causeOf(e.data);
    if (cause) ev.cause = cause;
    return ev;
  });
  const quotes = pickQuotes(
    quoteRows
      .filter((q) => q.text && q.text.trim())
      .map((q) => ({ id: q.id, tester: q.tester, t: round1(q.t), text: (q.text ?? '').trim().slice(0, MAX_QUOTE_CHARS) })),
    MAX_EVIDENCE_QUOTES,
  );

  return {
    cluster: {
      kind: cluster.kind,
      zone_id: cluster.zone_id,
      scene_node: eventRows.find((e) => e.node_path)?.node_path ?? null,
      testers_affected: cluster.testers_affected,
      sessions_total: sessionsTotal,
      seconds_lost: cluster.seconds_lost,
      signals: JSON.parse(cluster.signals) as Record<SignalKind, number>,
    },
    events,
    quotes,
  };
}
