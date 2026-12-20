/**
 * Dev-only probe: runs ONE real stage 4 write-up through ai.ts on a cluster in your local D1 and
 * returns the raw model output, token usage and neurons. It does NOT write findings; it does
 * record the spend in ai_usage, like any real call. Not part of the deployed Worker.
 *
 *   pnpm -F api exec wrangler dev scripts/probe-writeup.ts --port 8788
 *   curl.exe "http://localhost:8788/writeup?cluster=cl_<ULID>"
 *   curl.exe "http://localhost:8788/ping?model=@cf/meta/llama-3.1-8b-instruct-fp8-fast&json=1"
 *   curl.exe "http://localhost:8788/v1/playtests/pt_<ULID>/findings"   # listFindings() WITHOUT auth, local only
 *
 * Every call spends real Workers AI neurons (the AI binding is remote under wrangler dev).
 */
import { neuronsSpentToday, workersAIProvider, writeFinding } from '../src/ai';
import { listFindings } from '../src/findings/routes';
import { loadEvidence, type ClusterRow } from '../src/pipeline/evidence';
import { PROMPT_VERSION, RESPONSE_JSON_SCHEMA, SYSTEM_PROMPT, userPrompt } from '../src/pipeline/prompts/writeup.v1';
import type { AppEnv } from '../src/types';

const PING_SCHEMA = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] } as const;

async function handle(req: Request, env: AppEnv): Promise<Response> {
  const url = new URL(req.url);
  const provider = workersAIProvider(env.AI);
  const spentBefore = await neuronsSpentToday(env.DB, Date.now());

  if (url.pathname === '/writeup') {
    const clusterId = url.searchParams.get('cluster') ?? '';
    const cluster = await env.DB.prepare(
      'SELECT id, playtest_id, kind, zone_id, testers_affected, seconds_lost, impact, signals, evidence FROM clusters WHERE id = ?1',
    )
      .bind(clusterId)
      .first<ClusterRow>();
    if (!cluster) return Response.json({ error: 'cluster not found' }, { status: 404 });
    const evidence = await loadEvidence(env.DB, cluster);
    const user = userPrompt(evidence);
    const model = url.searchParams.get('model') ?? undefined;
    const result = await writeFinding(env.DB, provider, {
      system: SYSTEM_PROMPT,
      user,
      jsonSchema: RESPONSE_JSON_SCHEMA,
      ...(model ? { model } : {}),
    });
    return Response.json({
      prompt_version: PROMPT_VERSION,
      cluster_id: cluster.id,
      evidence,
      ...result,
      spent_before: spentBefore,
      spent_after: await neuronsSpentToday(env.DB, Date.now()),
    });
  }

  if (url.pathname === '/ping') {
    const model = url.searchParams.get('model');
    if (!model) return Response.json({ error: 'model required' }, { status: 400 });
    const json = url.searchParams.get('json') === '1';
    try {
      const result = await writeFinding(env.DB, provider, {
        system: json ? 'Reply with JSON {"ok": true}.' : 'Reply with the single word OK.',
        user: 'ping',
        jsonSchema: PING_SCHEMA,
        model,
        jsonMode: json,
        maxTokens: 12,
      });
      return Response.json({ available: true, ...result });
    } catch (err) {
      return Response.json({ available: false, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) });
    }
  }
  const findingsPath = /^\/v1\/playtests\/(pt_[0-9A-Z]{26})\/findings$/.exec(url.pathname);
  if (findingsPath?.[1]) {
    // The same read model as the real route, minus owner-token auth: for checking local data only.
    return Response.json(await listFindings(env.DB, findingsPath[1]));
  }

  if (url.pathname === '/missing') {
    // A model id that does not exist: shows the error Workers AI returns (no neurons are spent).
    try {
      await provider.generate({ model: '@cf/meta/llama-0-0b-does-not-exist', system: 'x', user: 'x', jsonSchema: null, maxTokens: 4, temperature: 0 });
      return Response.json({ error: 'unexpectedly succeeded' });
    } catch (err) {
      return Response.json({ name: err instanceof Error ? err.name : typeof err, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return Response.json({ error: 'use /writeup?cluster=, /ping?model= or /missing' }, { status: 404 });
}

export default {
  fetch: (req, env) =>
    handle(req, env).catch((err: unknown) =>
      Response.json({ error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) }, { status: 500 }),
    ),
} satisfies ExportedHandler<AppEnv>;
