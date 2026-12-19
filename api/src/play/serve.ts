import { Hono } from 'hono';
import { PlaytestId } from '@afterplay/shared';
import { BUILD_ASSET_MAX_AGE } from '../config';
import { mimeFor } from './mime';
import { hostBridgeTags } from './host-bridge';
import { webOrigins } from '../origins';
import type { AppBindings } from '../types';

export const play = new Hono<AppBindings>();

/** Relative URLs in Godot's shell (index.js, index.wasm, index.pck) need the trailing slash. */
play.get('/:playtestId', (c) => {
  const playtestId = c.req.param('playtestId');
  if (!PlaytestId.safeParse(playtestId).success) return c.json({ error: 'not_found' }, 404);
  return c.redirect(`/play/${playtestId}/`, 301);
});

/**
 * GET /play/:playtestId/* serves R2 builds/{playtestId}/... with the right MIME types.
 * Threads are off in the export, so no COOP/COEP headers are needed.
 */
play.get('/:playtestId/*', async (c) => {
  const playtestId = c.req.param('playtestId');
  if (!PlaytestId.safeParse(playtestId).success) return c.json({ error: 'not_found' }, 404);

  const prefix = `/play/${playtestId}/`;
  let rest: string;
  try {
    rest = decodeURIComponent(c.req.path.slice(prefix.length));
  } catch {
    return c.json({ error: 'not_found' }, 404);
  }
  if (rest === '') rest = 'index.html';
  if (rest.split('/').some((seg) => seg === '' || seg === '.' || seg === '..') || rest.includes('\\')) {
    return c.json({ error: 'not_found' }, 404);
  }

  const object = await c.env.BUCKET.get(`builds/${playtestId}/${rest}`);
  if (!object) return c.json({ error: 'not_found' }, 404);

  const headers = new Headers({
    'Content-Type': mimeFor(rest),
    ETag: object.httpEtag,
    'X-Content-Type-Options': 'nosniff',
  });
  const isHtml = rest.endsWith('.html');
  if (isHtml) {
    headers.set('Cache-Control', 'no-cache');
  } else {
    headers.set('Cache-Control', `public, max-age=${BUILD_ASSET_MAX_AGE}`);
    headers.set('Content-Length', String(object.size));
  }
  const response = new Response(object.body, { status: 200, headers });
  if (!isHtml || rest !== 'index.html') return response;

  // Host bridge: injected at the top of <head> so it runs before Godot's engine script.
  const tags = hostBridgeTags(playtestId, webOrigins(c.env.WEB_ORIGINS));
  return new HTMLRewriter()
    .on('head', {
      element(el) {
        el.prepend(tags, { html: true });
      },
    })
    .transform(response);
});
