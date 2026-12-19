import { createMiddleware } from 'hono/factory';
import { PlaytestId, SessionId } from '@afterplay/shared';
import { sha256Hex, timingSafeEqual } from './ids';
import type { AppBindings, SessionStatus } from './types';

/** Extracts the token from `Authorization: Bearer <token>`. Never log the result. */
export function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+([A-Za-z0-9._~+/=-]{16,256})$/.exec(header.trim());
  return match?.[1] ?? null;
}

type SessionAuthRow = { id: string; status: SessionStatus; upload_token_hash: string | null };

/**
 * Session-token auth for /v1/sessions/:id/*. Unknown session, missing token, a bad token
 * and a token issued for a different session all get the same 401, so ids can't be probed.
 */
export const sessionAuth = createMiddleware<AppBindings>(async (c, next) => {
  const id = c.req.param('id');
  const token = bearerToken(c.req.header('Authorization'));
  if (!token || !SessionId.safeParse(id).success) return c.json({ error: 'unauthorized' }, 401);

  const row = await c.env.DB.prepare('SELECT id, status, upload_token_hash FROM sessions WHERE id = ?1')
    .bind(id)
    .first<SessionAuthRow>();
  if (!row?.upload_token_hash || !timingSafeEqual(await sha256Hex(token), row.upload_token_hash)) {
    return c.json({ error: 'unauthorized' }, 401);
  }
  c.set('session', { id: row.id, status: row.status });
  await next();
});

/**
 * Owner-token auth for /v1/playtests/:id/*. The token is compared by SHA-256 hash; unknown
 * playtest, missing token and wrong token all get the same 401.
 */
export const ownerAuth = createMiddleware<AppBindings>(async (c, next) => {
  const id = c.req.param('id');
  const token = bearerToken(c.req.header('Authorization'));
  if (!token || !PlaytestId.safeParse(id).success) return c.json({ error: 'unauthorized' }, 401);
  const row = await c.env.DB.prepare('SELECT owner_token_hash FROM playtests WHERE id = ?1')
    .bind(id)
    .first<{ owner_token_hash: string | null }>();
  if (!row?.owner_token_hash || !timingSafeEqual(await sha256Hex(token), row.owner_token_hash)) {
    return c.json({ error: 'unauthorized' }, 401);
  }
  await next();
});

/** Optional admin gate for creating playtests: enforced only when the ADMIN_TOKEN secret is set. */
export const adminAuth = createMiddleware<AppBindings>(async (c, next) => {
  const expected = c.env.ADMIN_TOKEN;
  if (expected) {
    const token = bearerToken(c.req.header('Authorization'));
    if (!token || !timingSafeEqual(await sha256Hex(token), await sha256Hex(expected))) {
      return c.json({ error: 'unauthorized' }, 401);
    }
  }
  await next();
});
