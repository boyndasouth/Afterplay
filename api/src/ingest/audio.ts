import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { bodyLimit } from 'hono/body-limit';
import {
  AUDIO_CHUNK_DURATION_HEADER,
  AUDIO_CHUNK_START_HEADER,
  AudioChunkIndex,
  AudioSeconds,
  MAX_AUDIO_CHUNKS,
  MAX_AUDIO_CHUNK_BYTES,
  audioChunkKey,
  type AudioChunkResponse,
} from '@afterplay/shared';
import { sessionAuth } from '../auth';
import type { AppBindings } from '../types';

export const audio = new Hono<AppBindings>();

const tooLarge = { error: 'chunk_too_large', maxBytes: MAX_AUDIO_CHUNK_BYTES };

/** WebM only (Opus inside, as MediaRecorder writes it). Parameters such as codecs=opus are allowed. */
function isWebm(contentType: string | undefined): boolean {
  return /^audio\/webm\s*(;|$)/i.test(contentType?.trim() ?? '');
}

/** Audio needs explicit consent (SPEC §12), checked against D1 rather than anything the client says. */
const requireConsent = createMiddleware<AppBindings>(async (c, next) => {
  const { id, status } = c.get('session');
  if (status !== 'live' && status !== 'ended') return c.json({ error: 'session_closed' }, 409);
  const row = await c.env.DB.prepare('SELECT consent_audio FROM sessions WHERE id = ?1')
    .bind(id)
    .first<{ consent_audio: number | null }>();
  if (row?.consent_audio !== 1) return c.json({ error: 'audio_not_consented' }, 403);
  await next();
});

/**
 * PUT /v1/sessions/:id/audio/:chunk
 * - session token, consent_audio = 1, status live or ended (the last chunk may land after /end)
 * - chunk 0..119, Content-Type audio/webm, body 1 B..512 KB, chunk start time in a header
 * - writes audio/{sessionId}/{chunk}.webm with the timing in R2 custom metadata
 * - idempotent: a re-sent chunk that is already stored returns 200 with stored=false, and the
 *   first upload is kept (R2 conditional put with If-None-Match: *)
 */
audio.put(
  '/:id/audio/:chunk',
  sessionAuth,
  requireConsent,
  async (c, next) => {
    const chunk = AudioChunkIndex.safeParse(c.req.param('chunk'));
    if (!chunk.success) return c.json({ error: 'invalid_chunk' }, 400);
    if (chunk.data >= MAX_AUDIO_CHUNKS) return c.json({ error: 'chunk_limit', maxChunks: MAX_AUDIO_CHUNKS }, 422);
    if (!isWebm(c.req.header('Content-Type'))) return c.json({ error: 'unsupported_media_type' }, 415);
    if (!AudioSeconds.safeParse(c.req.header(AUDIO_CHUNK_START_HEADER)).success) {
      return c.json({ error: 'invalid_chunk_start', header: AUDIO_CHUNK_START_HEADER }, 400);
    }
    const duration = c.req.header(AUDIO_CHUNK_DURATION_HEADER);
    if (duration !== undefined && !AudioSeconds.safeParse(duration).success) {
      return c.json({ error: 'invalid_chunk_duration', header: AUDIO_CHUNK_DURATION_HEADER }, 400);
    }
    await next();
  },
  bodyLimit({ maxSize: MAX_AUDIO_CHUNK_BYTES, onError: (c) => c.json(tooLarge, 413) }),
  async (c) => {
    const sessionId = c.get('session').id;
    const chunk = AudioChunkIndex.parse(c.req.param('chunk'));
    // R2 needs a known length; the body is capped above, so buffering it is cheap.
    const body = await c.req.arrayBuffer();
    if (body.byteLength === 0) return c.json({ error: 'empty_chunk' }, 400);
    if (body.byteLength > MAX_AUDIO_CHUNK_BYTES) return c.json(tooLarge, 413);

    const tStart = AudioSeconds.parse(c.req.header(AUDIO_CHUNK_START_HEADER));
    const durationHeader = c.req.header(AUDIO_CHUNK_DURATION_HEADER);
    const customMetadata: Record<string, string> = {
      session_id: sessionId,
      chunk: String(chunk),
      // Seconds on the game's session clock when MediaRecorder started this chunk (SPEC §10 stage 1).
      t_start: String(tStart),
      uploaded_at: String(Date.now()),
    };
    if (durationHeader !== undefined) customMetadata['duration'] = String(AudioSeconds.parse(durationHeader));

    const key = audioChunkKey(sessionId, chunk);
    const put = await c.env.BUCKET.put(key, body, {
      onlyIf: new Headers({ 'If-None-Match': '*' }),
      httpMetadata: { contentType: 'audio/webm;codecs=opus' },
      customMetadata,
    });
    const res: AudioChunkResponse = { chunk, key, stored: put !== null };
    return c.json(res, put ? 201 : 200);
  },
);
