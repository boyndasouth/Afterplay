/**
 * Job state machine against local D1/R2/Queue (Miniflare) with a fake AI provider: stage
 * transitions, the audio-settle deferral, retries counted in D1, the budget wait, idempotent
 * re-runs, cron recovery of lost messages, and synthesis. No real Workers AI calls.
 */
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { EndSessionResponse, SynthesizeResponse } from '@afterplay/shared';
import { nextUtcMidnight, utcDay } from '../src/ai';
import { STALE_RUNNING_MS, TRANSCRIBE_INITIAL_PROMPT, WHISPER_TURBO_MODEL } from '../src/config';
import { processJob } from '../src/queue/consumer';
import { requeueDueJobs } from '../src/queue/cron';
import type { JobDeps } from '../src/queue/jobs';
import type { EventRow } from '../src/pipeline/signals';
import { WHISPER_FIXTURES, fakeProvider } from './fake-ai';
import { SESSIONS, buildEmberHollow } from './fixtures/ember-hollow';
import { api, createPlaytest, createSession, fakeWebm, fixtureId, postJson, putAudio } from './helpers';

const SENT = { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } } as QueueSendResponse;
const SETTLED = 21_000; // just past AUDIO_SETTLE_MS

let send: MockInstance<Queue['send']>;
let sendBatch: MockInstance<Queue['sendBatch']>;
let logs: string[];

beforeEach(() => {
  send = vi.spyOn(env.QUEUE, 'send').mockResolvedValue(SENT);
  sendBatch = vi.spyOn(env.QUEUE, 'sendBatch').mockResolvedValue(SENT);
  logs = [];
  for (const level of ['info', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

const at = (ms: number) => () => ms;
const deps = (provider: JobDeps['provider'], now: () => number): JobDeps => ({ provider, now });

async function job(id: string) {
  return env.DB.prepare('SELECT * FROM jobs WHERE id = ?1').bind(id).first<Record<string, unknown>>();
}

async function sessionStatus(id: string) {
  const row = await env.DB.prepare('SELECT status FROM sessions WHERE id = ?1').bind(id).first<{ status: string }>();
  return row?.status;
}

/** A session with `chunks` uploaded (start times on the session clock), then ended. */
async function endedSession(consent: boolean, chunks: { index?: number; start: number; duration?: number }[] = []) {
  const { playtestId, ownerToken } = await createPlaytest();
  const s = await createSession(playtestId, consent);
  for (const [i, c] of chunks.entries()) {
    const headers: Record<string, string> = { 'X-Afterplay-Chunk-Start': String(c.start) };
    if (c.duration !== undefined) headers['X-Afterplay-Chunk-Duration'] = String(c.duration);
    const res = await putAudio(s.sessionId, c.index ?? i, s.uploadToken, fakeWebm(), headers);
    expect(res.status).toBe(201);
  }
  const end = await postJson(`/v1/sessions/${s.sessionId}/end`, { reason: 'quit' }, s.uploadToken);
  const { jobId } = EndSessionResponse.parse(await end.json());
  send.mockClear();
  return { playtestId, ownerToken, sessionId: s.sessionId, token: s.uploadToken, jobId };
}

async function insertEvents(events: EventRow[]) {
  await env.DB.prepare(
    `INSERT INTO events (id, session_id, t, type, x, y, zone_id, data)
     SELECT json_extract(j.value, '$.id'), json_extract(j.value, '$.session_id'), json_extract(j.value, '$.t'),
            json_extract(j.value, '$.type'), json_extract(j.value, '$.x'), json_extract(j.value, '$.y'),
            json_extract(j.value, '$.zone_id'), json_extract(j.value, '$.data')
     FROM json_each(?1) AS j`,
  )
    .bind(JSON.stringify(events))
    .run();
}

describe('per-session job', () => {
  it('no audio consent: skips transcription, aligns, marks the session processed', async () => {
    const { sessionId, jobId } = await endedSession(false);
    const provider = fakeProvider(WHISPER_FIXTURES.speechTurbo);
    expect(await processJob(env, jobId, deps(provider, Date.now))).toBe('done');
    expect(provider.calls).toHaveLength(0);
    expect(await job(jobId)).toMatchObject({ status: 'done', stage: 'done', attempts: 0, error: null });
    expect(await sessionStatus(sessionId)).toBe('processed');
  });

  it('waits for audio to settle with a delayed re-enqueue, then transcribes on the session clock', async () => {
    const { sessionId, jobId } = await endedSession(true, [
      { start: 12.5, duration: 29.9 },
      { start: 42.5, duration: 29.9 },
    ]);
    const provider = fakeProvider(WHISPER_FIXTURES.speechTurbo, WHISPER_FIXTURES.silentTurbo);

    // Right after /end: not settled. No sleeping: the job goes back to 'pending' with a delay.
    const t0 = Date.now();
    expect(await processJob(env, jobId, deps(provider, at(t0)))).toBe('defer');
    const deferred = await job(jobId);
    expect(deferred).toMatchObject({ status: 'pending', stage: 'transcribe', attempts: 0 });
    expect(Number(deferred?.['next_run_at'])).toBeGreaterThan(t0);
    const delay = send.mock.calls[0]?.[1]?.delaySeconds ?? 0;
    expect(delay).toBeGreaterThan(0);
    expect(delay).toBeLessThanOrEqual(21);
    expect(provider.calls).toHaveLength(0);

    // Early wake-up (before next_run_at) is ignored.
    expect(await processJob(env, jobId, deps(provider, at(t0 + 1_000)))).toBe('skipped');

    expect(await processJob(env, jobId, deps(provider, at(t0 + SETTLED)))).toBe('done');
    expect(provider.calls).toHaveLength(2);
    expect(provider.calls[0]?.vadFilter).toBe(true);
    expect(provider.calls[0]?.initialPrompt).toBe(TRANSCRIBE_INITIAL_PROMPT);

    const utts = await env.DB.prepare('SELECT * FROM utterances WHERE session_id = ?1').bind(sessionId).all();
    expect(utts.results).toHaveLength(1);
    expect(utts.results[0]).toMatchObject({
      t_start: 32.55, // chunk start 12.5 + segment start 20.05 (SPEC §10)
      t_end: 34.29,
      text: 'I feel like Joan could be hiring me.',
      audio_key: `audio/${sessionId}/0.webm`,
      chunk: 0,
      model: WHISPER_TURBO_MODEL,
    });
    expect(String(utts.results[0]?.['id'])).toMatch(/^utt_[0-9A-HJKMNP-TV-Z]{26}$/);
    const usage = await env.DB.prepare('SELECT neurons, calls FROM ai_usage WHERE model = ?1')
      .bind(WHISPER_TURBO_MODEL)
      .first<{ neurons: number; calls: number }>();
    expect(usage?.calls).toBeGreaterThanOrEqual(2);
    expect(await sessionStatus(sessionId)).toBe('processed');
  });

  it('aligns each utterance to the nearest friction event (±6 s) and the zone at t_start', async () => {
    const { sessionId, jobId } = await endedSession(true, [{ start: 12.5, duration: 29.9 }]);
    const idleStart = fixtureId('evt', 70_001);
    await insertEvents([
      { id: idleStart, session_id: sessionId, t: 28, type: 'idle_start', x: 1900, y: 480, zone_id: 'bridge', data: '{"since":24}' },
      { id: fixtureId('evt', 70_002), session_id: sessionId, t: 45, type: 'idle_end', x: 1900, y: 480, zone_id: 'bridge', data: '{"duration":21}' },
      { id: fixtureId('evt', 70_003), session_id: sessionId, t: 90, type: 'death', x: 1, y: 1, zone_id: 'bridge', data: null },
    ]);
    await env.DB.prepare(
      `INSERT INTO positions (id, session_id, t, x, y, zone_id) VALUES (?1, ?2, 20, 1800, 480, 'start_area'), (?3, ?2, 30, 1900, 480, 'bridge')`,
    )
      .bind(fixtureId('evt', 70_010), sessionId, fixtureId('evt', 70_011))
      .run();
    const provider = fakeProvider(WHISPER_FIXTURES.speechTurbo);
    expect(await processJob(env, jobId, deps(provider, at(Date.now() + SETTLED)))).toBe('done');
    const utt = await env.DB.prepare('SELECT t_start, friction_event_id, zone_id FROM utterances WHERE session_id = ?1')
      .bind(sessionId)
      .first();
    // 32.55 s falls inside the idle stretch 24-45 s; the player was on the bridge from t = 30.
    expect(utt).toEqual({ t_start: 32.55, friction_event_id: idleStart, zone_id: 'bridge' });
  });

  it('splits a long session across invocations and resumes from jobs.cursor', async () => {
    const chunks = Array.from({ length: 8 }, (_, i) => ({ start: i * 30, duration: 30 }));
    const { sessionId, jobId } = await endedSession(true, chunks);
    const provider = fakeProvider(WHISPER_FIXTURES.speechTurbo);
    const now = at(Date.now() + SETTLED);
    expect(await processJob(env, jobId, deps(provider, now))).toBe('continue');
    expect(await job(jobId)).toMatchObject({ status: 'pending', stage: 'transcribe', cursor: 6 });
    expect(send).toHaveBeenCalledWith({ jobId }, { contentType: 'json' });
    expect(await processJob(env, jobId, deps(provider, now))).toBe('done');
    expect(provider.calls).toHaveLength(8);
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM utterances WHERE session_id = ?1').bind(sessionId).first();
    expect(n?.['n']).toBe(8);
  });

  it('counts retries in D1 with backoff and marks job and session failed after 3 attempts', async () => {
    const { sessionId, jobId } = await endedSession(true, [
      { start: 0, duration: 30 },
      { start: 30, duration: 30 },
    ]);
    const provider = fakeProvider(new Error('3040: Capacity temporarily exceeded, please try again.'));
    const t0 = Date.now() + SETTLED;

    expect(await processJob(env, jobId, deps(provider, at(t0)))).toBe('retry');
    expect(await job(jobId)).toMatchObject({ status: 'pending', attempts: 1, next_run_at: t0 + 30_000 });
    expect(String((await job(jobId))?.['error'])).toContain('3040');
    expect(send.mock.calls.at(-1)?.[1]).toEqual({ contentType: 'json', delaySeconds: 30 });

    expect(await processJob(env, jobId, deps(provider, at(t0 + 30_000)))).toBe('retry');
    expect(await job(jobId)).toMatchObject({ status: 'pending', attempts: 2, next_run_at: t0 + 90_000 });

    expect(await processJob(env, jobId, deps(provider, at(t0 + 90_000)))).toBe('failed');
    const failed = await job(jobId);
    expect(failed).toMatchObject({ status: 'failed', attempts: 3 });
    expect(String(failed?.['error'])).toMatch(/TransientAIError: 3040/);
    expect(await sessionStatus(sessionId)).toBe('failed');
  });

  it('a truncated last chunk is best effort: logged and skipped', async () => {
    const { sessionId, jobId } = await endedSession(true, [
      { start: 0, duration: 30 },
      { start: 30, duration: 4 },
    ]);
    const provider = fakeProvider(WHISPER_FIXTURES.speechTurbo, new Error('5006: could not decode the audio'));
    expect(await processJob(env, jobId, deps(provider, at(Date.now() + SETTLED)))).toBe('done');
    expect(logs.join('\n')).toMatch(/last chunk 1 unreadable, skipped/);
    expect(await sessionStatus(sessionId)).toBe('processed');
  });

  it('an undecodable chunk (3030) that is not the last is skipped, not retried', async () => {
    const { sessionId, jobId } = await endedSession(true, [
      { start: 0, duration: 30 },
      { start: 30, duration: 30 },
    ]);
    const provider = fakeProvider(
      new Error('AiError: 3030: Failed to decode audio file. Ensure it is a valid audio format.'),
      WHISPER_FIXTURES.speechTurbo,
    );
    expect(await processJob(env, jobId, deps(provider, at(Date.now() + SETTLED)))).toBe('done');
    expect(logs.join('\n')).toMatch(/chunk 0 unreadable, skipped/);
    expect(await sessionStatus(sessionId)).toBe('processed');
    expect(await job(jobId)).toMatchObject({ status: 'done', attempts: 0 });
    const utts = await env.DB.prepare('SELECT chunk FROM utterances WHERE session_id = ?1').bind(sessionId).all();
    expect(utts.results).toEqual([{ chunk: 1 }]);
  });

  it('the same error on a chunk that is not the last is retried', async () => {
    const { jobId } = await endedSession(true, [
      { start: 0, duration: 30 },
      { start: 30, duration: 30 },
    ]);
    const provider = fakeProvider(new Error('5006: could not decode the audio'));
    expect(await processJob(env, jobId, deps(provider, at(Date.now() + SETTLED)))).toBe('retry');
  });

  it('logs missing chunks and carries on', async () => {
    const { jobId } = await endedSession(true, [
      { index: 0, start: 0, duration: 30 },
      { index: 2, start: 60, duration: 30 },
    ]);
    const provider = fakeProvider(WHISPER_FIXTURES.silentTurbo);
    expect(await processJob(env, jobId, deps(provider, at(Date.now() + SETTLED)))).toBe('done');
    expect(logs.join('\n')).toMatch(/audio chunks 1 missing, carrying on/);
  });

  it('re-running transcription replaces a chunk’s utterances instead of adding duplicates', async () => {
    const { sessionId, jobId } = await endedSession(true, [{ start: 12.5, duration: 29.9 }]);
    const provider = fakeProvider(WHISPER_FIXTURES.speechTurbo);
    const now = at(Date.now() + SETTLED);
    expect(await processJob(env, jobId, deps(provider, now))).toBe('done');
    await env.DB.prepare(`UPDATE jobs SET status = 'pending', stage = 'transcribe', cursor = 0 WHERE id = ?1`).bind(jobId).run();
    expect(await processJob(env, jobId, deps(provider, now))).toBe('done');
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM utterances WHERE session_id = ?1').bind(sessionId).first();
    expect(n?.['n']).toBe(1);
  });

  it('two deliveries of the same message: only one claims the job', async () => {
    const { jobId } = await endedSession(false);
    const provider = fakeProvider(WHISPER_FIXTURES.speechTurbo);
    const results = await Promise.all([processJob(env, jobId, deps(provider, Date.now)), processJob(env, jobId, deps(provider, Date.now))]);
    expect(results.toSorted()).toEqual(['done', 'skipped']);
  });
});

describe('budget guard in the job', () => {
  it("waits for 00:00 UTC without spending an attempt, then the cron resumes it", async () => {
    const { sessionId, jobId } = await endedSession(true, [{ start: 0, duration: 30 }]);
    const now = Date.now() + SETTLED;
    await env.DB.prepare("INSERT INTO ai_usage (day, model, neurons, calls) VALUES (?1, 'seed', 6990, 1)").bind(utcDay(now)).run();
    const provider = fakeProvider(WHISPER_FIXTURES.speechTurbo);

    expect(await processJob(env, jobId, deps(provider, at(now)))).toBe('waiting_budget');
    const midnight = nextUtcMidnight(now);
    const waiting = await job(jobId);
    expect(waiting).toMatchObject({ status: 'waiting_budget', attempts: 0, next_run_at: midnight, stage: 'transcribe' });
    expect(String(waiting?.['error'])).toMatch(/limit 7000/);
    expect(provider.calls).toHaveLength(0);
    expect(await sessionStatus(sessionId)).toBe('ended');

    // Before midnight the cron leaves it alone; after midnight it re-enqueues it.
    expect((await requeueDueJobs(env, midnight - 1)).requeued).not.toContain(jobId);
    expect((await requeueDueJobs(env, midnight + 1)).requeued).toContain(jobId);
    expect(sendBatch).toHaveBeenLastCalledWith(expect.arrayContaining([{ body: { jobId }, contentType: 'json' }]));

    expect(await processJob(env, jobId, deps(provider, at(midnight + 1)))).toBe('done');
    expect(provider.calls).toHaveLength(1);
    expect(await sessionStatus(sessionId)).toBe('processed');
    await env.DB.prepare('DELETE FROM ai_usage').run();
  });
});

describe('cron re-enqueuer', () => {
  it('re-sends a pending job whose message was lost, ids only', async () => {
    send.mockRejectedValueOnce(new Error('queue unavailable'));
    const { playtestId } = await createPlaytest();
    const s = await createSession(playtestId);
    const end = EndSessionResponse.parse(
      await (await postJson(`/v1/sessions/${s.sessionId}/end`, {}, s.uploadToken)).json(),
    );
    expect(end.enqueued).toBe(false);
    const result = await requeueDueJobs(env, Date.now());
    expect(result.requeued).toContain(end.jobId);
    const bodies = sendBatch.mock.calls.flatMap(([msgs]) => [...msgs].map((m) => m.body));
    expect(bodies).toContainEqual({ jobId: end.jobId });
    for (const b of bodies) expect(JSON.stringify(b).length).toBeLessThan(1024);
  });

  it('does not re-send jobs that are not due', async () => {
    const { jobId } = await endedSession(true, [{ start: 0 }]);
    await processJob(env, jobId, deps(fakeProvider(WHISPER_FIXTURES.silentTurbo), Date.now)); // defers
    expect((await requeueDueJobs(env, Date.now())).requeued).not.toContain(jobId);
  });

  it('recovers a job stuck in running (crashed worker), then fails it after 3 attempts', async () => {
    const { sessionId, jobId } = await endedSession(false);
    const stuck = async (attempts: number) => {
      await env.DB.prepare(`UPDATE jobs SET status = 'running', attempts = ?2, updated_at = ?3 WHERE id = ?1`)
        .bind(jobId, attempts, Date.now() - STALE_RUNNING_MS - 1)
        .run();
    };
    await stuck(0);
    const first = await requeueDueJobs(env, Date.now());
    expect(first.recovered).toBeGreaterThanOrEqual(1);
    expect(first.requeued).toContain(jobId);
    expect(await job(jobId)).toMatchObject({ status: 'pending', attempts: 1 });
    expect(String((await job(jobId))?.['error'])).toMatch(/stalled/);

    await stuck(2);
    await requeueDueJobs(env, Date.now());
    expect(await job(jobId)).toMatchObject({ status: 'failed', attempts: 3 });
    expect(await sessionStatus(sessionId)).toBe('failed');
  });

  it('is wired as the scheduled handler', async () => {
    const res = await api('/');
    expect(res.status).toBe(200);
    const worker = (await import('../src/index')).default;
    expect(typeof worker.scheduled).toBe('function');
  });
});

describe('POST /v1/playtests/:id/synthesize', () => {
  it('rejects a missing or wrong owner token with 401', async () => {
    const { playtestId } = await createPlaytest();
    expect((await postJson(`/v1/playtests/${playtestId}/synthesize`, {})).status).toBe(401);
    expect((await postJson(`/v1/playtests/${playtestId}/synthesize`, {}, 'x'.repeat(43))).status).toBe(401);
    const other = await createPlaytest();
    expect((await postJson(`/v1/playtests/${playtestId}/synthesize`, {}, other.ownerToken)).status).toBe(401);
  });

  it('clusters the processed sessions into ranked rows, and re-running replaces them', async () => {
    const { playtestId, ownerToken } = await createPlaytest();
    const fx = buildEmberHollow();
    const labels = ['T1', 'T2', 'T3', 'T4'] as const;
    for (const label of labels) {
      await env.DB.prepare(
        `INSERT INTO sessions (id, playtest_id, tester_label, consent_audio, started_at, status) VALUES (?1, ?2, ?3, 1, 0, 'processed')`,
      )
        .bind(SESSIONS[label], playtestId, label)
        .run();
    }
    await insertEvents(fx.all.flatMap((s) => s.events));
    const quote = fixtureId('evt', 80_001).replace('evt_', 'utt_');
    await env.DB.prepare(
      `INSERT INTO utterances (id, session_id, t_start, t_end, text, audio_key, friction_event_id, zone_id)
       VALUES (?1, ?2, 110, 112, 'where is the key', 'k', ?3, 'locked_gate')`,
    )
      .bind(quote, SESSIONS.T2, fx.t2.ids.get('t2_gate_idle_start'))
      .run();
    // An ended-but-unprocessed session with deaths: must not be counted.
    const pending = await createSession(playtestId);
    await insertEvents([
      { id: fixtureId('evt', 80_100), session_id: pending.sessionId, t: 5, type: 'death', x: 1050, y: 500, zone_id: 'spike_corridor', data: null },
    ]);

    const res = await postJson(`/v1/playtests/${playtestId}/synthesize`, {}, ownerToken);
    expect(res.status).toBe(202);
    const body = SynthesizeResponse.parse(await res.json());
    expect(body).toMatchObject({ playtestId, enqueued: true, sessions: { processed: 4, other: 1 } });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toEqual({ jobId: body.jobId });

    // While it is pending, another call returns the same job and sends nothing.
    const again = SynthesizeResponse.parse(await (await postJson(`/v1/playtests/${playtestId}/synthesize`, {}, ownerToken)).json());
    expect(again).toMatchObject({ jobId: body.jobId, enqueued: false });
    expect(send).toHaveBeenCalledTimes(1);

    expect(await processJob(env, body.jobId, deps(fakeProvider(new Error('no AI in synthesis')), Date.now))).toBe('done');
    expect(await job(body.jobId)).toMatchObject({ kind: 'synthesis', status: 'done', stage: 'done' });

    const rows = async () =>
      (
        await env.DB.prepare(
          `SELECT id, kind, zone_id, testers_affected, seconds_lost, impact, evidence FROM clusters WHERE playtest_id = ?1 ORDER BY impact DESC`,
        )
          .bind(playtestId)
          .all<{ id: string; kind: string; zone_id: string | null; testers_affected: number; seconds_lost: number; impact: number; evidence: string }>()
      ).results;
    const first = await rows();
    expect(first.map((r) => [r.kind, r.zone_id, r.testers_affected, r.seconds_lost, r.impact])).toEqual([
      ['zone', 'bridge', 4, 58, 232],
      ['zone', 'far_ledge', 3, 65, 195],
      ['zone', 'spike_corridor', 3, 48, 144],
      ['zone', 'locked_gate', 2, 48, 96],
      ['hotspot', null, 2, 31, 62],
      ['zone', 'key_room', 1, 36, 36],
    ]);
    const gate = first.find((r) => r.zone_id === 'locked_gate');
    const evidence: unknown = JSON.parse(gate?.evidence ?? '[]');
    expect(evidence).toContain(quote);
    expect(evidence).toContain(fx.t2.ids.get('t2_quit'));

    // Synthesis again after the first finished: a new job, same clusters, no duplicates.
    const rerun = SynthesizeResponse.parse(await (await postJson(`/v1/playtests/${playtestId}/synthesize`, {}, ownerToken)).json());
    expect(rerun.jobId).not.toBe(body.jobId);
    expect(rerun.enqueued).toBe(true);
    expect(await processJob(env, rerun.jobId, deps(fakeProvider(), Date.now))).toBe('done');
    const second = await rows();
    expect(second).toHaveLength(6);
    expect(second.map((r) => r.impact)).toEqual(first.map((r) => r.impact));
    expect(second.map((r) => r.id)).not.toEqual(first.map((r) => r.id));
  });
});
