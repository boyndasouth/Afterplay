/** Dashboard data shaping: headline, tally, pipeline strip, map layers, feed and replay. */
import { describe, expect, it } from 'vitest';
import type { DashboardResponse, DashboardSession, Finding, FindingsResponse, MapZone, TimelineEvent, TimelineResponse } from '@afterplay/shared';
import { buildFeed, citedQuotes, describeEvent, filterFor } from './feed.ts';
import { clock, midSentence } from './format.ts';
import { buildMap, fitLabel, pathData } from './map.ts';
import { budgetMessage, pipelineStrip } from './pipeline.ts';
import { linesBy, positionAt, respawnTimes, sessionLength } from './replay.ts';
import { decisionTally, dominantSignal, headline } from './summary.ts';

const ULID = (n: number) => String(n).padStart(26, '0');
const evtId = (n: number) => `evt_${ULID(n)}`;
const uttId = (n: number) => `utt_${ULID(n)}`;

function ev(n: number, t: number, type: TimelineEvent['type'], extra: Partial<TimelineEvent> = {}): TimelineEvent {
  return { id: evtId(n), t, type, x: null, y: null, zoneId: null, nodePath: null, data: null, ...extra };
}

function finding(over: Omit<Partial<Finding>, 'cluster'> & { cluster?: Partial<Finding['cluster']> } = {}): Finding {
  const { cluster, ...rest } = over;
  return {
    id: `fnd_${ULID(1)}`,
    playtestId: `pt_${ULID(1)}`,
    clusterId: `cl_${ULID(1)}`,
    findingKey: 'zone:bridge',
    rank: 0,
    title: 'Repeated falls on bridge',
    summary: 's',
    possibleCause: 'c',
    askNext: 'a',
    severity: 'high',
    citations: [evtId(1)],
    model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    promptVersion: 'writeup.v2',
    usedTemplate: false,
    createdAt: 0,
    decision: null,
    ...rest,
    cluster: {
      kind: 'zone',
      zoneId: 'bridge',
      sceneNode: 'Level2/Zones/Bridge',
      cx: null,
      cy: null,
      testersAffected: 3,
      sessionsTotal: 3,
      secondsLost: 40,
      impact: 120,
      signals: { idle: 0, death: 4, quit: 0, backtrack: 0 },
      ...cluster,
    },
  };
}

const ZONES: MapZone[] = [
  { zoneId: 'bridge', name: 'Moving-platform bridge', sceneNode: 'Level2/Zones/Bridge', rect: { x: 1500, y: 200, w: 900, h: 600 }, source: 'manifest' },
  { zoneId: 'start_area', name: 'Start', sceneNode: null, rect: { x: 0, y: 200, w: 600, h: 600 }, source: 'observed' },
];
const zoneLabel = (id: string) => ZONES.find((z) => z.zoneId === id)?.name ?? id;

const TIMELINE: TimelineResponse = {
  sessions: [
    {
      label: 'T1',
      events: [
        ev(1, 10, 'death', { zoneId: 'bridge', x: 1950, y: 600, data: { cause: 'fell' } }),
        ev(2, 10.7, 'respawn', { x: 1600, y: 560 }),
        ev(3, 20, 'idle_start', { zoneId: 'bridge', x: 1900, y: 480 }),
        ev(4, 34, 'idle_end', { zoneId: 'bridge', x: 1900, y: 480, data: { duration: 14 } }),
      ],
      positions: [
        [0, 100, 560],
        [0.5, 140, 560],
        [1, 180, 560],
        [9.5, 1940, 590], // 8.5 s gap: new segment
        [10, 1950, 600],
        [11, 1600, 560], // respawn at 10.7: new segment
        [11.5, 1630, 560],
      ],
      utterances: [{ id: uttId(1), tStart: 12, tEnd: 15, text: 'that platform is too fast', zoneId: 'bridge' }],
    },
    {
      label: 'T2',
      events: [
        ev(11, 5, 'zone_enter', { zoneId: 'start_area', data: { display_name: 'Start' } }),
        ev(12, 10, 'death', { zoneId: 'bridge', x: 1960, y: 600, data: { cause: 'fell' } }),
      ],
      positions: [],
      utterances: [],
    },
    {
      label: 'T10',
      events: [ev(21, 10, 'death', { zoneId: 'bridge', x: 1970, y: 600, data: { cause: 'spikes' } })],
      positions: [],
      utterances: [],
    },
  ],
};

describe('headline', () => {
  it('counts the testers who died in the zone and says they fell when most deaths were falls', () => {
    expect(headline([finding()], zoneLabel, TIMELINE)).toBe('3 of 3 testers fell at the moving-platform bridge');
  });

  it('uses the finding stats without a timeline, and is honest about mixed signals', () => {
    expect(headline([finding()], zoneLabel, null)).toBe('3 of 3 testers died at the moving-platform bridge');
    const mixed = finding({ cluster: { signals: { idle: 3, death: 1, quit: 0, backtrack: 0 }, testersAffected: 2 } });
    expect(headline([mixed], zoneLabel, TIMELINE)).toBe('2 of 3 testers ran into trouble at the moving-platform bridge');
    const idle = finding({ cluster: { signals: { idle: 2, death: 0, quit: 0, backtrack: 0 }, testersAffected: 2, sessionsTotal: 6 } });
    expect(headline([idle], zoneLabel, TIMELINE)).toBe('2 of 6 testers got stuck at the moving-platform bridge');
  });

  it('handles one tester, hotspots and no findings', () => {
    const one = finding({ cluster: { testersAffected: 1, sessionsTotal: 1, zoneId: 'start_area', signals: { idle: 0, death: 0, quit: 1, backtrack: 0 } } });
    expect(headline([one], zoneLabel, TIMELINE)).toBe('1 of 1 tester quit at the start');
    const hot = finding({ cluster: { kind: 'hotspot', zoneId: null, cx: 1500, cy: 430, testersAffected: 2, signals: { idle: 2, death: 1, quit: 0, backtrack: 0 } } });
    expect(headline([hot], zoneLabel, TIMELINE)).toBe('2 of 3 testers ran into trouble at an unlabeled spot');
    expect(headline([], zoneLabel, TIMELINE)).toBe('No findings yet.');
  });

  it('picks the most frequent signal, deaths first on a tie', () => {
    expect(dominantSignal({ idle: 2, death: 2, quit: 0, backtrack: 0 })).toBe('death');
    expect(dominantSignal({ idle: 0, death: 0, quit: 0, backtrack: 1 })).toBe('backtrack');
    expect(dominantSignal({ idle: 0, death: 0, quit: 0, backtrack: 0 })).toBeNull();
    expect(midSentence('UFO bay')).toBe('UFO bay');
  });

  it('tallies decisions, open and stale', () => {
    const decided = (d: 'accepted' | 'rejected' | 'by_design', stale = false) =>
      finding({ decision: { decision: d, note: null, decidedAt: 1, stale } });
    expect(decisionTally([decided('accepted', true), decided('accepted'), decided('by_design'), finding()])).toEqual({
      accepted: 2,
      rejected: 0,
      by_design: 1,
      open: 1,
      stale: 1,
    });
  });
});

const session = (label: string, status: DashboardSession['status'], job: DashboardSession['job']): DashboardSession => ({
  label,
  status,
  consentAudio: true,
  startedAt: 0,
  endedAt: 1,
  result: 'finished',
  finishSec: 100,
  deaths: 0,
  stuckSec: 0,
  job,
});
const done = { stage: 'done', status: 'done' as const, nextRunAt: null };
const findings = (synthesis: FindingsResponse['synthesis'], list: Finding[] = []): FindingsResponse => ({
  playtestId: `pt_${ULID(1)}`,
  synthesis,
  findings: list,
});

describe('pipeline strip', () => {
  it('shows the budget reset in Central time, standard and daylight', () => {
    expect(budgetMessage(Date.UTC(2026, 11, 21))).toBe("Waiting for tomorrow's AI budget (resets 6 PM Central)");
    expect(budgetMessage(Date.UTC(2027, 6, 2))).toBe("Waiting for tomorrow's AI budget (resets 7 PM Central)");
    // No next_run_at: the next 00:00 UTC.
    expect(budgetMessage(null, Date.UTC(2026, 11, 20, 15))).toBe("Waiting for tomorrow's AI budget (resets 6 PM Central)");
  });

  it('treats waiting_budget as waiting, not failed', () => {
    const { stages } = pipelineStrip(
      [session('T1', 'processed', done)],
      findings({ jobId: `job_${ULID(1)}`, status: 'waiting_budget', stage: 'writeup', nextRunAt: Date.UTC(2026, 11, 21) }),
    );
    expect(stages.map((s) => [s.key, s.state])).toEqual([
      ['play', 'done'],
      ['transcribe', 'done'],
      ['align', 'done'],
      ['cluster', 'done'],
      ['writeup', 'waiting'],
    ]);
    expect(stages[4]?.detail).toBe("Waiting for tomorrow's AI budget (resets 6 PM Central)");
  });

  it('reports live sessions, a transcription in progress and a failure', () => {
    const { stages } = pipelineStrip(
      [
        session('T1', 'live', null),
        session('T2', 'ended', { stage: 'transcribe', status: 'running', nextRunAt: null }),
        session('T3', 'processed', done),
      ],
      findings(null),
    );
    expect(stages.map((s) => `${s.key}:${s.state}:${s.detail}`)).toEqual([
      'play:running:1 playing, 2 ended',
      'transcribe:running:1 of 3 done',
      'align:idle:1 of 3 done',
      'cluster:idle:Not run yet',
      'writeup:idle:Not run yet',
    ]);
    const failed = pipelineStrip([session('T1', 'failed', { stage: 'align', status: 'failed', nextRunAt: null })], findings(null));
    expect(failed.stages[2]).toMatchObject({ state: 'failed', detail: '1 session failed' });
  });

  it('notes processed sessions that the shown findings do not cover', () => {
    const syn = { jobId: `job_${ULID(1)}`, status: 'done' as const, stage: 'done', nextRunAt: null };
    const s = [session('T1', 'processed', done), session('T2', 'processed', done), session('T3', 'processed', done)];
    const r = pipelineStrip(s, findings(syn, [finding({ cluster: { sessionsTotal: 2 } })]));
    expect(r.stages[4]).toMatchObject({ state: 'done', detail: '1 finding' });
    expect(r.note).toBe('1 processed session is not in these findings yet.');
  });
});

describe('map layers', () => {
  it('breaks a path at time gaps, teleports and respawns', () => {
    expect(pathData(TIMELINE.sessions[0]?.positions ?? [], [10.7])).toBe('M100 560 L140 560 L180 560 M1940 590 L1950 600 M1600 560 L1630 560');
    expect(pathData([[0, 0, 0], [0.5, 500, 0]])).toBe('M0 0 M500 0');
  });

  const map: DashboardResponse['map'] = { world: { x: -132, y: -32, w: 3964, h: 1024 }, image: null, zones: ZONES };

  it('builds paths, idle heat weighted by duration, deaths and highlighted zones', () => {
    const m = buildMap(map, TIMELINE, 'bridge');
    expect(m?.world).toEqual(map.world);
    expect(m?.paths.map((p) => p.label)).toEqual(['T1']);
    expect(m?.heat).toEqual([{ label: 'T1', x: 1900, y: 480, sec: 14, r: expect.any(Number), t: 20, zoneId: 'bridge' }]);
    expect(m?.deaths.map((d) => [d.label, d.cause])).toEqual([
      ['T1', 'fell'],
      ['T2', 'fell'],
      ['T10', 'spikes'],
    ]);
    expect(m?.zones.map((z) => [z.zoneId, z.highlighted, z.estimated])).toEqual([
      ['bridge', true, false],
      ['start_area', false, true],
    ]);
  });

  it('shortens zone labels that do not fit their outline', () => {
    expect(fitLabel('Locked gate', 180, 4)).toBe('Loc…');
    expect(fitLabel('Start', 600, 4)).toBe('Start');
    expect(fitLabel('Exit', 30, 4)).toBe('');
  });

  it('frames the data itself when there is no world, and gives up with nothing to draw', () => {
    const m = buildMap({ world: null, image: null, zones: [] }, TIMELINE);
    expect(m?.world).toEqual({ x: 100 - 64, y: 480 - 64, w: 1970 - 100 + 128, h: 600 - 480 + 128 });
    expect(buildMap({ world: null, image: null, zones: [] }, null)).toBeNull();
  });
});

describe('feed', () => {
  it('orders by session time, then tester number, labeled T1…Tn', () => {
    const items = buildFeed(TIMELINE, 'telemetry', null, ZONES);
    expect(items.map((i) => `${i.label}@${i.t}`)).toEqual(['T2@5', 'T1@10', 'T2@10', 'T10@10', 'T1@10.7', 'T1@20', 'T1@34']);
    expect(items[1]?.text).toBe('died (fell)');
    expect(items[0]?.text).toBe('entered Start');
  });

  it('filters to the selected finding’s zone, or to its citations for a hotspot', () => {
    const zoneFilter = filterFor(finding({ citations: [evtId(1), uttId(1)] }));
    expect(buildFeed(TIMELINE, 'telemetry', zoneFilter, ZONES).every((i) => i.zone === 'Moving-platform bridge')).toBe(true);
    expect(buildFeed(TIMELINE, 'thinkaloud', zoneFilter, ZONES).map((i) => [i.label, i.text, i.cited])).toEqual([
      ['T1', 'that platform is too fast', true],
    ]);
    const hot = filterFor(finding({ citations: [evtId(12)], cluster: { kind: 'hotspot', zoneId: null } }));
    expect(buildFeed(TIMELINE, 'telemetry', hot, ZONES).map((i) => i.id)).toEqual([evtId(12)]);
  });

  it('describes events from their own fields and finds cited quotes', () => {
    expect(describeEvent(ev(1, 1, 'idle_end', { data: { duration: 14.2 } }), ZONES)).toBe('moved again after 14 s idle');
    expect(describeEvent(ev(1, 1, 'level_end', { data: { result: 'complete' } }), ZONES)).toBe('finished the level');
    expect(describeEvent(ev(1, 1, 'zone_enter', { zoneId: 'spike_corridor' }), ZONES)).toBe('entered spike corridor');
    expect(citedQuotes(finding({ citations: [uttId(1)] }), TIMELINE)).toEqual([{ label: 'T1', t: 12, text: 'that platform is too fast' }]);
  });
});

describe('replay', () => {
  const t1 = TIMELINE.sessions[0];

  it('moves the dot between samples and holds it across gaps and teleports', () => {
    const pos = t1?.positions ?? [];
    expect(positionAt(pos, -1)).toBeNull();
    expect(positionAt(pos, 0.25)).toEqual({ x: 120, y: 560 });
    expect(positionAt(pos, 5)).toEqual({ x: 180, y: 560 });
    expect(positionAt(pos, 10.5)).not.toEqual({ x: 1950, y: 600 });
    expect(positionAt(pos, 10.5, t1 ? respawnTimes(t1) : [])).toEqual({ x: 1950, y: 600 });
    expect(positionAt(pos, 99)).toEqual({ x: 1630, y: 560 });
  });

  it('shows transcript lines once they start', () => {
    expect(t1 && linesBy(t1, 11)).toEqual([]);
    expect(t1 && linesBy(t1, 13)).toEqual([{ id: uttId(1), t: 12, text: 'that platform is too fast', current: true }]);
    expect(t1 && linesBy(t1, 16)[0]?.current).toBe(false);
    expect(t1 && sessionLength(t1)).toBe(34);
    expect(clock(83.9)).toBe('1:23');
    expect(clock(3725)).toBe('1:02:05');
  });
});
