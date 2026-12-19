import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import {
  CreateSessionRequest,
  EndSessionRequest,
  type CreateSessionResponse,
  type EndSessionResponse,
} from '@afterplay/shared';
import { sessionAuth } from '../auth';
import { newId, newToken, sha256Hex } from '../ids';
import { invalidBody } from '../validation';
import { EVENTS_RATE_CAPACITY } from '../config';
import { events } from './events';
import type { AppBindings } from '../types';

export const sessions = new Hono<AppBindings>();

/**
 * POST /v1/sessions: anyone with the playtest link may start a session.
 * The tester label is T(n+1) for the playtest, assigned inside one INSERT so two
 * concurrent starts can't share a label (the unique index is the backstop).
 */
sessions.post('/', zValidator('json', CreateSessionRequest, invalidBody), async (c) => {
  const { playtestId, consentAudio } = c.req.valid('json');
  const sessionId = newId('ses');
  const uploadToken = newToken();
  const now = Date.now();
  const row = await c.env.DB.prepare(
    `INSERT INTO sessions (id, playtest_id, tester_label, consent_audio, started_at, status, upload_token_hash, rl_tokens, rl_at)
     SELECT ?1, p.id, 'T' || ((SELECT COUNT(*) FROM sessions s WHERE s.playtest_id = p.id) + 1), ?3, ?4, 'live', ?5, ?6, ?4
     FROM playtests p WHERE p.id = ?2
     RETURNING tester_label`,
  )
    .bind(sessionId, playtestId, consentAudio ? 1 : 0, now, await sha256Hex(uploadToken), EVENTS_RATE_CAPACITY)
    .first<{ tester_label: string }>();
  if (!row) return c.json({ error: 'playtest_not_found' }, 404);
  const res: CreateSessionResponse = { sessionId, uploadToken, testerLabel: row.tester_label };
  return c.json(res, 201);
});

sessions.route('/', events);

/**
 * POST /v1/sessions/:id/end: marks the session ended and records one durable 'pending'
 * job for per-session processing. Repeated calls are no-ops that return the same job.
 * Nothing is enqueued yet: Queues + the cron re-enqueuer arrive on Day 3.
 */
sessions.post('/:id/end', sessionAuth, zValidator('json', EndSessionRequest, invalidBody), async (c) => {
  const session = c.get('session');
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE sessions SET status = 'ended', ended_at = ?1 WHERE id = ?2 AND status = 'live'`).bind(
      now,
      session.id,
    ),
    c.env.DB.prepare(
      `INSERT OR IGNORE INTO jobs (id, kind, ref_id, stage, status, attempts, next_run_at, updated_at)
       VALUES (?1, 'session', ?2, 'transcribe', 'pending', 0, ?3, ?3)`,
    ).bind(newId('job'), session.id, now),
  ]);
  const job = await c.env.DB.prepare(`SELECT id FROM jobs WHERE kind = 'session' AND ref_id = ?1`)
    .bind(session.id)
    .first<{ id: string }>();
  if (!job) throw new Error('session job missing after insert');
  const res: EndSessionResponse = { sessionId: session.id, status: 'ended', jobId: job.id };
  return c.json(res, 200);
});
