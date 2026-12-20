/**
 * Day 6: the dashboard read API (GET dashboard, timeline, map.png), key figures and map geometry.
 * Fixture: the 4 Ember Hollow sessions (test/fixtures/ember-hollow.ts).
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { DashboardResponse, TimelineResponse, type MapManifest } from '@afterplay/shared';
import { keyFigures, median, sessionFacts } from '../src/dashboard/figures';
import { boundsOf, mapGeometry, observedZones, OBSERVED_ZONE_PAD } from '../src/dashboard/map';
import { manifestKey } from '../src/dashboard/routes';
import { SESSIONS, buildEmberHollow } from './fixtures/ember-hollow';
import { api, createPlaytest } from './helpers';
import { seedEmberHollow } from './seed';

const get = (path: string, token?: string) =>
  api(path, token ? { headers: { Authorization: `Bearer ${token}` } } : {});

const MANIFEST: MapManifest = {
  version: 1,
  scene: 'res://demo/level_2.tscn',
  world: { x: -132, y: -32, w: 3964, h: 1024 },
  image: { width: 1982, height: 512 },
  zones: [
    { zone_id: 'bridge', display_name: 'Moving-platform bridge', node_path: 'Level2/Zones/Bridge', x: 1500, y: 200, w: 900, h: 600 },
    { zone_id: 'locked_gate', display_name: '', x: 2960, y: 200, w: 180, h: 600 },
  ],
};

describe('key figures', () => {
  const fx = buildEmberHollow();

  it('reads finish, quit, deaths and stuck time per session', () => {
    expect(sessionFacts(fx.t1.events)).toEqual({ result: 'finished', finishSec: 160, deaths: 4, stuckSec: 36 });
    // T2's 6 s idle is under IDLE_MIN_SEC and does not count as stuck.
    expect(sessionFacts(fx.t2.events)).toEqual({ result: 'quit', finishSec: null, deaths: 3, stuckSec: 30 });
    expect(sessionFacts(fx.t4.events).result).toBe('quit');
  });

  it('prefers the level_end duration and calls a session with neither end unfinished', () => {
    const ev = { id: 'e', session_id: 's', t: 200, type: 'level_end', x: null, y: null, zone_id: null };
    expect(sessionFacts([{ ...ev, data: JSON.stringify({ result: 'complete', duration: 95.04 }) }]).finishSec).toBe(95);
    expect(sessionFacts([{ ...ev, type: 'death', data: null }])).toEqual({ result: 'unfinished', finishSec: null, deaths: 1, stuckSec: 0 });
  });

  it('sums across sessions with the median finish time', () => {
    const facts = fx.all.map((s) => sessionFacts(s.events));
    expect(keyFigures(facts)).toEqual({ sessions: 4, finished: 2, quit: 2, deaths: 12, medianFinishSec: 142.5, secondsStuck: 119 });
    expect(keyFigures([])).toEqual({ sessions: 0, finished: 0, quit: 0, deaths: 0, medianFinishSec: null, secondsStuck: 0 });
    expect(median([30, 10, 20])).toBe(20);
  });
});

describe('map geometry', () => {
  it('estimates zone outlines from positions when there is no manifest', () => {
    const zones = observedZones(
      [
        { zoneId: 'bridge', x: 1600, y: 480 },
        { zoneId: 'bridge', x: 2300, y: 560 },
        { zoneId: 'start_area', x: 40, y: 560 },
      ],
      [{ zoneId: 'bridge', name: 'Moving-platform bridge', sceneNode: 'Level2/Zones/Bridge' }],
    );
    expect(zones.map((z) => z.zoneId)).toEqual(['start_area', 'bridge']);
    expect(zones[1]).toEqual({
      zoneId: 'bridge',
      name: 'Moving-platform bridge',
      sceneNode: 'Level2/Zones/Bridge',
      rect: { x: 1600 - OBSERVED_ZONE_PAD, y: 480 - OBSERVED_ZONE_PAD, w: 700 + 2 * OBSERVED_ZONE_PAD, h: 80 + 2 * OBSERVED_ZONE_PAD },
      source: 'observed',
    });
    // No display name anywhere: the zone id is the label.
    expect(zones[0]?.name).toBe('start_area');
  });

  it('uses the manifest when there is one, filling names from telemetry', () => {
    const g = mapGeometry(MANIFEST, [], [{ x: 0, y: 0 }], [{ zoneId: 'locked_gate', name: 'Locked gate', sceneNode: 'Level2/Zones/LockedGate' }]);
    expect(g.world).toEqual(MANIFEST.world);
    expect(g.zones.map((z) => [z.zoneId, z.name, z.sceneNode, z.source])).toEqual([
      ['bridge', 'Moving-platform bridge', 'Level2/Zones/Bridge', 'manifest'],
      ['locked_gate', 'Locked gate', 'Level2/Zones/LockedGate', 'manifest'],
    ]);
  });

  it('has no world without points', () => {
    expect(boundsOf([], 10)).toBeNull();
    expect(mapGeometry(null, [], [], []).world).toBeNull();
    expect(manifestKey('maps/pt_X.png')).toBe('maps/pt_X.json');
  });
});

describe('dashboard API', () => {
  it('needs the owner token of that playtest on every route', async () => {
    const a = await createPlaytest();
    const b = await createPlaytest();
    for (const path of ['dashboard', 'timeline', 'map.png']) {
      expect((await get(`/v1/playtests/${a.playtestId}/${path}`)).status).toBe(401);
      expect((await get(`/v1/playtests/${a.playtestId}/${path}`, b.ownerToken)).status).toBe(401);
    }
  });

  it('returns sessions, figures and observed zones, then the manifest zones and image once uploaded', async () => {
    const pt = await createPlaytest();
    await seedEmberHollow(pt.playtestId);
    await env.DB.prepare(
      `INSERT INTO positions (id, session_id, t, x, y, zone_id) VALUES
         ('pos_a', ?1, 43, 1600, 480, 'bridge'), ('pos_b', ?1, 44, 2300, 560, 'bridge'), ('pos_c', ?2, 2, 40, 560, NULL)`,
    )
      .bind(SESSIONS.T1, SESSIONS.T2)
      .run();

    let res = await get(`/v1/playtests/${pt.playtestId}/dashboard`, pt.ownerToken);
    expect(res.status).toBe(200);
    let body = DashboardResponse.parse(await res.json());
    expect(body.playtest).toMatchObject({ id: pt.playtestId, game: 'Ember Hollow', build: 'test' });
    expect(body.sessions.map((s) => [s.label, s.result, s.deaths])).toEqual([
      ['T1', 'finished', 4],
      ['T2', 'quit', 3],
      ['T3', 'finished', 3],
      ['T4', 'quit', 2],
    ]);
    expect(body.figures).toEqual({ sessions: 4, finished: 2, quit: 2, deaths: 12, medianFinishSec: 142.5, secondsStuck: 119 });
    expect(body.map.image).toBeNull();
    expect(body.map.zones.map((z) => [z.zoneId, z.source])).toEqual([['bridge', 'observed']]);
    expect(body.map.world).not.toBeNull();

    await env.BUCKET.put(`maps/${pt.playtestId}.json`, JSON.stringify(MANIFEST));
    await env.BUCKET.put(`maps/${pt.playtestId}.png`, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    res = await get(`/v1/playtests/${pt.playtestId}/dashboard`, pt.ownerToken);
    body = DashboardResponse.parse(await res.json());
    expect(body.map.world).toEqual(MANIFEST.world);
    expect(body.map.image).toEqual(MANIFEST.image);
    expect(body.map.zones.map((z) => [z.zoneId, z.source])).toEqual([
      ['bridge', 'manifest'],
      ['locked_gate', 'manifest'],
    ]);

    const png = await get(`/v1/playtests/${pt.playtestId}/map.png`, pt.ownerToken);
    expect(png.status).toBe(200);
    expect(png.headers.get('Content-Type')).toBe('image/png');
    expect(new Uint8Array(await png.arrayBuffer())).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  });

  it('ignores a manifest that does not match the schema', async () => {
    const pt = await createPlaytest();
    await env.BUCKET.put(`maps/${pt.playtestId}.json`, JSON.stringify({ version: 2, zones: 'nope' }));
    const body = DashboardResponse.parse(await (await get(`/v1/playtests/${pt.playtestId}/dashboard`, pt.ownerToken)).json());
    expect(body.map).toEqual({ world: null, image: null, zones: [] });
    expect((await get(`/v1/playtests/${pt.playtestId}/map.png`, pt.ownerToken)).status).toBe(404);
  });

  it('serves the timeline by tester label, never session ids', async () => {
    const pt = await createPlaytest();
    const { quote } = await seedEmberHollow(pt.playtestId);
    await env.DB.prepare(`INSERT INTO positions (id, session_id, t, x, y, zone_id) VALUES ('pos_t1', ?1, 1, 300, 560, 'start_area')`)
      .bind(SESSIONS.T2)
      .run();
    const res = await get(`/v1/playtests/${pt.playtestId}/timeline`, pt.ownerToken);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toMatch(/ses_/);
    const body = TimelineResponse.parse(JSON.parse(text));
    expect(body.sessions.map((s) => s.label)).toEqual(['T1', 'T2', 'T3', 'T4']);
    const t2 = body.sessions[1];
    expect(t2?.positions).toEqual([[1, 300, 560]]);
    expect(t2?.utterances).toEqual([{ id: quote, tStart: 110, tEnd: 112, text: 'where is the key', zoneId: 'locked_gate' }]);
    const ts = t2?.events.map((e) => e.t) ?? [];
    expect(ts).toEqual(ts.toSorted((a, b) => a - b));
    expect(t2?.events.find((e) => e.type === 'quit')?.data).toEqual({ reason: 'level_end' });
  });
});
