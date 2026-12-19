/**
 * Synthesis job (SPEC §10 stage 3): cluster friction across every `processed` session of a
 * playtest. Deterministic, no AI calls. Re-running replaces the playtest's clusters in one D1
 * batch (a transaction), so there are never duplicates or a half-written set.
 */
import { newId } from '../ids';
import type { AppEnv } from '../types';
import type { JobDeps, JobRow, StepResult } from '../queue/jobs';
import { clusterSignals, type LinkedUtterance } from './cluster';
import { PIPELINE_EVENT_TYPES, extractSignals, type EventRow } from './signals';

const EVENT_TYPES_SQL = PIPELINE_EVENT_TYPES.map((t) => `'${t}'`).join(', ');

export async function runSynthesisJob(env: AppEnv, job: JobRow, deps: JobDeps): Promise<StepResult> {
  const playtestId = job.ref_id;
  const [eventsRes, uttRes] = await env.DB.batch([
    env.DB.prepare(
      `SELECT e.id, e.session_id, e.t, e.type, e.x, e.y, e.zone_id, e.data
         FROM events e JOIN sessions s ON s.id = e.session_id
        WHERE s.playtest_id = ?1 AND s.status = 'processed' AND e.type IN (${EVENT_TYPES_SQL})
        ORDER BY e.session_id, e.t, e.id`,
    ).bind(playtestId),
    env.DB.prepare(
      `SELECT u.id, u.session_id, u.t_start, u.friction_event_id
         FROM utterances u JOIN sessions s ON s.id = u.session_id
        WHERE s.playtest_id = ?1 AND s.status = 'processed'`,
    ).bind(playtestId),
  ]);

  const bySession = new Map<string, EventRow[]>();
  for (const ev of (eventsRes?.results ?? []) as EventRow[]) {
    const list = bySession.get(ev.session_id) ?? [];
    list.push(ev);
    bySession.set(ev.session_id, list);
  }
  const signals = [...bySession.values()].flatMap((events) => extractSignals(events));
  const drafts = clusterSignals(signals, (uttRes?.results ?? []) as LinkedUtterance[]);

  const now = deps.now();
  const rows = drafts.map((d) => ({
    id: newId('cl', now),
    kind: d.kind,
    zone: d.zoneId,
    cx: d.cx,
    cy: d.cy,
    testers: d.testersAffected,
    lost: d.secondsLost,
    impact: d.impact,
    signals: JSON.stringify(d.signals),
    evidence: JSON.stringify(d.evidence),
  }));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM clusters WHERE playtest_id = ?1').bind(playtestId),
    env.DB.prepare(
      `INSERT INTO clusters (id, playtest_id, kind, zone_id, cx, cy, testers_affected, seconds_lost, evidence, impact, signals, created_at)
       SELECT json_extract(j.value, '$.id'), ?2, json_extract(j.value, '$.kind'), json_extract(j.value, '$.zone'),
              json_extract(j.value, '$.cx'), json_extract(j.value, '$.cy'), json_extract(j.value, '$.testers'),
              json_extract(j.value, '$.lost'), json_extract(j.value, '$.evidence'), json_extract(j.value, '$.impact'),
              json_extract(j.value, '$.signals'), ?3
       FROM json_each(?1) AS j`,
    ).bind(JSON.stringify(rows), playtestId, now),
    env.DB.prepare(`UPDATE jobs SET stage = 'done', updated_at = ?2 WHERE id = ?1`).bind(job.id, now),
  ]);
  console.info(
    `[afterplay] synthesis ${playtestId}: ${bySession.size} processed sessions, ${signals.length} signals -> ${rows.length} clusters`,
  );
  return { kind: 'done' };
}
