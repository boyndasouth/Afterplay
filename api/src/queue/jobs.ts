import type { JobMessage } from '@afterplay/shared';
import type { AppEnv } from '../types';

/**
 * Sends the wake-up for a job. The message is only {jobId} (< 1 KB, SPEC §13 rule 4): if it is
 * lost or expires, the job row in D1 is still 'pending' and the cron re-enqueuer (later
 * milestone) sends it again. Never call this per event or per audio chunk.
 */
export async function enqueueJob(env: AppEnv, jobId: string): Promise<boolean> {
  const message: JobMessage = { jobId };
  try {
    await env.QUEUE.send(message, { contentType: 'json' });
    return true;
  } catch (err) {
    console.error(`[afterplay] enqueue ${jobId} failed: ${err instanceof Error ? err.message : 'unknown error'}`);
    return false;
  }
}
