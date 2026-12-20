/**
 * Synthesis job (SPEC §10 stages 3-5) for one playtest, a state machine in jobs.stage:
 *
 *   cluster ──▶ writeup (cursor = next cluster by rank) ──▶ done
 *
 * cluster  Deterministic, no AI. Clusters friction across every `processed` session, gives each
 *          cluster its stable finding_key and rank, and replaces the playtest's clusters in one
 *          D1 batch (a transaction), so there are never duplicates or a half-written set.
 * writeup  One write-up per cluster, highest impact first, at most MAX_FINDINGS_PER_RUN, and
 *          WRITEUPS_PER_INVOCATION per queue invocation. Each finding and the cursor commit
 *          together, so a retry or a budget pause (waiting_budget until 00:00 UTC) resumes at the
 *          next cluster and never redoes or re-pays a finished write-up.
 *          The run's findings stay hidden until the last one is written; then one batch deletes
 *          the previous run's findings and marks the job done. Decisions live in
 *          finding_decisions by finding_key, so they are untouched.
 */
import { MAX_FINDINGS_PER_RUN, WRITEUPS_PER_INVOCATION } from '../config';
import { newId } from '../ids';
import type { AppEnv } from '../types';
import { PermanentJobError, type JobDeps, type JobRow, type StepResult } from '../queue/jobs';
import { clusterSignals, type LinkedUtterance } from './cluster';
import { loadEvidence, type ClusterRow } from './evidence';
import { assignFindingKeys, hotspotAnchor, type KnownHotspot } from './finding-keys';
import { PIPELINE_EVENT_TYPES, extractSignals, type EventRow } from './signals';
import { writeUpCluster } from './writeup';

const EVENT_TYPES_SQL = PIPELINE_EVENT_TYPES.map((t) => `'${t}'`).join(', ');

/** Hotspot keys this playtest has used: from earlier findings (latest position) and decisions (anchor). */
async function knownHotspots(env: AppEnv, playtestId: string): Promise<KnownHotspot[]> {
  const [fromFindings, fromDecisions] = await env.DB.batch([
    env.DB.prepare(
      `SELECT finding_key AS key, cx, cy FROM findings
        WHERE playtest_id = ?1 AND finding_key LIKE 'hotspot:%' AND cx IS NOT NULL AND cy IS NOT NULL`,
    ).bind(playtestId),
    env.DB.prepare(`SELECT finding_key AS key FROM finding_decisions WHERE playtest_id = ?1 AND finding_key LIKE 'hotspot:%'`).bind(
      playtestId,
    ),
  ]);
  const known = new Map<string, KnownHotspot>();
  for (const r of (fromFindings?.results ?? []) as KnownHotspot[]) known.set(r.key, r);
  for (const r of (fromDecisions?.results ?? []) as { key: string }[]) {
    const anchor = hotspotAnchor(r.key);
    if (anchor && !known.has(r.key)) known.set(r.key, { key: r.key, ...anchor });
  }
  return [...known.values()].toSorted((a, b) => a.key.localeCompare(b.key));
}

async function clusterStage(env: AppEnv, job: JobRow, deps: JobDeps): Promise<void> {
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
  const keys = assignFindingKeys(drafts, await knownHotspots(env, playtestId));

  const now = deps.now();
  const rows = drafts.map((d, rank) => ({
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
    key: keys[rank],
    rank,
  }));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM clusters WHERE playtest_id = ?1').bind(playtestId),
    env.DB.prepare(
      `INSERT INTO clusters (id, playtest_id, kind, zone_id, cx, cy, testers_affected, seconds_lost, evidence, impact, signals, created_at, finding_key, rank)
       SELECT json_extract(j.value, '$.id'), ?2, json_extract(j.value, '$.kind'), json_extract(j.value, '$.zone'),
              json_extract(j.value, '$.cx'), json_extract(j.value, '$.cy'), json_extract(j.value, '$.testers'),
              json_extract(j.value, '$.lost'), json_extract(j.value, '$.evidence'), json_extract(j.value, '$.impact'),
              json_extract(j.value, '$.signals'), ?3, json_extract(j.value, '$.key'), json_extract(j.value, '$.rank')
       FROM json_each(?1) AS j`,
    ).bind(JSON.stringify(rows), playtestId, now),
    env.DB.prepare(`UPDATE jobs SET stage = 'writeup', cursor = 0, updated_at = ?2 WHERE id = ?1`).bind(job.id, now),
  ]);
  console.info(
    `[afterplay] synthesis ${playtestId}: ${bySession.size} processed sessions, ${signals.length} signals -> ${rows.length} clusters`,
  );
}

type WriteupClusterRow = ClusterRow & { cx: number | null; cy: number | null; finding_key: string; rank: number };

async function writeupStage(env: AppEnv, job: JobRow, deps: JobDeps): Promise<StepResult> {
  const playtestId = job.ref_id;
  const [clustersRes, doneRes] = await env.DB.batch([
    env.DB.prepare(
      `SELECT id, playtest_id, kind, zone_id, cx, cy, testers_affected, seconds_lost, impact, signals, evidence, finding_key, rank
         FROM clusters WHERE playtest_id = ?1 ORDER BY rank LIMIT ?2`,
    ).bind(playtestId, MAX_FINDINGS_PER_RUN),
    env.DB.prepare('SELECT cluster_id FROM findings WHERE job_id = ?1').bind(job.id),
  ]);
  const clusters = (clustersRes?.results ?? []) as WriteupClusterRow[];
  const done = new Set(((doneRes?.results ?? []) as { cluster_id: string }[]).map((r) => r.cluster_id));

  let cursor = job.cursor;
  let written = 0;
  for (; cursor < clusters.length && written < WRITEUPS_PER_INVOCATION; cursor++) {
    const cluster = clusters[cursor];
    if (!cluster || done.has(cluster.id)) continue;
    const ev = await loadEvidence(env.DB, cluster);
    const out = await writeUpCluster(env.DB, deps.provider, ev, deps.now);
    const t = deps.now();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO findings (id, playtest_id, cluster_id, title, summary, possible_cause, ask_next, severity, citations, model,
                               created_at, job_id, finding_key, rank, prompt_version, used_template, llm_calls, neurons,
                               dropped_citations, rejected_reasons, kind, zone_id, scene_node, cx, cy, testers_affected,
                               sessions_total, seconds_lost, impact, signals)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24,
                 ?25, ?26, ?27, ?28, ?29, ?30)
         ON CONFLICT (job_id, cluster_id) DO NOTHING`,
      ).bind(
        newId('fnd', t),
        playtestId,
        cluster.id,
        out.draft.title,
        out.draft.summary,
        out.draft.possible_cause,
        out.draft.ask_next,
        out.draft.severity,
        JSON.stringify(out.draft.citations),
        out.model,
        t,
        job.id,
        cluster.finding_key,
        cluster.rank,
        out.promptVersion,
        out.usedTemplate ? 1 : 0,
        out.llmCalls,
        out.neurons,
        JSON.stringify(out.dropped),
        JSON.stringify(out.rejected),
        cluster.kind,
        cluster.zone_id,
        ev.cluster.scene_node,
        cluster.cx,
        cluster.cy,
        cluster.testers_affected,
        ev.cluster.sessions_total,
        cluster.seconds_lost,
        cluster.impact,
        cluster.signals,
      ),
      env.DB.prepare('UPDATE jobs SET cursor = ?2, updated_at = ?3 WHERE id = ?1').bind(job.id, cursor + 1, t),
    ]);
    written++;
    // Counts and flags only: finding text stays out of the logs.
    console.info(
      `[afterplay] synthesis ${playtestId}: finding ${cluster.rank + 1}/${clusters.length} (${cluster.finding_key}) ` +
        `${out.usedTemplate ? 'template' : out.model}, ${out.llmCalls} call(s), ${out.neurons.toFixed(1)} neurons` +
        (out.dropped.length ? `, dropped ${out.dropped.length} citation(s)` : '') +
        (out.rejected.length ? `, ${out.rejected.length} rejection(s)` : ''),
    );
  }
  if (cursor < clusters.length) return { kind: 'continue' };

  // Swap: the new set becomes visible and the previous run's findings go, in one transaction.
  const t = deps.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM findings WHERE playtest_id = ?1 AND (job_id IS NULL OR job_id != ?2)').bind(playtestId, job.id),
    env.DB.prepare(`UPDATE jobs SET stage = 'done', status = 'done', cursor = ?2, error = NULL, updated_at = ?3 WHERE id = ?1`).bind(
      job.id,
      cursor,
      t,
    ),
  ]);
  console.info(`[afterplay] synthesis ${playtestId}: ${clusters.length} finding(s) published`);
  return { kind: 'done' };
}

export async function runSynthesisJob(env: AppEnv, job: JobRow, deps: JobDeps): Promise<StepResult> {
  if (job.stage === 'cluster') {
    await clusterStage(env, job, deps);
    job = { ...job, stage: 'writeup', cursor: 0 };
  }
  if (job.stage === 'writeup') return writeupStage(env, job, deps);
  if (job.stage === 'done') return { kind: 'done' };
  throw new PermanentJobError(`unknown synthesis job stage '${job.stage}'`);
}
