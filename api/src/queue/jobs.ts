import type { JobMessage } from '@afterplay/shared';
import type { AIProvider } from '../ai';
import type { AppEnv } from '../types';

/** The claimed job, as the runners see it. */
export type JobRow = {
  id: string;
  kind: 'session' | 'synthesis';
  ref_id: string;
  stage: string;
  attempts: number;
  cursor: number;
};

/** What a runner asks the consumer to do next. Errors are thrown instead. */
export type StepResult =
  | { kind: 'done' }
  /** More work left (e.g. more audio chunks): run again straight away. */
  | { kind: 'continue' }
  /** Not ready yet (audio still arriving): run again at `until` (Unix ms). */
  | { kind: 'defer'; until: number };

export type JobDeps = {
  provider: AIProvider;
  now: () => number;
};

/** A failure retrying cannot fix (e.g. the session row is gone): fail the job now. */
export class PermanentJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentJobError';
  }
}

/**
 * Sends the wake-up for a job. The message is only {jobId} (< 1 KB, SPEC §13 rule 4): if it is
 * lost or expires, the job row in D1 is still due and the cron sends it again. Never call this
 * per event or per audio chunk.
 */
export async function enqueueJob(env: AppEnv, jobId: string, delaySeconds = 0): Promise<boolean> {
  const message: JobMessage = { jobId };
  try {
    await env.QUEUE.send(message, {
      contentType: 'json',
      ...(delaySeconds > 0 ? { delaySeconds: Math.min(Math.ceil(delaySeconds), 86_400) } : {}),
    });
    return true;
  } catch (err) {
    console.error(`[afterplay] enqueue ${jobId} failed: ${err instanceof Error ? err.message : 'unknown error'}`);
    return false;
  }
}

/** Short, single-line error text for jobs.error (no stack, capped). */
export function errorText(err: unknown): string {
  const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return text.replace(/\s+/g, ' ').slice(0, 500);
}
