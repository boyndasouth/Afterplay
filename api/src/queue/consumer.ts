import { JobMessage } from '@afterplay/shared';
import type { AppEnv } from '../types';

/**
 * Queue consumer (same Worker). Day 3 scope: claim the job by moving it from 'pending' to
 * 'running' and log it. The message is only a wake-up; everything durable is in D1.
 */
export async function handleQueue(batch: MessageBatch<unknown>, env: AppEnv): Promise<void> {
  for (const message of batch.messages) {
    const parsed = JobMessage.safeParse(message.body);
    if (!parsed.success) {
      // Retrying a malformed message can't help; the job row (if any) stays for the cron.
      console.warn(`[afterplay] queue: dropped malformed message ${message.id}`);
      message.ack();
      continue;
    }
    const { jobId } = parsed.data;
    try {
      const now = Date.now();
      const claimed = await env.DB.prepare(
        `UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = ?2
          WHERE id = ?1 AND status IN ('pending', 'waiting_budget') AND COALESCE(next_run_at, 0) <= ?2
          RETURNING kind, ref_id, stage, attempts`,
      )
        .bind(jobId, now)
        .first<{ kind: string; ref_id: string; stage: string; attempts: number }>();
      if (!claimed) {
        // Unknown, already running/done, or not due yet: a duplicate or early wake-up.
        console.info(`[afterplay] queue: job ${jobId} not claimable, skipped`);
        message.ack();
        continue;
      }
      console.info(
        `[afterplay] queue: job ${jobId} (${claimed.kind} ${claimed.ref_id}) -> running, stage ${claimed.stage}, attempt ${claimed.attempts}`,
      );
      // TODO(day4): run pipeline stages 1-3 (transcribe -> align -> cluster) for this session,
      // then set the job 'done' (or 'waiting_budget' / 'failed'). Until then it stays 'running'.
      message.ack();
    } catch (err) {
      console.error(`[afterplay] queue: job ${jobId} failed: ${err instanceof Error ? err.message : 'unknown error'}`);
      message.retry({ delaySeconds: 30 });
    }
  }
}
