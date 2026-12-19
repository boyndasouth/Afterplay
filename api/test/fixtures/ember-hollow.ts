/**
 * Hand-built "Ember Hollow, Level 2" playtest: 4 testers, events shaped like the addon's
 * (godot/addons/afterplay/afterplay.gd), zone coordinates from godot/demo/level_2.tscn.
 *
 * The 4 planted friction points (godot/demo/level_2.gd) and how they show up here:
 *   1. spike_corridor  deaths: T1 ×2, T2 ×3, T3 ×1
 *   2. bridge          deaths (T1, T3 ×2, T4) and idle while watching the platform (T1 14 s, T2 12 s)
 *   3. hidden key room idle at the far_ledge dead end (T1 22 s, T3 30 s) and backtracks from the
 *                      gate to the ledge (T1, T2), so they group under locked_gate (turnaround zone)
 *   4. locked_gate     idle at the gate (T2 18 s) and T2 quits there
 * Plus an unzoned hotspot between the corridor and the bridge (T3 idle, T4 idle + death: 3 points,
 * 2 testers) and things that must NOT count: a 6 s idle, a 1 s zone-boundary jitter, a respawn
 * teleport back into a zone, and a lone unzoned death far away.
 */
import type { EventRow } from '../../src/pipeline/signals';
import { fixtureId } from '../helpers';

export const SESSIONS = {
  T1: fixtureId('ses', 9001),
  T2: fixtureId('ses', 9002),
  T3: fixtureId('ses', 9003),
  T4: fixtureId('ses', 9004),
} as const;

export const ZONE_XY: Record<string, [number, number]> = {
  start_area: [300, 500],
  spike_corridor: [1050, 500],
  bridge: [1950, 500],
  key_room: [2680, 315],
  far_ledge: [2680, 615],
  locked_gate: [3050, 500],
  exit_area: [3420, 500],
};

let nextId = 9_000_000;

class Session {
  readonly events: EventRow[] = [];
  /** Named events for assertions (e.g. ids.get('t2_gate_idle_start')). */
  readonly ids = new Map<string, string>();
  constructor(readonly sessionId: string) {}

  ev(t: number, type: string, zone: string | null, extra: { xy?: [number, number]; data?: object; name?: string } = {}) {
    const [x, y] = extra.xy ?? (zone ? (ZONE_XY[zone] ?? [0, 0]) : [0, 0]);
    const id = fixtureId('evt', nextId++);
    this.events.push({
      id,
      session_id: this.sessionId,
      t,
      type,
      x,
      y,
      zone_id: zone,
      data: extra.data ? JSON.stringify(extra.data) : null,
    });
    if (extra.name) this.ids.set(extra.name, id);
    return this;
  }
  enter(t: number, zone: string) {
    return this.ev(t, 'zone_enter', zone);
  }
  exit(t: number, zone: string, since: number) {
    return this.ev(t, 'zone_exit', zone, { data: { duration: t - since } });
  }
  idle(t: number, duration: number, zone: string | null, xy?: [number, number], name?: string) {
    const opts = (n: string) => ({ ...(xy ? { xy } : {}), ...(name ? { name: `${name}_${n}` } : {}) });
    this.ev(t + 4, 'idle_start', zone, { ...opts('start'), data: { since: t } });
    return this.ev(t + duration, 'idle_end', zone, { ...opts('end'), data: { duration } });
  }
  death(t: number, zone: string | null, xy?: [number, number], name?: string) {
    this.ev(t, 'death', zone, { ...(xy ? { xy } : {}), ...(name ? { name } : {}), data: { cause: 'spikes' } });
    return this.ev(t + 0.7, 'respawn', null, { data: { checkpoint_id: 'spawn' } });
  }
}

export function buildEmberHollow() {
  const t1 = new Session(SESSIONS.T1)
    .ev(0, 'level_start', 'start_area')
    .enter(0, 'start_area')
    .exit(8, 'start_area', 0)
    .enter(9, 'spike_corridor')
    .death(14, 'spike_corridor', [1010, 520], 't1_spike_death_1')
    // The respawn teleport: the addon reports leaving the corridor and entering the start.
    .exit(14.7, 'spike_corridor', 9)
    .enter(14.8, 'start_area')
    .exit(18, 'start_area', 14.8)
    .enter(19, 'spike_corridor')
    .death(25, 'spike_corridor', [1090, 520])
    .enter(32, 'spike_corridor')
    .ev(40, 'checkpoint', 'spike_corridor', { data: { checkpoint_id: 'cp1' } })
    .exit(41, 'spike_corridor', 32)
    .enter(42, 'bridge')
    .idle(44, 14, 'bridge', [1900, 480], 't1_bridge_idle')
    .death(60, 'bridge', [1960, 600])
    .ev(70, 'checkpoint', 'bridge', { data: { checkpoint_id: 'cp2' } })
    .exit(71, 'bridge', 42)
    .enter(72, 'far_ledge')
    .idle(74, 22, 'far_ledge', [2740, 615], 't1_ledge_idle')
    .exit(97, 'far_ledge', 72)
    .enter(98, 'locked_gate')
    .ev(99, 'custom', 'locked_gate', { data: { name: 'gate_locked' } })
    // Boundary jitter: out and back in within 1 s, not a backtrack.
    .exit(100, 'locked_gate', 98)
    .enter(101, 'locked_gate')
    .exit(104, 'locked_gate', 101)
    .enter(112, 'far_ledge') // backtrack from the gate: away 15 s since leaving far_ledge at 97
    .enter(120, 'key_room')
    .exit(130, 'key_room', 120)
    .enter(140, 'locked_gate')
    .exit(146, 'locked_gate', 140)
    .enter(147, 'exit_area')
    // A lone unzoned death far from anything: DBSCAN noise.
    .death(150, null, [200, 900])
    .ev(160, 'level_end', 'exit_area', { data: { result: 'complete' } });

  const t2 = new Session(SESSIONS.T2)
    .ev(0, 'level_start', 'start_area')
    .enter(0, 'start_area')
    .exit(6, 'start_area', 0)
    .enter(7, 'spike_corridor')
    .death(12, 'spike_corridor', [1020, 520])
    .death(20, 'spike_corridor', [1060, 520])
    .death(28, 'spike_corridor', [1100, 520])
    .ev(40, 'checkpoint', 'spike_corridor', { data: { checkpoint_id: 'cp1' } })
    .exit(41, 'spike_corridor', 7)
    .enter(42, 'bridge')
    .idle(43, 12, 'bridge', [1910, 480])
    // Too short to be friction.
    .idle(60, 6, 'bridge', [1980, 480])
    .ev(70, 'checkpoint', 'bridge', { data: { checkpoint_id: 'cp2' } })
    .exit(71, 'bridge', 42)
    .enter(72, 'far_ledge')
    .exit(80, 'far_ledge', 72)
    .enter(81, 'locked_gate')
    .exit(88, 'locked_gate', 81)
    .enter(95, 'far_ledge') // backtrack: away 15 s, turned around at the gate
    .exit(100, 'far_ledge', 95)
    .enter(101, 'locked_gate')
    .idle(102, 18, 'locked_gate', [3040, 500], 't2_gate_idle')
    .ev(125, 'quit', 'locked_gate', { data: { reason: 'level_end' }, name: 't2_quit' })
    .ev(125, 'level_end', 'locked_gate', { data: { result: 'quit' } });

  const t3 = new Session(SESSIONS.T3)
    .ev(0, 'level_start', 'start_area')
    .enter(0, 'start_area')
    .exit(5, 'start_area', 0)
    .enter(6, 'spike_corridor')
    .death(11, 'spike_corridor', [1040, 520])
    .ev(30, 'checkpoint', 'spike_corridor', { data: { checkpoint_id: 'cp1' } })
    .exit(31, 'spike_corridor', 6)
    // Unzoned gap between corridor and bridge.
    .idle(32, 11, null, [1500, 430], 't3_gap_idle')
    .enter(45, 'bridge')
    .death(50, 'bridge', [1950, 600])
    .death(58, 'bridge', [1970, 600])
    .ev(70, 'checkpoint', 'bridge', { data: { checkpoint_id: 'cp2' } })
    .exit(71, 'bridge', 45)
    .enter(72, 'far_ledge')
    .idle(73, 30, 'far_ledge', [2750, 615], 't3_ledge_idle')
    .exit(104, 'far_ledge', 72)
    .enter(105, 'key_room')
    .exit(112, 'key_room', 105)
    .enter(115, 'locked_gate')
    .exit(118, 'locked_gate', 115)
    .enter(119, 'exit_area')
    .ev(125, 'level_end', 'exit_area', { data: { result: 'complete' } });

  const t4 = new Session(SESSIONS.T4)
    .ev(0, 'level_start', 'start_area')
    .enter(0, 'start_area')
    .exit(5, 'start_area', 0)
    .enter(6, 'spike_corridor')
    .ev(25, 'checkpoint', 'spike_corridor', { data: { checkpoint_id: 'cp1' } })
    .exit(26, 'spike_corridor', 6)
    .idle(27, 12, null, [1520, 440], 't4_gap_idle')
    .death(41, null, [1490, 425], 't4_gap_death')
    .enter(45, 'bridge')
    .death(52, 'bridge', [1955, 600])
    .ev(60, 'quit', 'bridge', { data: { reason: 'level_end' } })
    .ev(60, 'level_end', 'bridge', { data: { result: 'quit' } });

  return { t1, t2, t3, t4, all: [t1, t2, t3, t4] };
}
