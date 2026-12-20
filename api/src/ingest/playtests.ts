import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { CreatePlaytestRequest, type CreatePlaytestResponse, type SynthesizeResponse } from '@afterplay/shared';
import { adminAuth, ownerAuth } from '../auth';
import { enqueueJob } from '../queue/jobs';
import { listFindings } from '../findings/routes';
import { newId, newToken, sha256Hex } from '../ids';
import { invalidBody } from '../validation';
import type { AppBindings } from '../types';

export const playtests = new Hono<AppBindings>();

/** POST /v1/playtests: the owner token is returned once and stored only as a SHA-256 hash. */
playtests.post('/', adminAuth, zValidator('json', CreatePlaytestRequest, invalidBody), async (c) => {
  const body = c.req.valid('json');
  const playtestId = newId('pt');
  const ownerToken = newToken();
  await c.env.DB.prepare(
    `INSERT INTO playtests (id, game, build, level_map_key, created_at, owner_token_hash)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
  )
    .bind(
      playtestId,
      body.game ?? null,
      body.build ?? null,
      body.levelMapKey ?? `maps/${playtestId}.png`,
      Date.now(),
      await sha256Hex(ownerToken),
    )
    .run();
  const res: CreatePlaytestResponse = { playtestId, ownerToken };
  return c.json(res, 201);
});

/**
 * POST /v1/playtests/:id/synthesize (owner token): records one 'synthesis' job and sends one
 * queue message carrying only its id. While a synthesis job for the playtest is unfinished,
 * repeated calls return that job (the jobs_synthesis_active index allows only one) and send
 * nothing. The job clusters the sessions that are 'processed' when it runs.
 */
playtests.post('/:id/synthesize', ownerAuth, async (c) => {
  const playtestId = c.req.param('id');
  const now = Date.now();
  const [inserted, counts] = await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT OR IGNORE INTO jobs (id, kind, ref_id, stage, status, attempts, cursor, next_run_at, updated_at)
       VALUES (?1, 'synthesis', ?2, 'cluster', 'pending', 0, 0, ?3, ?3)`,
    ).bind(newId('job'), playtestId, now),
    c.env.DB.prepare(
      `SELECT COALESCE(SUM(status = 'processed'), 0) AS processed, COALESCE(SUM(status != 'processed'), 0) AS other
         FROM sessions WHERE playtest_id = ?1`,
    ).bind(playtestId),
  ]);
  const job = await c.env.DB.prepare(
    `SELECT id FROM jobs WHERE kind = 'synthesis' AND ref_id = ?1 AND status IN ('pending', 'running', 'waiting_budget')`,
  )
    .bind(playtestId)
    .first<{ id: string }>();
  if (!job) throw new Error('synthesis job missing after insert');
  const created = (inserted?.meta.changes ?? 0) > 0;
  const enqueued = created ? await enqueueJob(c.env, job.id) : false;
  const row = (counts?.results[0] ?? {}) as { processed?: number; other?: number };
  const res: SynthesizeResponse = {
    playtestId,
    jobId: job.id,
    enqueued,
    sessions: { processed: row.processed ?? 0, other: row.other ?? 0 },
  };
  return c.json(res, 202);
});

/** GET /v1/playtests/:id/findings (owner token): published findings with decisions (FindingsResponse). */
playtests.get('/:id/findings', ownerAuth, async (c) => c.json(await listFindings(c.env.DB, c.req.param('id')), 200));
