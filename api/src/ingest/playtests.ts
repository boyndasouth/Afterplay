import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { CreatePlaytestRequest, type CreatePlaytestResponse } from '@afterplay/shared';
import { adminAuth } from '../auth';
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
