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
import { audio } from './audio';
import { enqueueJob } from '../queue/jobs';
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
sessions.route('/', audio);

/**
 * POST /v1/sessions/:id/end: marks the session ended, records one durable 'pending' job for
 * per-session processing, and sends one queue message carrying only its id (SPEC §13 rule 4).
 * Safe to call any number of times: only the call whose INSERT created the job sends the
 * message, so a retried /end (beacon + game, two tabs, a retry) never enqueues twice. If that
 * send fails the job is still 'pending' in D1 and the cron re-enqueuer picks it up.
 */
sessions.post('/:id/end', sessionAuth, zValidator('json', EndSessionRequest, invalidBody), async (c) => {
  const session = c.get('session');
  const now = Date.now();
  const [, inserted] = await c.env.DB.batch([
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
  const created = (inserted?.meta.changes ?? 0) > 0;
  const enqueued = created ? await enqueueJob(c.env, job.id) : false;
  const res: EndSessionResponse = { sessionId: session.id, status: 'ended', jobId: job.id, enqueued };
  return c.json(res, 200);
});
