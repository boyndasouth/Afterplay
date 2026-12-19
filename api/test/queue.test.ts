import { env } from 'cloudflare:workers';
import { createExecutionContext, createMessageBatch, getQueueResult } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EndSessionResponse, type JobMessage } from '@afterplay/shared';
import worker from '../src/index';
import { createPlaytest, createSession, postJson } from './helpers';

/** Keeps the real local queue out of consumer tests, so only `deliver()` runs the handler. */
const SENT = { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } } as QueueSendResponse;

afterEach(() => {
  vi.restoreAllMocks();
});

async function endSession(sessionId: string, token: string) {
  const res = await postJson(`/v1/sessions/${sessionId}/end`, { reason: 'quit' }, token);
  expect(res.status).toBe(200);
  return EndSessionResponse.parse(await res.json());
}

async function jobRow(id: string) {
  return env.DB.prepare('SELECT * FROM jobs WHERE id = ?1').bind(id).first<Record<string, unknown>>();
}

async function deliver(messages: { id: string; body: unknown; attempts?: number }[]) {
  const batch = createMessageBatch(
    'afterplay-jobs',
    messages.map((m) => ({ id: m.id, timestamp: Date.now(), attempts: m.attempts ?? 1, body: m.body })),
  );
  const ctx = createExecutionContext();
  await worker.queue(batch, env);
  return getQueueResult(batch, ctx);
}

describe('POST /v1/sessions/:id/end -> queue', () => {
  it('sends exactly one {jobId} message even when /end is called twice', async () => {
    const send = vi.spyOn(env.QUEUE, 'send');
    const { playtestId } = await createPlaytest();
    const s = await createSession(playtestId, true);

    const first = await endSession(s.sessionId, s.uploadToken);
    const second = await endSession(s.sessionId, s.uploadToken);

    expect(first.enqueued).toBe(true);
    expect(second).toEqual({ ...first, enqueued: false });
    expect(send).toHaveBeenCalledTimes(1);
    const [body] = send.mock.calls[0] ?? [];
    expect(body).toEqual({ jobId: first.jobId } satisfies JobMessage);
    expect(new TextEncoder().encode(JSON.stringify(body)).length).toBeLessThan(1024);

    const session = await env.DB.prepare('SELECT status FROM sessions WHERE id = ?1').bind(s.sessionId).first();
    expect(session?.['status']).toBe('ended');
    expect(await jobRow(first.jobId)).toMatchObject({ kind: 'session', ref_id: s.sessionId, status: 'pending' });
  });

  it('sends exactly one message when two /end calls race', async () => {
    const send = vi.spyOn(env.QUEUE, 'send');
    const { playtestId } = await createPlaytest();
    const s = await createSession(playtestId);
    const results = await Promise.all([endSession(s.sessionId, s.uploadToken), endSession(s.sessionId, s.uploadToken)]);
    expect(results.filter((r) => r.enqueued)).toHaveLength(1);
    expect(results[0]?.jobId).toBe(results[1]?.jobId);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('still ends the session and keeps the job pending when the queue send fails', async () => {
    vi.spyOn(env.QUEUE, 'send').mockRejectedValueOnce(new Error('queue unavailable'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { playtestId } = await createPlaytest();
    const s = await createSession(playtestId);
    const res = await endSession(s.sessionId, s.uploadToken);
    expect(res.enqueued).toBe(false);
    expect(await jobRow(res.jobId)).toMatchObject({ status: 'pending' });
  });
});

describe('queue consumer', () => {
  it('runs the job to done and acks the message (no audio consent: nothing to transcribe)', async () => {
    vi.spyOn(env.QUEUE, 'send').mockResolvedValue(SENT);
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    const { playtestId } = await createPlaytest();
    const s = await createSession(playtestId);
    const { jobId } = await endSession(s.sessionId, s.uploadToken);

    const result = await deliver([{ id: 'm1', body: { jobId } }]);
    expect(result.explicitAcks).toEqual(['m1']);
    expect(result.retryMessages).toEqual([]);
    expect(await jobRow(jobId)).toMatchObject({ status: 'done', stage: 'done', attempts: 0, error: null });
    expect(log.mock.calls.flat().join('\n')).toContain(`job ${jobId}`);
    const session = await env.DB.prepare('SELECT status FROM sessions WHERE id = ?1').bind(s.sessionId).first();
    expect(session?.['status']).toBe('processed');
  });

  it('acks a duplicate delivery without claiming the job again', async () => {
    vi.spyOn(env.QUEUE, 'send').mockResolvedValue(SENT);
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const { playtestId } = await createPlaytest();
    const s = await createSession(playtestId);
    const { jobId } = await endSession(s.sessionId, s.uploadToken);

    await deliver([{ id: 'm1', body: { jobId } }]);
    const before = await jobRow(jobId);
    const again = await deliver([{ id: 'm2', body: { jobId }, attempts: 2 }]);
    expect(again.explicitAcks).toEqual(['m2']);
    expect(await jobRow(jobId)).toEqual(before);
  });

  it('acks malformed messages instead of retrying them forever', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await deliver([
      { id: 'bad1', body: { jobId: 'nope' } },
      { id: 'bad2', body: 'hello' },
    ]);
    expect(new Set(result.explicitAcks)).toEqual(new Set(['bad1', 'bad2']));
    expect(result.retryMessages).toEqual([]);
  });
});
