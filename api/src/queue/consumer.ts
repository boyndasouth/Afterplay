import { JobMessage } from '@afterplay/shared';
import { BudgetExceededError, workersAIProvider } from '../ai';
import { JOB_MAX_ATTEMPTS, RETRY_BASE_DELAY_SEC } from '../config';
import { runSessionJob } from '../pipeline/session-job';
import { runSynthesisJob } from '../pipeline/synthesis-job';
import type { AppEnv } from '../types';
import { PermanentJobError, enqueueJob, errorText, type JobDeps, type JobRow, type StepResult } from './jobs';

export type ProcessOutcome = 'skipped' | StepResult['kind'] | 'waiting_budget' | 'retry' | 'failed';

/**
 * Claims, runs and settles one job. The queue message is only a wake-up: every durable fact
 * (stage, cursor, attempts, next_run_at, error) is in the jobs row, and retries are counted there,
 * not by the queue (free-plan messages are deleted after 3 deliveries and expire after 24 h).
 *
 *   done      → job 'done'; a session job also marks the session 'processed'
 *   continue  → 'pending', due now, re-enqueued now (next slice of audio chunks)
 *   defer     → 'pending', due at `until`, re-enqueued with that delay (audio still settling)
 *   budget    → 'waiting_budget' until 00:00 UTC; the cron wakes it, attempts unchanged
 *   error     → attempts + 1; 'pending' with exponential backoff, or 'failed' with the error
 *               saved (and the session 'failed') after JOB_MAX_ATTEMPTS
 */
export async function processJob(env: AppEnv, jobId: string, deps: JobDeps): Promise<ProcessOutcome> {
  const now = deps.now();
  const job = await env.DB.prepare(
    `UPDATE jobs SET status = 'running', updated_at = ?2
      WHERE id = ?1 AND status IN ('pending', 'waiting_budget') AND COALESCE(next_run_at, 0) <= ?2
      RETURNING id, kind, ref_id, stage, attempts, COALESCE(cursor, 0) AS cursor`,
  )
    .bind(jobId, now)
    .first<JobRow>();
  if (!job) {
    // Unknown, already running/done, or not due yet: a duplicate or early wake-up.
    console.info(`[afterplay] queue: job ${jobId} not claimable, skipped`);
    return 'skipped';
  }
  console.info(`[afterplay] queue: job ${jobId} (${job.kind} ${job.ref_id}) running, stage ${job.stage}`);

  try {
    const step = job.kind === 'session' ? await runSessionJob(env, job, deps) : await runSynthesisJob(env, job, deps);
    const t = deps.now();
    if (step.kind === 'done') {
      const statements = [
        env.DB.prepare(`UPDATE jobs SET status = 'done', error = NULL, updated_at = ?2 WHERE id = ?1`).bind(job.id, t),
      ];
      if (job.kind === 'session') {
        statements.push(env.DB.prepare(`UPDATE sessions SET status = 'processed' WHERE id = ?1`).bind(job.ref_id));
      }
      await env.DB.batch(statements);
      console.info(`[afterplay] queue: job ${jobId} done`);
      return 'done';
    }
    const until = step.kind === 'defer' ? step.until : t;
    await env.DB.prepare(`UPDATE jobs SET status = 'pending', next_run_at = ?2, updated_at = ?3 WHERE id = ?1`)
      .bind(job.id, until, t)
      .run();
    await enqueueJob(env, job.id, (until - t) / 1000);
    if (step.kind === 'defer') console.info(`[afterplay] queue: job ${jobId} waits for audio until ${new Date(until).toISOString()}`);
    return step.kind;
  } catch (err) {
    const t = deps.now();
    if (err instanceof BudgetExceededError) {
      await env.DB.prepare(
        `UPDATE jobs SET status = 'waiting_budget', next_run_at = ?2, error = ?3, updated_at = ?4 WHERE id = ?1`,
      )
        .bind(job.id, err.resumeAt, errorText(err), t)
        .run();
      console.warn(`[afterplay] queue: job ${jobId} waiting for tomorrow's AI budget: ${err.message}`);
      return 'waiting_budget';
    }
    const attempts = job.attempts + 1;
    const message = errorText(err);
    if (err instanceof PermanentJobError || attempts >= JOB_MAX_ATTEMPTS) {
      const statements = [
        env.DB.prepare(`UPDATE jobs SET status = 'failed', attempts = ?2, error = ?3, updated_at = ?4 WHERE id = ?1`).bind(
          job.id,
          attempts,
          message,
          t,
        ),
      ];
      if (job.kind === 'session') {
        statements.push(env.DB.prepare(`UPDATE sessions SET status = 'failed' WHERE id = ?1`).bind(job.ref_id));
      }
      await env.DB.batch(statements);
      console.error(`[afterplay] queue: job ${jobId} failed after ${attempts} attempt(s): ${message}`);
      return 'failed';
    }
    const delaySec = RETRY_BASE_DELAY_SEC * 2 ** (attempts - 1);
    await env.DB.prepare(
      `UPDATE jobs SET status = 'pending', attempts = ?2, error = ?3, next_run_at = ?4, updated_at = ?5 WHERE id = ?1`,
    )
      .bind(job.id, attempts, message, t + delaySec * 1000, t)
      .run();
    await enqueueJob(env, job.id, delaySec);
    console.warn(`[afterplay] queue: job ${jobId} attempt ${attempts} failed, retry in ${delaySec}s: ${message}`);
    return 'retry';
  }
}

/** Queue consumer (same Worker). One job per message; jobs in a batch run one after another. */
export async function handleQueue(batch: MessageBatch<unknown>, env: AppEnv): Promise<void> {
  const deps: JobDeps = { provider: workersAIProvider(env.AI), now: Date.now };
  for (const message of batch.messages) {
    const parsed = JobMessage.safeParse(message.body);
    if (!parsed.success) {
      // Retrying a malformed message can't help; the job row (if any) stays for the cron.
      console.warn(`[afterplay] queue: dropped malformed message ${message.id}`);
      message.ack();
      continue;
    }
    try {
      await processJob(env, parsed.data.jobId, deps);
      message.ack();
    } catch (err) {
      // Only D1 itself failing gets here (job errors are settled in the row above). If the
      // queue gives up, the cron still finds the job: 'pending' when due, 'running' when stale.
      console.error(`[afterplay] queue: job ${parsed.data.jobId} could not be settled: ${errorText(err)}`);
      message.retry({ delaySeconds: 30 });
    }
  }
}
