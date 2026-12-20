/**
 * Findings API (SPEC §9): the read model behind GET /v1/playtests/:id/findings and the decision
 * route PUT /v1/findings/:id/decision. Decisions are stored per (playtest, finding_key) in
 * finding_decisions, so they survive synthesis re-runs (which replace the findings rows).
 */
import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import {
  DecisionRequest,
  FindingId,
  type Decision,
  type DecisionResponse,
  type Finding,
  type FindingDecision,
  type FindingsResponse,
} from '@afterplay/shared';
import { bearerToken } from '../auth';
import { sha256Hex, timingSafeEqual } from '../ids';
import { invalidBody } from '../validation';
import type { AppBindings } from '../types';

type FindingRow = {
  id: string;
  playtest_id: string;
  cluster_id: string;
  finding_key: string;
  rank: number;
  title: string;
  summary: string;
  possible_cause: string;
  ask_next: string;
  severity: Finding['severity'];
  citations: string;
  model: string;
  prompt_version: string;
  used_template: number;
  created_at: number;
  kind: 'zone' | 'hotspot';
  zone_id: string | null;
  scene_node: string | null;
  cx: number | null;
  cy: number | null;
  testers_affected: number;
  sessions_total: number;
  seconds_lost: number;
  impact: number;
  signals: string;
  d_decision: Decision | null;
  d_note: string | null;
  d_decided_at: number | null;
  d_testers: number | null;
};

function decisionOf(row: { d_decision: Decision | null; d_note: string | null; d_decided_at: number | null; d_testers: number | null }, testersNow: number): FindingDecision | null {
  if (!row.d_decision || row.d_decided_at === null) return null;
  return {
    decision: row.d_decision,
    note: row.d_note,
    decidedAt: row.d_decided_at,
    stale: row.d_testers !== null && row.d_testers !== testersNow,
  };
}

function toFinding(r: FindingRow): Finding {
  return {
    id: r.id,
    playtestId: r.playtest_id,
    clusterId: r.cluster_id,
    findingKey: r.finding_key,
    rank: r.rank,
    title: r.title,
    summary: r.summary,
    possibleCause: r.possible_cause,
    askNext: r.ask_next,
    severity: r.severity,
    citations: JSON.parse(r.citations) as string[],
    cluster: {
      kind: r.kind,
      zoneId: r.zone_id,
      sceneNode: r.scene_node,
      cx: r.cx,
      cy: r.cy,
      testersAffected: r.testers_affected,
      sessionsTotal: r.sessions_total,
      secondsLost: r.seconds_lost,
      impact: r.impact,
      signals: JSON.parse(r.signals) as Finding['cluster']['signals'],
    },
    model: r.model,
    promptVersion: r.prompt_version,
    usedTemplate: r.used_template === 1,
    createdAt: r.created_at,
    decision: decisionOf(r, r.testers_affected),
  };
}

/**
 * The playtest's published findings (from finished synthesis runs only; a run in progress stays
 * hidden until its swap), highest impact first, with decisions joined by finding_key.
 */
export async function listFindings(db: D1Database, playtestId: string): Promise<FindingsResponse> {
  const [rows, job] = await db.batch([
    db.prepare(
      `SELECT f.id, f.playtest_id, f.cluster_id, f.finding_key, f.rank, f.title, f.summary, f.possible_cause, f.ask_next,
              f.severity, f.citations, f.model, f.prompt_version, f.used_template, f.created_at, f.kind, f.zone_id,
              f.scene_node, f.cx, f.cy, f.testers_affected, f.sessions_total, f.seconds_lost, f.impact, f.signals,
              d.decision AS d_decision, d.note AS d_note, d.decided_at AS d_decided_at, d.testers_affected AS d_testers
         FROM findings f
         JOIN jobs j ON j.id = f.job_id AND j.status = 'done'
         LEFT JOIN finding_decisions d ON d.playtest_id = f.playtest_id AND d.finding_key = f.finding_key
        WHERE f.playtest_id = ?1
        ORDER BY f.rank, f.id`,
    ).bind(playtestId),
    db.prepare(
      `SELECT id, status, stage, next_run_at FROM jobs WHERE kind = 'synthesis' AND ref_id = ?1
        ORDER BY updated_at DESC, id DESC LIMIT 1`,
    ).bind(playtestId),
  ]);
  const j = (job?.results ?? [])[0] as
    | { id: string; status: NonNullable<FindingsResponse['synthesis']>['status']; stage: string; next_run_at: number | null }
    | undefined;
  return {
    playtestId,
    synthesis: j
      ? {
          jobId: j.id,
          status: j.status,
          stage: j.stage,
          nextRunAt: j.status === 'pending' || j.status === 'waiting_budget' ? j.next_run_at : null,
        }
      : null,
    findings: ((rows?.results ?? []) as FindingRow[]).map(toFinding),
  };
}

export const findings = new Hono<AppBindings>();

/**
 * PUT /v1/findings/:id/decision: the owner token of the finding's own playtest. An unknown
 * finding, a missing token and another playtest's token all get the same 401, so finding ids
 * can't be probed. Upserts by (playtest, finding_key): the decision carries over to the same
 * friction in later runs.
 */
findings.put('/:id/decision', zValidator('json', DecisionRequest, invalidBody), async (c) => {
  const id = c.req.param('id');
  const token = bearerToken(c.req.header('Authorization'));
  if (!token || !FindingId.safeParse(id).success) return c.json({ error: 'unauthorized' }, 401);
  const row = await c.env.DB.prepare(
    `SELECT f.id, f.playtest_id, f.finding_key, f.testers_affected, p.owner_token_hash
       FROM findings f JOIN playtests p ON p.id = f.playtest_id WHERE f.id = ?1`,
  )
    .bind(id)
    .first<{ id: string; playtest_id: string; finding_key: string; testers_affected: number; owner_token_hash: string | null }>();
  if (!row?.owner_token_hash || !timingSafeEqual(await sha256Hex(token), row.owner_token_hash)) {
    return c.json({ error: 'unauthorized' }, 401);
  }

  const body = c.req.valid('json');
  const now = Date.now();
  const note = body.note && body.note.length > 0 ? body.note : null;
  await c.env.DB.prepare(
    `INSERT INTO finding_decisions (playtest_id, finding_key, decision, note, decided_at, finding_id, testers_affected)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT (playtest_id, finding_key) DO UPDATE SET
       decision = excluded.decision, note = excluded.note, decided_at = excluded.decided_at,
       finding_id = excluded.finding_id, testers_affected = excluded.testers_affected`,
  )
    .bind(row.playtest_id, row.finding_key, body.decision, note, now, row.id, row.testers_affected)
    .run();
  const res: DecisionResponse = {
    findingId: row.id,
    findingKey: row.finding_key,
    decision: { decision: body.decision, note, decidedAt: now, stale: false },
  };
  return c.json(res, 200);
});
