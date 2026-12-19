/**
 * Cron trigger, every 15 minutes (SPEC §13 rule 4). Queue messages are disposable wake-ups; the
 * jobs table is the truth. This run:
 *   1. treats 'running' jobs with no progress for STALE_RUNNING_MS as a crashed attempt
 *      (attempts + 1, back to 'pending', or 'failed' after JOB_MAX_ATTEMPTS)
 *   2. re-enqueues 'pending' and 'waiting_budget' jobs whose next_run_at has passed, ids only,
 *      in one sendBatch call
 * Duplicates are harmless: the consumer's claim is a single conditional UPDATE.
 * Free plan: 10 ms CPU per run, so this only moves ids.
 */
import type { JobMessage } from '@afterplay/shared';
import { CRON_MAX_JOBS, JOB_MAX_ATTEMPTS, STALE_RUNNING_MS } from '../config';
import type { AppEnv } from '../types';

export type CronResult = { recovered: number; failed: number; requeued: string[] };

export async function requeueDueJobs(env: AppEnv, now: number): Promise<CronResult> {
  const stale = await env.DB.prepare(
    `UPDATE jobs
        SET attempts = attempts + 1,
            status = CASE WHEN attempts + 1 >= ?3 THEN 'failed' ELSE 'pending' END,
            error = 'stalled: no progress for ' || (?4 / 60000) || ' min (worker crashed or timed out)',
            next_run_at = ?1, updated_at = ?1
      WHERE status = 'running' AND updated_at < ?2
      RETURNING id, kind, ref_id, status`,
  )
    .bind(now, now - STALE_RUNNING_MS, JOB_MAX_ATTEMPTS, STALE_RUNNING_MS)
    .all<{ id: string; kind: string; ref_id: string; status: string }>();
  const failedSessions = stale.results.filter((j) => j.status === 'failed' && j.kind === 'session').map((j) => j.ref_id);
  if (failedSessions.length) {
    await env.DB.prepare(`UPDATE sessions SET status = 'failed' WHERE id IN (SELECT value FROM json_each(?1))`)
      .bind(JSON.stringify(failedSessions))
      .run();
  }

  const due = await env.DB.prepare(
    `SELECT id FROM jobs
      WHERE status IN ('pending', 'waiting_budget') AND COALESCE(next_run_at, 0) <= ?1
      ORDER BY next_run_at LIMIT ?2`,
  )
    .bind(now, CRON_MAX_JOBS)
    .all<{ id: string }>();
  const ids = due.results.map((r) => r.id);
  if (ids.length) {
    await env.QUEUE.sendBatch(ids.map((jobId) => ({ body: { jobId } satisfies JobMessage, contentType: 'json' as const })));
  }
  const result: CronResult = {
    recovered: stale.results.length,
    failed: stale.results.filter((j) => j.status === 'failed').length,
    requeued: ids,
  };
  if (result.recovered || ids.length) {
    console.info(`[afterplay] cron: recovered ${result.recovered} stalled job(s), re-enqueued ${ids.length}`);
  }
  return result;
}

export async function handleScheduled(_controller: ScheduledController, env: AppEnv, ctx: ExecutionContext): Promise<void> {
  ctx.waitUntil(requeueDueJobs(env, Date.now()));
}
