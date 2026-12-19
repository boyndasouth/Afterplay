/**
 * Pure unit tests for stages 2-3 on the hand-built Ember Hollow fixture (4 planted friction
 * points). Expected numbers are worked out by hand from test/fixtures/ember-hollow.ts.
 */
import { describe, expect, it } from 'vitest';
import { extractSignals, type Signal } from '../src/pipeline/signals';
import { alignUtterances, distanceToSignal, nearestSignal, zoneAt } from '../src/pipeline/align';
import { NOISE, dbscan } from '../src/pipeline/dbscan';
import { clusterSignals } from '../src/pipeline/cluster';
import { SESSIONS, buildEmberHollow } from './fixtures/ember-hollow';

const fx = buildEmberHollow();
const signalsOf = (s: { events: Parameters<typeof extractSignals>[0] }) => extractSignals(s.events);
const kinds = (signals: Signal[]) => signals.map((s) => `${s.kind}@${s.zoneId ?? '-'}`);

describe('extractSignals', () => {
  it('T1: deaths, idles ≥ 10 s and backtracks; ignores the respawn teleport and boundary jitter', () => {
    const s = signalsOf(fx.t1);
    expect(kinds(s)).toEqual([
      'death@spike_corridor', // 14
      'death@spike_corridor', // 25
      'idle@bridge', // 44-58
      'death@bridge', // 60
      'idle@far_ledge', // 74-96
      'backtrack@locked_gate', // left far_ledge 97, back 112, turned around at the gate
      'backtrack@key_room', // left the gate 104, back 140 after the key room
      'death@-', // 150, unzoned
    ]);
    const idle = s.find((x) => x.kind === 'idle' && x.zoneId === 'bridge');
    expect(idle).toMatchObject({ tStart: 44, tEnd: 58, secondsLost: 14, x: 1900, y: 480 });
    expect(idle?.primaryEventId).toBe(fx.t1.ids.get('t1_bridge_idle_start'));
    expect(idle?.eventIds).toEqual([fx.t1.ids.get('t1_bridge_idle_start'), fx.t1.ids.get('t1_bridge_idle_end')]);
    const back = s.filter((x) => x.kind === 'backtrack');
    expect(back.map((b) => b.secondsLost)).toEqual([15, 36]);
    expect(s.filter((x) => x.kind === 'death').every((d) => d.secondsLost === 8)).toBe(true);
  });

  it('T2: drops the 6 s idle, sees both turnarounds between ledge and gate, and the quit', () => {
    const s = signalsOf(fx.t2);
    expect(kinds(s)).toEqual([
      'death@spike_corridor',
      'death@spike_corridor',
      'death@spike_corridor',
      'idle@bridge',
      'backtrack@locked_gate', // ledge 80 → gate → ledge 95
      'backtrack@far_ledge', // gate 88 → ledge → gate 101
      'idle@locked_gate',
      'quit@locked_gate',
    ]);
    expect(s.find((x) => x.kind === 'quit')).toMatchObject({ secondsLost: 0, primaryEventId: fx.t2.ids.get('t2_quit') });
  });

  it('a checkpoint between leaving and returning means no backtrack', () => {
    const s = extractSignals([
      { id: 'a', session_id: 's', t: 0, type: 'zone_exit', x: 0, y: 0, zone_id: 'z', data: null },
      { id: 'b', session_id: 's', t: 5, type: 'checkpoint', x: 0, y: 0, zone_id: null, data: null },
      { id: 'c', session_id: 's', t: 10, type: 'zone_enter', x: 0, y: 0, zone_id: 'z', data: null },
    ]);
    expect(s).toEqual([]);
  });

  it('counts an idle still open when the session ended, up to the last event', () => {
    const s = extractSignals([
      { id: 'a', session_id: 's', t: 10, type: 'idle_start', x: 1, y: 2, zone_id: 'z', data: '{"since":6}' },
      { id: 'b', session_id: 's', t: 25, type: 'quit', x: 1, y: 2, zone_id: 'z', data: null },
    ]);
    expect(s.map((x) => [x.kind, x.secondsLost])).toEqual([
      ['idle', 15],
      ['quit', 0],
    ]);
  });

  it('uses the idle_end duration from the addon over the event gap', () => {
    const [idle] = extractSignals([
      { id: 'a', session_id: 's', t: 14, type: 'idle_start', x: 0, y: 0, zone_id: 'z', data: '{"since":10}' },
      { id: 'b', session_id: 's', t: 30, type: 'idle_end', x: 0, y: 0, zone_id: 'z', data: '{"duration":20}' },
    ]);
    expect(idle).toMatchObject({ tStart: 10, tEnd: 30, secondsLost: 20 });
  });
});

describe('align', () => {
  const t2 = signalsOf(fx.t2);
  const positions = [
    { t: 0, zone_id: 'start_area' },
    { t: 101.5, zone_id: 'locked_gate' },
    { t: 130, zone_id: null },
  ];

  it('links speech during an idle stretch to that idle, and speech after a quit to the quit', () => {
    const out = alignUtterances(
      [
        { id: 'utt_key', t_start: 110 },
        { id: 'utt_giveup', t_start: 127 },
        { id: 'utt_hello', t_start: 0.5 },
      ],
      t2,
      positions,
    );
    expect(out).toEqual([
      { id: 'utt_key', frictionEventId: fx.t2.ids.get('t2_gate_idle_start'), zoneId: 'locked_gate' },
      { id: 'utt_giveup', frictionEventId: fx.t2.ids.get('t2_quit'), zoneId: 'locked_gate' },
      { id: 'utt_hello', frictionEventId: null, zoneId: 'start_area' },
    ]);
  });

  it('window is ±6 s inclusive', () => {
    const death: Signal = {
      kind: 'death',
      sessionId: 's',
      primaryEventId: 'e',
      eventIds: ['e'],
      tStart: 20,
      tEnd: 20,
      secondsLost: 8,
      zoneId: null,
      x: 0,
      y: 0,
    };
    expect(nearestSignal(14, [death])?.primaryEventId).toBe('e');
    expect(nearestSignal(26, [death])?.primaryEventId).toBe('e');
    expect(nearestSignal(26.01, [death])).toBeNull();
    expect(distanceToSignal(25, { ...death, tStart: 10, tEnd: 30 })).toBe(0);
  });

  it('on a tie, the earlier signal wins', () => {
    const base = t2[0];
    if (!base) throw new Error('fixture has no signals');
    const a = { ...base, primaryEventId: 'early', tStart: 10, tEnd: 10 };
    const b = { ...base, primaryEventId: 'late', tStart: 14, tEnd: 14 };
    expect(nearestSignal(12, [a, b])?.primaryEventId).toBe('early');
  });

  it('zoneAt uses the latest sample at or before t', () => {
    expect(zoneAt(101.4, positions)).toBe('start_area');
    expect(zoneAt(101.5, positions)).toBe('locked_gate');
    expect(zoneAt(200, positions)).toBeNull();
    expect(zoneAt(5, [])).toBeNull();
  });
});

describe('dbscan', () => {
  it('finds two dense groups and leaves an outlier as noise', () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 0, y: 10 },
      { x: 500, y: 500 },
      { x: 510, y: 500 },
      { x: 500, y: 510 },
      { x: 505, y: 505 },
      { x: 2000, y: 0 },
    ];
    expect(dbscan(pts, 48, 3)).toEqual([0, 0, 0, 1, 1, 1, 1, NOISE]);
  });

  it('chains through core points and absorbs border points', () => {
    // 0-1-2 are core (each has 3 within eps incl. itself); 3 is within eps of 2 only: border.
    const pts = [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 80, y: 0 },
      { x: 120, y: 0 },
    ];
    expect(dbscan(pts, 45, 3)).toEqual([0, 0, 0, 0]);
    expect(dbscan(pts, 45, 4)).toEqual([NOISE, NOISE, NOISE, NOISE]);
  });

  it('is deterministic and handles empty input', () => {
    expect(dbscan([], 48, 3)).toEqual([]);
    const pts = Array.from({ length: 30 }, (_, i) => ({ x: (i * 37) % 200, y: (i * 53) % 200 }));
    expect(dbscan(pts, 48, 3)).toEqual(dbscan(pts, 48, 3));
  });
});

describe('clusterSignals (4 planted friction points)', () => {
  const allSignals = fx.all.flatMap((s) => signalsOf(s));
  const utterances = [
    { id: 'utt_t2_key', session_id: SESSIONS.T2, t_start: 110, friction_event_id: fx.t2.ids.get('t2_gate_idle_start') ?? null },
    { id: 'utt_t1_none', session_id: SESSIONS.T1, t_start: 2, friction_event_id: null },
  ];
  const clusters = clusterSignals(allSignals, utterances);
  const byZone = (z: string | null) => clusters.find((c) => c.zoneId === z);

  it('ranks clusters by impact = testers_affected × seconds_lost', () => {
    expect(clusters.map((c) => [c.kind, c.zoneId, c.testersAffected, c.secondsLost, c.impact])).toEqual([
      ['zone', 'bridge', 4, 58, 232], // idle 14+12, deaths 4×8
      ['zone', 'far_ledge', 3, 65, 195], // idle 22+30, T2 backtrack 13
      ['zone', 'spike_corridor', 3, 48, 144], // 6 deaths
      ['zone', 'locked_gate', 2, 48, 96], // backtracks 15+15, idle 18, quit
      ['hotspot', null, 2, 31, 62], // unzoned idle 11+12, death 8
      ['zone', 'key_room', 1, 36, 36], // T1 back to the gate after the key room
    ]);
  });

  it('finds all 4 planted friction points', () => {
    expect(byZone('spike_corridor')?.signals).toEqual({ idle: 0, death: 6, quit: 0, backtrack: 0 });
    expect(byZone('bridge')?.signals).toEqual({ idle: 2, death: 4, quit: 1, backtrack: 0 });
    // Hidden key room: idle at the ledge's dead end plus backtracking between ledge and gate.
    expect(byZone('far_ledge')?.signals.idle).toBe(2);
    expect(byZone('locked_gate')?.signals).toEqual({ idle: 1, death: 0, quit: 1, backtrack: 2 });
  });

  it('DBSCAN keeps the unzoned hotspot (3 points, 2 testers) and drops the lone far death', () => {
    const hot = clusters.filter((c) => c.kind === 'hotspot');
    expect(hot).toHaveLength(1);
    expect(hot[0]?.cx).toBeCloseTo((1500 + 1520 + 1490) / 3, 1);
    expect(hot[0]?.evidence).toEqual([
      fx.t3.ids.get('t3_gap_idle_start'),
      fx.t3.ids.get('t3_gap_idle_end'),
      fx.t4.ids.get('t4_gap_idle_start'),
      fx.t4.ids.get('t4_gap_idle_end'),
      fx.t4.ids.get('t4_gap_death'),
    ]);
  });

  it('a hotspot from one tester alone is not a cluster', () => {
    const solo = allSignals.filter((s) => s.sessionId === SESSIONS.T4 || s.zoneId !== null);
    expect(clusterSignals(solo, []).some((c) => c.kind === 'hotspot')).toBe(false);
  });

  it('evidence is the signals’ event ids followed by aligned utterance ids', () => {
    const gate = byZone('locked_gate');
    expect(gate?.evidence.at(-1)).toBe('utt_t2_key');
    expect(gate?.evidence).toContain(fx.t2.ids.get('t2_quit'));
    expect(clusters.flatMap((c) => c.evidence)).not.toContain('utt_t1_none');
  });

  it('is deterministic regardless of input order', () => {
    const shuffled = allSignals.toReversed();
    expect(clusterSignals(shuffled, utterances)).toEqual(clusters);
  });
});
