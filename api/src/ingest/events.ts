import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { zValidator } from '@hono/zod-validator';
import { EventBatchRequest, MAX_BATCH_BYTES, MAX_BATCH_EVENTS, type EventBatchResponse } from '@afterplay/shared';
import { createMiddleware } from 'hono/factory';
import { sessionAuth } from '../auth';
import { summarize } from '../validation';
import { EVENTS_RATE_CAPACITY, EVENTS_RATE_REFILL_PER_SEC } from '../config';
import type { AppBindings } from '../types';

export const events = new Hono<AppBindings>();

const tooLarge = { error: 'batch_too_large', maxEvents: MAX_BATCH_EVENTS, maxBytes: MAX_BATCH_BYTES };

/**
 * ~1 POST/sec/session: a token bucket stored on the session row (capacity 5, refill 1/s),
 * updated in one conditional UPDATE so concurrent requests can't overspend it.
 */
const rateLimit = createMiddleware<AppBindings>(async (c, next) => {
  const now = Date.now();
  const result = await c.env.DB.prepare(
    `UPDATE sessions
        SET rl_tokens = MIN(?2, COALESCE(rl_tokens, ?2) + MAX(0, ?3 - COALESCE(rl_at, ?3)) * ?4 / 1000.0) - 1,
            rl_at = ?3
      WHERE id = ?1
        AND MIN(?2, COALESCE(rl_tokens, ?2) + MAX(0, ?3 - COALESCE(rl_at, ?3)) * ?4 / 1000.0) >= 1`,
  )
    .bind(c.get('session').id, EVENTS_RATE_CAPACITY, now, EVENTS_RATE_REFILL_PER_SEC)
    .run();
  if (result.meta.changes === 0) {
    c.header('Retry-After', '1');
    return c.json({ error: 'rate_limited' }, 429);
  }
  await next();
});

/** Accepting events only while the session is live or just ended (late unload flushes). */
const acceptsEvents = createMiddleware<AppBindings>(async (c, next) => {
  const { status } = c.get('session');
  if (status !== 'live' && status !== 'ended') return c.json({ error: 'session_closed' }, 409);
  await next();
});

/**
 * POST /v1/sessions/:id/events
 * - > 64 KB body or > 200 events: 413 (checked before parsing / via the schema).
 * - Idempotent on event id: INSERT OR IGNORE, so a retried batch never duplicates rows.
 * - 'pos' samples go to `positions`, everything else to `events`.
 */
events.post(
  '/:id/events',
  sessionAuth,
  bodyLimit({ maxSize: MAX_BATCH_BYTES, onError: (c) => c.json(tooLarge, 413) }),
  acceptsEvents,
  rateLimit,
  zValidator('json', EventBatchRequest, (result, c) => {
    if (result.success) return undefined;
    const tooMany = result.error.issues.some(
      (i) => i.code === 'too_big' && i.path.length === 1 && i.path[0] === 'events',
    );
    if (tooMany) return c.json(tooLarge, 413);
    return c.json({ error: 'invalid_body', issues: summarize(result.error) }, 400);
  }),
  async (c) => {
    const sessionId = c.get('session').id;
    const batch = c.req.valid('json').events;
    if (batch.some((e) => e.session_id !== sessionId)) {
      return c.json({ error: 'session_mismatch' }, 400);
    }

    const insertPos = c.env.DB.prepare(
      `INSERT OR IGNORE INTO positions (id, session_id, t, x, y, zone_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    );
    const insertEvent = c.env.DB.prepare(
      `INSERT OR IGNORE INTO events (id, session_id, t, type, x, y, zone_id, node_path, data)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
    );
    const statements = batch.map((e) =>
      e.type === 'pos'
        ? insertPos.bind(e.id, sessionId, e.t, e.x ?? null, e.y ?? null, e.zone_id ?? null)
        : insertEvent.bind(
            e.id,
            sessionId,
            e.t,
            e.type,
            e.x ?? null,
            e.y ?? null,
            e.zone_id ?? null,
            e.node_path ?? null,
            e.data ? JSON.stringify(e.data) : null,
          ),
    );
    // One batch = one implicit transaction and one query against the 50/invocation limit.
    const results = await c.env.DB.batch(statements);

    const inserted = { events: 0, positions: 0 };
    results.forEach((r, i) => {
      if (batch[i]?.type === 'pos') inserted.positions += r.meta.changes;
      else inserted.events += r.meta.changes;
    });
    const res: EventBatchResponse = { accepted: batch.length, inserted };
    return c.json(res, 200);
  },
);
