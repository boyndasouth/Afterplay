import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { AudioChunkResponse, MAX_AUDIO_CHUNK_BYTES, MAX_AUDIO_CHUNKS } from '@afterplay/shared';
import { api, createPlaytest, createSession, fakeWebm, fixtureId, postJson, putAudio } from './helpers';

async function consentingSession() {
  const { playtestId } = await createPlaytest();
  return createSession(playtestId, true);
}

async function getObject(key: string): Promise<R2ObjectBody> {
  const obj = await env.BUCKET.get(key);
  if (!obj) throw new Error(`missing R2 object ${key}`);
  return obj;
}

describe('PUT /v1/sessions/:id/audio/:chunk', () => {
  it('stores the chunk at audio/{sessionId}/{chunk}.webm with its session-clock start time', async () => {
    const s = await consentingSession();
    const body = fakeWebm(4096);
    const res = await putAudio(s.sessionId, 0, s.uploadToken, body, {
      'X-Afterplay-Chunk-Start': '3.25',
      'X-Afterplay-Chunk-Duration': '30.012',
    });
    expect(res.status).toBe(201);
    const json = AudioChunkResponse.parse(await res.json());
    expect(json).toEqual({ chunk: 0, key: `audio/${s.sessionId}/0.webm`, stored: true });

    const obj = await getObject(`audio/${s.sessionId}/0.webm`);
    expect(new Uint8Array(await obj.arrayBuffer())).toEqual(body);
    expect(obj.httpMetadata?.contentType).toBe('audio/webm;codecs=opus');
    expect(obj.customMetadata).toMatchObject({ session_id: s.sessionId, chunk: '0', t_start: '3.25', duration: '30.012' });

    const second = await putAudio(s.sessionId, 1, s.uploadToken, fakeWebm(100), { 'X-Afterplay-Chunk-Start': '33.3' });
    expect(second.status).toBe(201);
    const listed = await env.BUCKET.list({ prefix: `audio/${s.sessionId}/` });
    expect(new Set(listed.objects.map((o) => o.key))).toEqual(new Set([`audio/${s.sessionId}/0.webm`, `audio/${s.sessionId}/1.webm`]));
  });

  it('rejects audio for a session without consent (403) and stores nothing', async () => {
    const { playtestId } = await createPlaytest();
    const s = await createSession(playtestId, false);
    const res = await putAudio(s.sessionId, 0, s.uploadToken);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'audio_not_consented' });
    expect((await env.BUCKET.list({ prefix: `audio/${s.sessionId}/` })).objects).toHaveLength(0);
  });

  it('allows chunks 0..119 and rejects chunk 120 and beyond (422)', async () => {
    const s = await consentingSession();
    expect((await putAudio(s.sessionId, MAX_AUDIO_CHUNKS - 1, s.uploadToken)).status).toBe(201);
    for (const chunk of [MAX_AUDIO_CHUNKS, 500, 9999]) {
      const res = await putAudio(s.sessionId, chunk, s.uploadToken);
      expect({ chunk, status: res.status }).toEqual({ chunk, status: 422 });
    }
    for (const chunk of ['-1', '01', '1.5', 'abc', '12345']) {
      const res = await putAudio(s.sessionId, chunk, s.uploadToken);
      expect({ chunk, status: res.status }).toEqual({ chunk, status: 400 });
    }
    const listed = await env.BUCKET.list({ prefix: `audio/${s.sessionId}/` });
    expect(listed.objects.map((o) => o.key)).toEqual([`audio/${s.sessionId}/119.webm`]);
  });

  it('returns 401 for a missing, wrong or foreign token and an unknown session', async () => {
    const s = await consentingSession();
    const other = await consentingSession();
    expect((await putAudio(s.sessionId, 0, undefined)).status).toBe(401);
    expect((await putAudio(s.sessionId, 0, 'A'.repeat(43))).status).toBe(401);
    expect((await putAudio(s.sessionId, 0, other.uploadToken)).status).toBe(401);
    expect((await putAudio(fixtureId('ses', 99), 0, s.uploadToken)).status).toBe(401);
    expect((await env.BUCKET.list({ prefix: `audio/${s.sessionId}/` })).objects).toHaveLength(0);
  });

  it('is idempotent: re-sending a stored chunk returns 200 stored=false and keeps the first upload', async () => {
    const s = await consentingSession();
    const first = fakeWebm(2048, 1);
    expect((await putAudio(s.sessionId, 4, s.uploadToken, first, { 'X-Afterplay-Chunk-Start': '120' })).status).toBe(201);

    const retry = await putAudio(s.sessionId, 4, s.uploadToken, fakeWebm(3000, 2), { 'X-Afterplay-Chunk-Start': '999' });
    expect(retry.status).toBe(200);
    expect(AudioChunkResponse.parse(await retry.json())).toEqual({ chunk: 4, key: `audio/${s.sessionId}/4.webm`, stored: false });

    const obj = await getObject(`audio/${s.sessionId}/4.webm`);
    expect(new Uint8Array(await obj.arrayBuffer())).toEqual(first);
    expect(obj.customMetadata?.['t_start']).toBe('120');
  });

  it('enforces the size cap (413), the content type (415), a body and a valid start time (400)', async () => {
    const s = await consentingSession();
    const huge = await putAudio(s.sessionId, 0, s.uploadToken, fakeWebm(MAX_AUDIO_CHUNK_BYTES + 1));
    expect(huge.status).toBe(413);
    expect((await putAudio(s.sessionId, 0, s.uploadToken, fakeWebm(), { 'Content-Type': 'audio/wav' })).status).toBe(415);
    expect((await putAudio(s.sessionId, 0, s.uploadToken, fakeWebm(), { 'Content-Type': 'application/octet-stream' })).status).toBe(415);
    expect((await putAudio(s.sessionId, 0, s.uploadToken, new Uint8Array(0))).status).toBe(400);
    expect((await putAudio(s.sessionId, 0, s.uploadToken, fakeWebm(), { 'X-Afterplay-Chunk-Start': 'soon' })).status).toBe(400);
    expect((await putAudio(s.sessionId, 0, s.uploadToken, fakeWebm(), { 'X-Afterplay-Chunk-Start': '-1' })).status).toBe(400);
    expect((await env.BUCKET.list({ prefix: `audio/${s.sessionId}/` })).objects).toHaveLength(0);
    // A plain audio/webm content type (no codecs parameter) is fine.
    expect((await putAudio(s.sessionId, 0, s.uploadToken, fakeWebm(), { 'Content-Type': 'audio/webm' })).status).toBe(201);
  });

  it('accepts the last chunk after /end (it may land after the session ended)', async () => {
    const s = await consentingSession();
    expect((await postJson(`/v1/sessions/${s.sessionId}/end`, { reason: 'quit' }, s.uploadToken)).status).toBe(200);
    expect((await putAudio(s.sessionId, 2, s.uploadToken)).status).toBe(201);
  });

  it('answers the CORS preflight for the player origin only', async () => {
    const s = await consentingSession();
    const preflight = (origin: string) =>
      api(`/v1/sessions/${s.sessionId}/audio/0`, {
        method: 'OPTIONS',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': 'PUT',
          'Access-Control-Request-Headers': 'authorization,content-type,x-afterplay-chunk-start',
        },
      });
    const ok = await preflight('http://localhost:5173');
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');
    expect(ok.headers.get('Access-Control-Allow-Headers')?.toLowerCase()).toContain('x-afterplay-chunk-start');
    const evil = await preflight('https://evil.example');
    expect(evil.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});
