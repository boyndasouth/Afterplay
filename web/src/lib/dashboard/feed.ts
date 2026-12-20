/**
 * The feed (SPEC §11): Telemetry and Think-aloud tabs, by session time, labeled T1…Tn only. A
 * selected finding filters it to its zone (or, for an unlabeled hotspot, to the items it cites).
 * Event lines are fixed phrases built from the event's own fields. Pure.
 */
import type { Finding, MapZone, TimelineEvent, TimelineResponse } from '@afterplay/shared';
import { seconds, zoneName } from './format.ts';

export type FeedTab = 'telemetry' | 'thinkaloud';
export type FeedItem = { id: string; label: string; t: number; text: string; kind: string; zone: string | null; cited: boolean };
export type FeedFilter = { zoneId: string | null; citations: string[] } | null;

export function filterFor(finding: Finding | null): FeedFilter {
  if (!finding) return null;
  return { zoneId: finding.cluster.zoneId, citations: finding.citations };
}

/** Turns one event into a short line, e.g. "died (fell)" or "idle 14 s". */
export function describeEvent(e: TimelineEvent, zones: MapZone[]): string {
  const d = e.data ?? {};
  const str = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : null);
  const num = (k: string) => (typeof d[k] === 'number' ? (d[k] as number) : null);
  const zone = zoneName(e.zoneId, zones);
  switch (e.type) {
    case 'session_start':
      return 'session started';
    case 'level_start':
      return `level started${str('level_id') ? ` (${str('level_id')})` : ''}`;
    case 'level_end':
      return str('result') === 'complete' ? 'finished the level' : 'left the level';
    case 'zone_enter':
      return `entered ${zone ?? 'a zone'}`;
    case 'zone_exit':
      return `left ${zone ?? 'a zone'}`;
    case 'idle_start':
      return 'stopped moving';
    case 'idle_end': {
      const sec = num('duration');
      return sec === null ? 'moved again' : `moved again after ${seconds(sec)} idle`;
    }
    case 'death':
      return str('cause') ? `died (${str('cause')})` : 'died';
    case 'respawn':
      return 'respawned';
    case 'checkpoint':
      return `checkpoint ${str('checkpoint_id') ?? ''}`.trim();
    case 'quit':
      return str('reason') ? `quit (${str('reason')})` : 'quit';
    case 'custom':
      return str('name') ?? 'custom event';
    case 'pos':
      return 'position';
  }
}

function matches(filter: FeedFilter, id: string, zoneId: string | null): boolean {
  if (!filter) return true;
  if (filter.zoneId) return zoneId === filter.zoneId;
  return filter.citations.includes(id);
}

export function buildFeed(timeline: TimelineResponse | null, tab: FeedTab, filter: FeedFilter, zones: MapZone[]): FeedItem[] {
  if (!timeline) return [];
  const cited = new Set(filter?.citations ?? []);
  const items: FeedItem[] = [];
  for (const s of timeline.sessions) {
    if (tab === 'telemetry') {
      for (const e of s.events) {
        if (!matches(filter, e.id, e.zoneId)) continue;
        items.push({
          id: e.id,
          label: s.label,
          t: e.t,
          text: describeEvent(e, zones),
          kind: e.type,
          zone: zoneName(e.zoneId, zones),
          cited: cited.has(e.id),
        });
      }
    } else {
      for (const u of s.utterances) {
        if (!matches(filter, u.id, u.zoneId)) continue;
        items.push({ id: u.id, label: s.label, t: u.tStart, text: u.text, kind: 'utterance', zone: zoneName(u.zoneId, zones), cited: cited.has(u.id) });
      }
    }
  }
  // By session time; testers in label order at the same second.
  return items.toSorted((a, b) => a.t - b.t || Number(a.label.slice(1)) - Number(b.label.slice(1)) || a.id.localeCompare(b.id));
}

/** The finding's cited quotes, with who said them and when. */
export function citedQuotes(finding: Finding, timeline: TimelineResponse | null): { label: string; t: number; text: string }[] {
  if (!timeline) return [];
  const ids = new Set(finding.citations);
  return timeline.sessions.flatMap((s) => s.utterances.filter((u) => ids.has(u.id)).map((u) => ({ label: s.label, t: u.tStart, text: u.text })));
}

/** The finding's cited events, as feed lines. */
export function citedEvents(finding: Finding, timeline: TimelineResponse | null, zones: MapZone[]): FeedItem[] {
  if (!timeline) return [];
  const ids = new Set(finding.citations);
  return timeline.sessions
    .flatMap((s) =>
      s.events
        .filter((e) => ids.has(e.id))
        .map((e) => ({ id: e.id, label: s.label, t: e.t, text: describeEvent(e, zones), kind: e.type, zone: zoneName(e.zoneId, zones), cited: true })),
    )
    .toSorted((a, b) => Number(a.label.slice(1)) - Number(b.label.slice(1)) || a.t - b.t);
}
