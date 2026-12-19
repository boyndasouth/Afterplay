import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  CreatePlaytestResponse,
  CreateSessionResponse,
  EndSessionResponse,
  EventBatchResponse,
  MAX_BATCH_BYTES,
  type Event,
} from '@afterplay/shared';
import { sha256Hex } from '../src/ids';
import { api, createPlaytest, createSession, fixtureId, makeEvent, postEvents, postJson } from './helpers';

async function count(sql: string, ...params: unknown[]): Promise<number> {
  const row = await env.DB.prepare(sql).bind(...params).first<{ n: number }>();
  return row?.n ?? 0;
}

describe('POST /v1/playtests', () => {
  it('returns a pt_ id and an owner token that is stored only as its SHA-256 hash', async () => {
    const res = await postJson('/v1/playtests', { game: 'Ember Hollow', build: '0.1' });
    expect(res.status).toBe(201);
    const body = CreatePlaytestResponse.parse(await res.json());
    const row = await env.DB.prepare('SELECT * FROM playtests WHERE id = ?1').bind(body.playtestId).first();
    expect(row).toMatchObject({ game: 'Ember Hollow', build: '0.1', owner_token_hash: await sha256Hex(body.ownerToken) });
    expect(JSON.stringify(row)).not.toContain(body.ownerToken);
  });

  it('rejects an invalid body with 400', async () => {
    const res = await postJson('/v1/playtests', { game: 42 });
    expect(res.status).toBe(400);
  });
});

describe('POST /v1/sessions', () => {
  it('assigns T1..Tn per playtest, status live, and stores only the token hash', async () => {
    const a = await createPlaytest();
    const b = await createPlaytest();
    const s1 = await createSession(a.playtestId);
    const s2 = await createSession(a.playtestId);
    const other = await createSession(b.playtestId);
    expect([s1.testerLabel, s2.testerLabel, other.testerLabel]).toEqual(['T1', 'T2', 'T1']);
    CreateSessionResponse.parse(s1);

    const row = await env.DB.prepare('SELECT * FROM sessions WHERE id = ?1').bind(s1.sessionId).first();
    expect(row).toMatchObject({ playtest_id: a.playtestId, status: 'live', consent_audio: 0 });
    expect(row?.['upload_token_hash']).toBe(await sha256Hex(s1.uploadToken));
    expect(JSON.stringify(row)).not.toContain(s1.uploadToken);
  });

  it('returns 404 for an unknown playtest and 400 for a malformed id', async () => {
    const missing = await postJson('/v1/sessions', { playtestId: 'pt_01JZZZZZZZZZZZZZZZZZZZZZZZ', consentAudio: false });
    expect(missing.status).toBe(404);
    const bad = await postJson('/v1/sessions', { playtestId: 'pt_local', consentAudio: false });
    expect(bad.status).toBe(400);
  });
});

describe('POST /v1/sessions/:id/events', () => {
  it('splits pos samples into positions and everything else into events', async () => {
    const { playtestId } = await createPlaytest();
    const s = await createSession(playtestId);
    const batch: Event[] = [
      makeEvent(s.sessionId, 'session_start', { data: { addon_version: '0.1.0' } }),
      makeEvent(s.sessionId, 'pos', { zone_id: 'spike_corridor' }),
      makeEvent(s.sessionId, 'pos'),
      makeEvent(s.sessionId, 'death', { zone_id: 'spike_corridor', node_path: 'Level2/Zones/SpikeCorridor', data: { cause: 'spikes' } }),
      makeEvent(s.sessionId, 'pos'),
    ];
    const res = await postEvents(s.sessionId, s.uploadToken, batch);
    expect(res.status).toBe(200);
    expect(EventBatchResponse.parse(await res.json())).toEqual({ accepted: 5, inserted: { events: 2, positions: 3 } });

    expect(await count('SELECT COUNT(*) AS n FROM events WHERE session_id = ?1', s.sessionId)).toBe(2);
    expect(await count('SELECT COUNT(*) AS n FROM positions WHERE session_id = ?1', s.sessionId)).toBe(3);
    expect(await count(`SELECT COUNT(*) AS n FROM events WHERE type = 'pos'`)).toBe(0);

    const death = await env.DB.prepare(`SELECT * FROM events WHERE session_id = ?1 AND type = 'death'`).bind(s.sessionId).first();
    expect(death).toMatchObject({ zone_id: 'spike_corridor', node_path: 'Level2/Zones/SpikeCorridor' });
    expect(JSON.parse(String(death?.['data']))).toEqual({ cause: 'spikes' });
    const pos = await env.DB.prepare('SELECT * FROM positions WHERE id = ?1').bind(batch[1]?.id).first();
    expect(pos).toMatchObject({ session_id: s.sessionId, zone_id: 'spike_corridor', x: batch[1]?.x, y: batch[1]?.y });
  });

  it('is idempotent: re-POSTing the same event ids inserts nothing new', async () => {
    const { playtestId } = await createPlaytest();
    const s = await createSession(playtestId);
    const batch = [makeEvent(s.sessionId, 'idle_start'), makeEvent(s.sessionId, 'pos'), makeEvent(s.sessionId, 'idle_end')];

    const first = EventBatchResponse.parse(await (await postEvents(s.sessionId, s.uploadToken, batch)).json());
    const again = await postEvents(s.sessionId, s.uploadToken, batch);
    expect(again.status).toBe(200);
    const second = EventBatchResponse.parse(await again.json());

    expect(first.inserted).toEqual({ events: 2, positions: 1 });
    expect(second).toEqual({ accepted: 3, inserted: { events: 0, positions: 0 } });
    expect(await count('SELECT COUNT(*) AS n FROM events WHERE session_id = ?1', s.sessionId)).toBe(2);
    expect(await count('SELECT COUNT(*) AS n FROM positions WHERE session_id = ?1', s.sessionId)).toBe(1);
  });

  it('rejects more than 200 events with 413 and writes nothing', async () => {
    const { playtestId } = await createPlaytest();
    const s = await createSession(playtestId);
    const batch = Array.from({ length: 201 }, () => makeEvent(s.sessionId, 'pos'));
    const res = await postEvents(s.sessionId, s.uploadToken, batch);
    expect(res.status).toBe(413);
    expect(await count('SELECT COUNT(*) AS n FROM positions WHERE session_id = ?1', s.sessionId)).toBe(0);
  });

  it('rejects a body over 64 KB with 413 even when the event count is fine', async () => {
    const { playtestId } = await createPlaytest();
    const s = await createSession(playtestId);
    const filler = 'x'.repeat(900);
    const batch = Array.from({ length: 100 }, () => makeEvent(s.sessionId, 'custom', { data: { name: 'note', filler } }));
    const body = JSON.stringify({ events: batch });
    expect(new TextEncoder().encode(body).length).toBeGreaterThan(MAX_BATCH_BYTES);

    const res = await api(`/v1/sessions/${s.sessionId}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.uploadToken}` },
      body,
    });
    expect(res.status).toBe(413);
    expect(await count('SELECT COUNT(*) AS n FROM events WHERE session_id = ?1', s.sessionId)).toBe(0);
  });

  it('returns 401 for a missing, malformed or wrong token, and for an unknown session', async () => {
    const { playtestId } = await createPlaytest();
    const s = await createSession(playtestId);
    const batch = [makeEvent(s.sessionId, 'checkpoint')];

    expect((await postEvents(s.sessionId, undefined, batch)).status).toBe(401);
    expect((await postEvents(s.sessionId, 'short', batch)).status).toBe(401);
    expect((await postEvents(s.sessionId, 'A'.repeat(43), batch)).status).toBe(401);
    const unknown = fixtureId('ses', 424242);
    expect((await postEvents(unknown, s.uploadToken, [makeEvent(unknown, 'checkpoint')])).status).toBe(401);
    expect(await count('SELECT COUNT(*) AS n FROM events WHERE session_id = ?1', s.sessionId)).toBe(0);
  });

  it("returns 401 when a valid token is used on another session's endpoint", async () => {
    const { playtestId } = await createPlaytest();
    const mine = await createSession(playtestId);
    const theirs = await createSession(playtestId);
    const res = await postEvents(theirs.sessionId, mine.uploadToken, [makeEvent(theirs.sessionId, 'death')]);
    expect(res.status).toBe(401);
    const end = await postJson(`/v1/sessions/${theirs.sessionId}/end`, {}, mine.uploadToken);
    expect(end.status).toBe(401);
    expect(await count('SELECT COUNT(*) AS n FROM events WHERE session_id = ?1', theirs.sessionId)).toBe(0);
  });

  it('rejects events whose session_id differs from the URL', async () => {
    const { playtestId } = await createPlaytest();
    const s = await createSession(playtestId);
    const res = await postEvents(s.sessionId, s.uploadToken, [makeEvent(fixtureId('ses', 7), 'death')]);
    expect(res.status).toBe(400);
  });

  it('returns 400 for malformed JSON and for invalid events', async () => {
    const { playtestId } = await createPlaytest();
    const s = await createSession(playtestId);
    const malformed = await api(`/v1/sessions/${s.sessionId}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.uploadToken}` },
      body: '{"events": [',
    });
    expect(malformed.status).toBe(400);
    const badType = await postEvents(s.sessionId, s.uploadToken, [
      { ...makeEvent(s.sessionId, 'death'), type: 'teleport' as Event['type'] },
    ]);
    expect(badType.status).toBe(400);
  });

  it('limits a session to a burst of 5 POSTs, then about 1 per second (429)', async () => {
    const { playtestId } = await createPlaytest();
    const s = await createSession(playtestId);
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await postEvents(s.sessionId, s.uploadToken, [makeEvent(s.sessionId, 'pos')])).status);
    }
    expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(statuses[5]).toBe(429);
  });
});

describe('POST /v1/sessions/:id/end', () => {
  it("sets status 'ended' and ended_at, and creates exactly one pending session job", async () => {
    const { playtestId } = await createPlaytest();
    const s = await createSession(playtestId);

    const res = await postJson(`/v1/sessions/${s.sessionId}/end`, { reason: 'pagehide' }, s.uploadToken);
    expect(res.status).toBe(200);
    const body = EndSessionResponse.parse(await res.json());

    const session = await env.DB.prepare('SELECT status, ended_at FROM sessions WHERE id = ?1').bind(s.sessionId).first();
    expect(session?.['status']).toBe('ended');
    expect(typeof session?.['ended_at']).toBe('number');

    const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?1').bind(body.jobId).first();
    expect(job).toMatchObject({ kind: 'session', ref_id: s.sessionId, status: 'pending', attempts: 0 });

    // A repeated /end (e.g. a retried beacon) is a no-op that returns the same job.
    const again = EndSessionResponse.parse(await (await postJson(`/v1/sessions/${s.sessionId}/end`, {}, s.uploadToken)).json());
    expect(again.jobId).toBe(body.jobId);
    expect(await count(`SELECT COUNT(*) AS n FROM jobs WHERE ref_id = ?1`, s.sessionId)).toBe(1);
  });

  it('still accepts late events from the unload flush after /end', async () => {
    const { playtestId } = await createPlaytest();
    const s = await createSession(playtestId);
    await postJson(`/v1/sessions/${s.sessionId}/end`, {}, s.uploadToken);
    const res = await postEvents(s.sessionId, s.uploadToken, [makeEvent(s.sessionId, 'quit')]);
    expect(res.status).toBe(200);
  });

  it('returns 401 without a token', async () => {
    const { playtestId } = await createPlaytest();
    const s = await createSession(playtestId);
    expect((await postJson(`/v1/sessions/${s.sessionId}/end`, {})).status).toBe(401);
    expect(await count(`SELECT COUNT(*) AS n FROM jobs WHERE ref_id = ?1`, s.sessionId)).toBe(0);
  });
});
