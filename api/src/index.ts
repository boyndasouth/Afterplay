/**
 * Afterplay ingest Worker (SPEC §9). Day 2 scope: playtests, sessions, events, end, and the
 * web build from R2. Never logs tokens, IP addresses or user agents.
 */
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { playtests } from './ingest/playtests';
import { sessions } from './ingest/sessions';
import { play } from './play/serve';
import type { AppBindings } from './types';

const app = new Hono<AppBindings>();

app.get('/', (c) => c.json({ name: 'afterplay-api', ok: true }));
app.route('/v1/playtests', playtests);
app.route('/v1/sessions', sessions);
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

export default app;
