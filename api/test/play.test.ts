import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { api } from './helpers';

const PT = 'pt_01JFAKEP1AYTE5T000000000AB';

beforeAll(async () => {
  const files: Record<string, string> = {
    'index.html': '<!DOCTYPE html><html><head><title>Ember Hollow</title></head><body><canvas></canvas></body></html>',
    'index.js': 'console.log("engine")',
    'index.wasm': '\0asm',
    'index.pck': 'GDPC',
    'index.audio.worklet.js': '// worklet',
  };
  for (const [name, body] of Object.entries(files)) {
    await env.BUCKET.put(`builds/${PT}/${name}`, body);
  }
});

describe('GET /play/:playtestId/*', () => {
  it('serves index.html at the root with the host bridge injected into <head>', async () => {
    const res = await api(`/play/${PT}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    const html = await res.text();
    expect(html).toMatch(/<head><script>window\.__AFTERPLAY__=\{"playtestId":"pt_01JFAKEP1AYTE5T000000000AB","api":"\/v1","webOrigins":\["http:\/\/localhost:5173","http:\/\/127\.0\.0\.1:5173"\]\};<\/script><script>/);
    expect(html).toContain('window.afterplayHost');
    expect(html).toContain('<title>Ember Hollow</title>');
  });

  it.each([
    ['index.wasm', 'application/wasm'],
    ['index.pck', 'application/octet-stream'],
    ['index.js', 'text/javascript; charset=utf-8'],
    ['index.audio.worklet.js', 'text/javascript; charset=utf-8'],
  ])('serves %s as %s with a Content-Length', async (name, type) => {
    const res = await api(`/play/${PT}/${name}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe(type);
    expect(Number(res.headers.get('Content-Length'))).toBeGreaterThan(0);
    await res.arrayBuffer();
  });

  it('redirects /play/:id to /play/:id/ so relative asset URLs resolve', async () => {
    const res = await api(`/play/${PT}`, { redirect: 'manual' });
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toMatch(new RegExp(`/play/${PT}/$`));
  });

  it('returns 404 for missing files, bad playtest ids and path traversal', async () => {
    for (const path of [`/play/${PT}/nope.js`, '/play/pt_local/index.html', `/play/${PT}/..%2F..%2Fsecret`, `/play/${PT}/a//b`]) {
      const res = await api(path);
      expect({ path, status: res.status }).toEqual({ path, status: 404 });
      await res.arrayBuffer();
    }
  });
});
