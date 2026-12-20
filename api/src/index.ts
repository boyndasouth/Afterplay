/**
 * Afterplay API Worker (SPEC §9): playtests, sessions, events, audio chunks, end (-> queue),
 * synthesis, findings and decisions, the web build from R2, the job queue consumer (pipeline
 * stages 1-5) and the cron.
 * Never logs tokens, IP addresses or user agents.
 */
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { AUDIO_CHUNK_DURATION_HEADER, AUDIO_CHUNK_START_HEADER } from '@afterplay/shared';
import { HTTPException } from 'hono/http-exception';
import { dashboard } from './dashboard/routes';
import { findings } from './findings/routes';
import { playtests } from './ingest/playtests';
import { sessions } from './ingest/sessions';
import { play } from './play/serve';
import { handleQueue } from './queue/consumer';
import { handleScheduled } from './queue/cron';
import { webOrigins } from './origins';
import type { AppBindings, AppEnv } from './types';

const app = new Hono<AppBindings>();

app.get('/', (c) => c.json({ name: 'afterplay-api', ok: true }));
// The player page (another origin) calls /v1 with a Bearer token; no cookies are involved.
app.use(
  '/v1/*',
  cors({
    origin: (origin, c) => (webOrigins(c.env.WEB_ORIGINS).includes(origin) ? origin : null),
    allowMethods: ['GET', 'POST', 'PUT', 'OPTIONS'],
    allowHeaders: ['Authorization', 'Content-Type', AUDIO_CHUNK_START_HEADER, AUDIO_CHUNK_DURATION_HEADER],
    maxAge: 7200,
  }),
);
app.route('/v1/playtests', playtests);
app.route('/v1/playtests', dashboard);
app.route('/v1/sessions', sessions);
app.route('/v1/findings', findings);
app.route('/play', play);

app.notFound((c) => c.json({ error: 'not_found' }, 404));
app.onError((err, c) => {
  // e.g. malformed JSON from the validator: a client error, not ours.
  if (err instanceof HTTPException && err.status < 500) {
    return c.json({ error: err.status === 413 ? 'batch_too_large' : 'bad_request' }, err.status);
  }
  // Message only: no request headers, bodies or tokens.
  console.error(`[afterplay] ${c.req.method} ${c.req.path} failed: ${err.message}`);
  return c.json({ error: 'internal_error' }, 500);
});

export { app };

export default {
  fetch: app.fetch,
  queue: handleQueue,
  scheduled: handleScheduled,
} satisfies ExportedHandler<AppEnv>;
