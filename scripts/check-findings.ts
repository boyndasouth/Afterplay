/**
 * Checks a playtest's findings end to end (Day 5 "done when"):
 *   1. GET /v1/playtests/:id/findings with the owner token
 *   2. the body passes the shared FindingsResponse Zod schema
 *   3. every citation is an event or utterance that exists in D1 AND is in its finding's cluster
 *
 *   $env:OWNER_TOKEN = '<owner token>'
 *   pnpm check-findings -- --playtest pt_<ULID>                      # local API + local D1
 *   pnpm check-findings -- --playtest pt_<ULID> --api https://… --remote
 *
 * Prints the findings JSON to stdout and the check results to stderr; exits 1 on any failure.
 * Runs with Node's built-in TypeScript type stripping, like upload-build.ts. Never prints the token.
 */
import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FindingsResponse } from '../shared/src/schema.ts';

const PLAYTEST_ID = /^pt_[0-9A-HJKMNP-TV-Z]{26}$/;
const apiDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'api');

type Args = { playtest: string; api: string; remote: boolean };

function usage(message?: string): never {
  if (message) console.error(`check-findings: ${message}`);
  console.error('usage: pnpm check-findings -- --playtest pt_<ULID> [--api http://127.0.0.1:8787] [--remote]   (token in $env:OWNER_TOKEN)');
  process.exit(2);
}

function parseArgs(argv: string[]): Args {
  const args: Args = { playtest: '', api: 'http://127.0.0.1:8787', remote: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--playtest') args.playtest = argv[++i] ?? '';
    else if (a === '--api') args.api = (argv[++i] ?? '').replace(/\/+$/, '');
    else if (a === '--remote') args.remote = true;
    else if (a !== '--') usage(`unknown argument ${a}`);
  }
  if (!PLAYTEST_ID.test(args.playtest)) usage('--playtest pt_<ULID> is required');
  return args;
}

/** Runs one read-only SQL statement through wrangler (local state or --remote) and returns its rows. */
function d1(sql: string, remote: boolean): Record<string, unknown>[] {
  const wrangler = path.join(apiDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  if (!statSync(wrangler, { throwIfNoEntry: false })?.isFile()) usage('wrangler not found; run pnpm install first');
  const result = spawnSync(
    process.execPath,
    [wrangler, 'd1', 'execute', 'afterplay', remote ? '--remote' : '--local', '--json', '--command', sql],
    { cwd: apiDir, encoding: 'utf8', env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' }, maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.status !== 0) throw new Error(`wrangler d1 execute failed: ${result.stderr || result.stdout}`);
  const out = JSON.parse(result.stdout.slice(result.stdout.indexOf('['))) as { results: Record<string, unknown>[] }[];
  return out[0]?.results ?? [];
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const token = process.env['OWNER_TOKEN'];
  if (!token) usage('set $env:OWNER_TOKEN to the playtest owner token');

  const res = await fetch(`${args.api}/v1/playtests/${args.playtest}/findings`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status !== 200) usage(`GET findings returned ${res.status}`);
  const raw: unknown = await res.json();
  console.log(JSON.stringify(raw, null, 2));

  const parsed = FindingsResponse.safeParse(raw);
  if (!parsed.success) {
    console.error('FAIL schema:', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    process.exit(1);
  }
  const { findings } = parsed.data;
  console.error(`ok   schema: FindingsResponse, ${findings.length} finding(s)`);

  // Cluster evidence for every cited cluster, and which cited ids exist as events or utterances.
  const clusters = new Map<string, Set<string>>();
  for (const row of d1(`SELECT id, evidence FROM clusters WHERE playtest_id = '${args.playtest}'`, args.remote)) {
    clusters.set(String(row['id']), new Set(JSON.parse(String(row['evidence'])) as string[]));
  }
  const cited = [...new Set(findings.flatMap((f) => f.citations))];
  const list = cited.map((id) => `'${id.replace(/[^A-Za-z0-9_]/g, '')}'`).join(', ') || "''";
  const existing = new Set(
    d1(`SELECT id FROM events WHERE id IN (${list}) UNION SELECT id FROM utterances WHERE id IN (${list})`, args.remote).map((r) =>
      String(r['id']),
    ),
  );

  let total = 0;
  let good = 0;
  for (const f of findings) {
    const evidence = clusters.get(f.clusterId);
    for (const id of f.citations) {
      total++;
      const inCluster = evidence?.has(id) ?? false;
      const exists = existing.has(id);
      if (inCluster && exists) good++;
      else console.error(`FAIL citation ${id} on ${f.id}: ${exists ? '' : 'not in events/utterances; '}${inCluster ? '' : 'not in its cluster'}`);
    }
  }
  const pct = total ? ((100 * good) / total).toFixed(1) : '100.0';
  console.error(`${good === total ? 'ok  ' : 'FAIL'} citations: ${good}/${total} resolve to real events/utterances in their cluster (${pct}%)`);
  const templates = findings.filter((f) => f.usedTemplate).length;
  console.error(`info models: ${[...new Set(findings.map((f) => `${f.model} (${f.promptVersion})`))].join(', ')}; templates used: ${templates}`);
  if (good !== total) process.exit(1);
}

main().catch((err: unknown) => {
  console.error(`check-findings: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
