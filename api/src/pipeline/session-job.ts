/**
 * Per-session job (SPEC §10 stages 1-2), a small state machine in jobs.stage:
 *
 *   transcribe ──(all chunks done, or no audio consent)──▶ align ──▶ done (session 'processed')
 *
 * transcribe first waits for the audio to settle (the last PUT can land after /end): if a chunk
 * or /end arrived less than AUDIO_SETTLE_MS ago it returns `defer`, and the consumer re-enqueues
 * the job with a delay instead of sleeping in the Worker. It then transcribes up to
 * CHUNKS_PER_INVOCATION chunks per run, saving progress in jobs.cursor, so a long session (or one
 * paused by the budget guard) resumes where it stopped.
 */
import { audioChunkKey } from '@afterplay/shared';
import { AudioDecodeError, TransientAIError, BudgetExceededError, transcribe } from '../ai';
import { AUDIO_SETTLE_MS, CHUNKS_PER_INVOCATION } from '../config';
import { newId } from '../ids';
import type { AppEnv } from '../types';
import { PermanentJobError, type JobDeps, type JobRow, type StepResult } from '../queue/jobs';
import { alignUtterances } from './align';
import { cleanSegments } from './cleanup';
import { PIPELINE_EVENT_TYPES, extractSignals, type EventRow } from './signals';

type SessionRow = { id: string; consent_audio: number | null; ended_at: number | null };

export type ChunkInfo = { key: string; chunk: number; tStart: number; duration: number | null; uploaded: number };

const EVENT_TYPES_SQL = PIPELINE_EVENT_TYPES.map((t) => `'${t}'`).join(', ');
const round3 = (v: number) => Math.round(v * 1000) / 1000;

function finiteOrNull(v: string | undefined): number | null {
  if (v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** The session's chunks from R2, by chunk index, with timing from custom metadata. */
export async function listChunks(bucket: R2Bucket, sessionId: string): Promise<ChunkInfo[]> {
  const prefix = `audio/${sessionId}/`;
  const chunks: ChunkInfo[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, include: ['customMetadata'], ...(cursor ? { cursor } : {}) });
    for (const obj of page.objects) {
      const match = /^audio\/[^/]+\/(\d+)\.webm$/.exec(obj.key);
      if (!match) continue;
      const chunk = Number(match[1]);
      chunks.push({
        key: obj.key,
        chunk,
        tStart: finiteOrNull(obj.customMetadata?.['t_start']) ?? 0,
        duration: finiteOrNull(obj.customMetadata?.['duration']),
        uploaded: obj.uploaded.getTime(),
      });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return chunks.toSorted((a, b) => a.chunk - b.chunk);
}

/** Chunk indices missing between 0 and the highest one received. */
export function missingChunks(chunks: ChunkInfo[]): number[] {
  const have = new Set(chunks.map((c) => c.chunk));
  const top = chunks.at(-1)?.chunk ?? -1;
  const missing: number[] = [];
  for (let i = 0; i <= top; i++) if (!have.has(i)) missing.push(i);
  return missing;
}

async function setStage(env: AppEnv, jobId: string, stage: string, cursor: number, now: number): Promise<void> {
  await env.DB.prepare(`UPDATE jobs SET stage = ?2, cursor = ?3, updated_at = ?4 WHERE id = ?1`)
    .bind(jobId, stage, cursor, now)
    .run();
}

/** Stage 1. Returns null when every chunk is done and the job may move on to align. */
async function transcribeStage(env: AppEnv, job: JobRow, session: SessionRow, deps: JobDeps): Promise<StepResult | null> {
  if (session.consent_audio !== 1) {
    console.info(`[afterplay] session ${session.id}: no audio consent, transcription skipped`);
    return null;
  }
  const chunks = await listChunks(env.BUCKET, session.id);
  if (job.cursor === 0) {
    const lastArrival = Math.max(session.ended_at ?? 0, ...chunks.map((c) => c.uploaded));
    const settledAt = lastArrival + AUDIO_SETTLE_MS;
    if (deps.now() < settledAt) return { kind: 'defer', until: settledAt };
    const missing = missingChunks(chunks);
    if (missing.length) console.warn(`[afterplay] session ${session.id}: audio chunks ${missing.join(', ')} missing, carrying on`);
  }

  let cursor = job.cursor;
  const end = Math.min(chunks.length, cursor + CHUNKS_PER_INVOCATION);
  for (; cursor < end; cursor++) {
    const chunk = chunks[cursor];
    if (!chunk) break;
    const isLast = cursor === chunks.length - 1;
    const obj = await env.BUCKET.get(chunk.key);
    let rows: { id: string; s: number; e: number; text: string }[] = [];
    let model: string | null = null;
    if (!obj) {
      console.warn(`[afterplay] session ${session.id}: chunk ${chunk.chunk} vanished from R2, skipped`);
    } else {
      try {
        const audio = new Uint8Array(await obj.arrayBuffer());
        const result = await transcribe(env.DB, deps.provider, { audio, durationSec: chunk.duration, now: deps.now });
        const { kept, dropped } = cleanSegments(result.segments);
        model = result.model;
        rows = kept.map((seg) => ({
          id: newId('utt', deps.now()),
          s: round3(chunk.tStart + seg.start),
          e: round3(chunk.tStart + seg.end),
          text: seg.text,
        }));
        // Counts and reasons only: transcripts stay out of the logs.
        const reasons = dropped.map((d) => d.reason).join(',');
        console.info(
          `[afterplay] session ${session.id}: chunk ${chunk.chunk} -> ${rows.length} utterances` +
            (dropped.length ? `, dropped ${dropped.length} (${reasons})` : '') +
            (result.discardedTail ? `, cut an invented tail of ${result.discardedTail.split(' ').length} words` : '') +
            `, ${result.neurons.toFixed(1)} neurons`,
        );
      } catch (err) {
        if (err instanceof BudgetExceededError || err instanceof TransientAIError) throw err;
        // Audio Workers AI cannot decode never decodes on retry: skip that chunk and keep the
        // session (failing it would also throw away its telemetry). Any other error is skipped
        // only on the last chunk, which can be truncated when the tab closes mid-recording.
        if (!(err instanceof AudioDecodeError) && !isLast) throw err;
        console.warn(
          `[afterplay] session ${session.id}: ${isLast ? 'last ' : ''}chunk ${chunk.chunk} unreadable, skipped: ${err instanceof Error ? err.message : 'unknown error'}`,
        );
      }
    }
    // Atomic per chunk: replacing its lines and advancing the cursor commit together, so a
    // retry never duplicates utterances and never re-spends on a chunk that was saved.
    const key = audioChunkKey(session.id, chunk.chunk);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM utterances WHERE audio_key = ?1').bind(key),
      env.DB.prepare(
        `INSERT INTO utterances (id, session_id, t_start, t_end, text, audio_key, chunk, model)
         SELECT json_extract(j.value, '$.id'), ?2, json_extract(j.value, '$.s'), json_extract(j.value, '$.e'),
                json_extract(j.value, '$.text'), ?3, ?4, ?5
         FROM json_each(?1) AS j`,
      ).bind(JSON.stringify(rows), session.id, key, chunk.chunk, model),
      env.DB.prepare('UPDATE jobs SET cursor = ?2, updated_at = ?3 WHERE id = ?1').bind(job.id, cursor + 1, deps.now()),
    ]);
  }
  if (cursor < chunks.length) return { kind: 'continue' };
  return null;
}

/** Stage 2: link utterances to the nearest friction signal and to the zone at t_start. */
async function alignStage(env: AppEnv, sessionId: string): Promise<void> {
  const [events, positions, utterances] = await env.DB.batch([
    env.DB.prepare(
      `SELECT id, session_id, t, type, x, y, zone_id, data FROM events
        WHERE session_id = ?1 AND type IN (${EVENT_TYPES_SQL}) ORDER BY t, id`,
    ).bind(sessionId),
    env.DB.prepare('SELECT t, zone_id FROM positions WHERE session_id = ?1 ORDER BY t').bind(sessionId),
    env.DB.prepare('SELECT id, t_start FROM utterances WHERE session_id = ?1 ORDER BY t_start').bind(sessionId),
  ]);
  const signals = extractSignals((events?.results ?? []) as EventRow[]);
  const aligned = alignUtterances(
    (utterances?.results ?? []) as { id: string; t_start: number }[],
    signals,
    (positions?.results ?? []) as { t: number; zone_id: string | null }[],
  );
  if (aligned.length === 0) return;
  await env.DB.prepare(
    `UPDATE utterances
        SET friction_event_id = json_extract(j.value, '$.e'), zone_id = json_extract(j.value, '$.z')
       FROM json_each(?1) AS j
      WHERE utterances.id = json_extract(j.value, '$.id')`,
  )
    .bind(JSON.stringify(aligned.map((a) => ({ id: a.id, e: a.frictionEventId, z: a.zoneId }))))
    .run();
}

export async function runSessionJob(env: AppEnv, job: JobRow, deps: JobDeps): Promise<StepResult> {
  const session = await env.DB.prepare('SELECT id, consent_audio, ended_at FROM sessions WHERE id = ?1')
    .bind(job.ref_id)
    .first<SessionRow>();
  if (!session) throw new PermanentJobError(`session ${job.ref_id} not found`);

  if (job.stage === 'transcribe') {
    const step = await transcribeStage(env, job, session, deps);
    if (step) return step;
    await setStage(env, job.id, 'align', 0, deps.now());
    job = { ...job, stage: 'align', cursor: 0 };
  }
  if (job.stage === 'align') {
    await alignStage(env, session.id);
    await setStage(env, job.id, 'done', 0, deps.now());
    return { kind: 'done' };
  }
  if (job.stage === 'done') return { kind: 'done' };
  throw new PermanentJobError(`unknown session job stage '${job.stage}'`);
}
