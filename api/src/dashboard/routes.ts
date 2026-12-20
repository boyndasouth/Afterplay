/**
 * Dashboard read API (SPEC §11), all behind the playtest's owner token:
 *   GET /v1/playtests/:id/dashboard  playtest, sessions (T-labels, job status), key figures, map geometry
 *   GET /v1/playtests/:id/timeline   events, positions and transcript lines per tester, for the map,
 *                                    feed and replay
 *   GET /v1/playtests/:id/map.png    the level screenshot from R2 (maps/{playtestId}.png)
 * Read only. Responses carry tester labels, never session ids, tokens or audio keys.
 */
import { Hono } from 'hono';
import {
  MapManifest,
  type DashboardResponse,
  type DashboardSession,
  type JobStatus,
  type TimelineEvent,
  type TimelineResponse,
} from '@afterplay/shared';
import { ownerAuth } from '../auth';
import type { EventRow } from '../pipeline/signals';
import type { AppBindings } from '../types';
import { keyFigures, sessionFacts } from './figures';
import { mapGeometry, type ZoneLabel } from './map';

type SessionRow = {
  id: string;
  tester_label: string;
  status: DashboardSession['status'];
  consent_audio: number | null;
  started_at: number | null;
  ended_at: number | null;
  job_stage: string | null;
  job_status: JobStatus | null;
  job_next_run_at: number | null;
};

type FullEventRow = EventRow & { node_path: string | null };

/** T1, T2, … T10 in number order. */
const labelOrder = (a: { tester_label: string }, b: { tester_label: string }) =>
  Number(a.tester_label.slice(1)) - Number(b.tester_label.slice(1));

export function manifestKey(mapKey: string): string {
  return `${mapKey.replace(/\.png$/i, '')}.json`;
}

function mapKeyOf(row: { level_map_key: string | null }, playtestId: string): string {
  return row.level_map_key || `maps/${playtestId}.png`;
}

async function sessionRows(db: D1Database, playtestId: string): Promise<SessionRow[]> {
  const { results } = await db
    .prepare(
      `SELECT s.id, s.tester_label, s.status, s.consent_audio, s.started_at, s.ended_at,
              j.stage AS job_stage, j.status AS job_status, j.next_run_at AS job_next_run_at
         FROM sessions s
         LEFT JOIN jobs j ON j.kind = 'session' AND j.ref_id = s.id
        WHERE s.playtest_id = ?1`,
    )
    .bind(playtestId)
    .all<SessionRow>();
  return results.toSorted(labelOrder);
}

async function eventRows(db: D1Database, playtestId: string): Promise<FullEventRow[]> {
  const { results } = await db
    .prepare(
      `SELECT e.id, e.session_id, e.t, e.type, e.x, e.y, e.zone_id, e.node_path, e.data
         FROM events e JOIN sessions s ON s.id = e.session_id
        WHERE s.playtest_id = ?1 AND e.type != 'pos'
        ORDER BY e.session_id, e.t, e.id`,
    )
    .bind(playtestId)
    .all<FullEventRow>();
  return results;
}

function groupBySession<T extends { session_id: string }>(rows: T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const list = out.get(r.session_id);
    if (list) list.push(r);
    else out.set(r.session_id, [r]);
  }
  return out;
}

/** Zone display names and scene nodes, from the addon's zone_enter events. */
function zoneLabels(events: FullEventRow[]): ZoneLabel[] {
  const labels = new Map<string, ZoneLabel>();
  for (const ev of events) {
    if (!ev.zone_id) continue;
    const prev = labels.get(ev.zone_id);
    const name = prev?.name ?? (ev.type === 'zone_enter' ? displayName(ev.data) : null);
    labels.set(ev.zone_id, { zoneId: ev.zone_id, name, sceneNode: prev?.sceneNode ?? ev.node_path ?? null });
  }
  return [...labels.values()];
}

function displayName(data: string | null): string | null {
  const n = eventData(data)?.['display_name'];
  return typeof n === 'string' && n.trim() ? n.trim() : null;
}

async function readManifest(bucket: R2Bucket, key: string): Promise<MapManifest | null> {
  const obj = await bucket.get(key);
  if (!obj) return null;
  try {
    const parsed = MapManifest.safeParse(JSON.parse(await obj.text()));
    if (parsed.success) return parsed.data;
    console.warn(`[afterplay] map manifest ${key} does not match MapManifest; using observed zones`);
  } catch {
    console.warn(`[afterplay] map manifest ${key} is not JSON; using observed zones`);
  }
  return null;
}

export const dashboard = new Hono<AppBindings>();

dashboard.get('/:id/dashboard', ownerAuth, async (c) => {
  const playtestId = c.req.param('id');
  const db = c.env.DB;
  const playtest = await db
    .prepare('SELECT id, game, build, created_at, level_map_key FROM playtests WHERE id = ?1')
    .bind(playtestId)
    .first<{ id: string; game: string | null; build: string | null; created_at: number | null; level_map_key: string | null }>();
  if (!playtest) return c.json({ error: 'not_found' }, 404);

  const mapKey = mapKeyOf(playtest, playtestId);
  const [sessions, events, extents, manifest, image] = await Promise.all([
    sessionRows(db, playtestId),
    eventRows(db, playtestId),
    db
      .prepare(
        `SELECT p.zone_id, MIN(p.x) AS min_x, MIN(p.y) AS min_y, MAX(p.x) AS max_x, MAX(p.y) AS max_y
           FROM positions p JOIN sessions s ON s.id = p.session_id
          WHERE s.playtest_id = ?1 AND p.x IS NOT NULL AND p.y IS NOT NULL
          GROUP BY p.zone_id`,
      )
      .bind(playtestId)
      .all<{ zone_id: string | null; min_x: number; min_y: number; max_x: number; max_y: number }>(),
    readManifest(c.env.BUCKET, manifestKey(mapKey)),
    c.env.BUCKET.head(mapKey),
  ]);

  const bySession = groupBySession(events);
  const out: DashboardSession[] = sessions.map((s) => {
    const facts = sessionFacts(bySession.get(s.id) ?? []);
    return {
      label: s.tester_label,
      status: s.status,
      consentAudio: s.consent_audio === 1,
      startedAt: s.started_at,
      endedAt: s.ended_at,
      result: facts.result,
      finishSec: facts.finishSec,
      deaths: facts.deaths,
      stuckSec: facts.stuckSec,
      job:
        s.job_stage && s.job_status
          ? {
              stage: s.job_stage,
              status: s.job_status,
              nextRunAt: s.job_status === 'pending' || s.job_status === 'waiting_budget' ? s.job_next_run_at : null,
            }
          : null,
    };
  });

  // Corners of each zone's position extent stand in for its points (same bounds, far fewer rows).
  const zonePoints = extents.results.flatMap((r) =>
    r.zone_id
      ? [
          { zoneId: r.zone_id, x: r.min_x, y: r.min_y },
          { zoneId: r.zone_id, x: r.max_x, y: r.max_y },
        ]
      : [],
  );
  const allPoints = [
    ...extents.results.flatMap((r) => [
      { x: r.min_x, y: r.min_y },
      { x: r.max_x, y: r.max_y },
    ]),
    ...events.flatMap((e) => (e.x !== null && e.y !== null ? [{ x: e.x, y: e.y }] : [])),
  ];
  const geometry = mapGeometry(manifest, zonePoints, allPoints, zoneLabels(events));
  const imageSize = image && manifest ? manifest.image : null;

  const res: DashboardResponse = {
    playtest: { id: playtest.id, game: playtest.game, build: playtest.build, createdAt: playtest.created_at },
    sessions: out,
    figures: keyFigures(out.map((s) => ({ result: s.result, finishSec: s.finishSec, deaths: s.deaths, stuckSec: s.stuckSec }))),
    // The image is only placed when the manifest says which world area it shows.
    map: { world: geometry.world, image: imageSize, zones: geometry.zones },
  };
  return c.json(res, 200);
});

type Primitive = string | number | boolean;

function eventData(text: string | null): Record<string, Primitive> | null {
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const out: Record<string, Primitive> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[k] = v;
    }
    return out;
  } catch {
    return null;
  }
}

dashboard.get('/:id/timeline', ownerAuth, async (c) => {
  const playtestId = c.req.param('id');
  const db = c.env.DB;
  const [sessions, events, positions, utterances] = await Promise.all([
    sessionRows(db, playtestId),
    eventRows(db, playtestId),
    db
      .prepare(
        `SELECT p.session_id, p.t, p.x, p.y FROM positions p JOIN sessions s ON s.id = p.session_id
          WHERE s.playtest_id = ?1 AND p.x IS NOT NULL AND p.y IS NOT NULL ORDER BY p.session_id, p.t`,
      )
      .bind(playtestId)
      .all<{ session_id: string; t: number; x: number; y: number }>(),
    db
      .prepare(
        `SELECT u.id, u.session_id, u.t_start, u.t_end, u.text, u.zone_id FROM utterances u
           JOIN sessions s ON s.id = u.session_id
          WHERE s.playtest_id = ?1 ORDER BY u.session_id, u.t_start`,
      )
      .bind(playtestId)
      .all<{ id: string; session_id: string; t_start: number; t_end: number; text: string; zone_id: string | null }>(),
  ]);
  const ev = groupBySession(events);
  const pos = groupBySession(positions.results);
  const utt = groupBySession(utterances.results);
  const res: TimelineResponse = {
    sessions: sessions.map((s) => ({
      label: s.tester_label,
      events: (ev.get(s.id) ?? []).map(
        (e): TimelineEvent => ({
          id: e.id,
          t: e.t,
          type: e.type as TimelineEvent['type'],
          x: e.x,
          y: e.y,
          zoneId: e.zone_id,
          nodePath: e.node_path,
          data: eventData(e.data),
        }),
      ),
      positions: (pos.get(s.id) ?? []).map((p): [number, number, number] => [p.t, p.x, p.y]),
      utterances: (utt.get(s.id) ?? []).map((u) => ({
        id: u.id,
        tStart: u.t_start,
        tEnd: u.t_end,
        text: u.text,
        zoneId: u.zone_id,
      })),
    })),
  };
  return c.json(res, 200);
});

dashboard.get('/:id/map.png', ownerAuth, async (c) => {
  const playtestId = c.req.param('id');
  const row = await c.env.DB.prepare('SELECT level_map_key FROM playtests WHERE id = ?1')
    .bind(playtestId)
    .first<{ level_map_key: string | null }>();
  const obj = row ? await c.env.BUCKET.get(mapKeyOf(row, playtestId)) : null;
  if (!obj) return c.json({ error: 'not_found' }, 404);
  return new Response(obj.body, {
    headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
  });
});
