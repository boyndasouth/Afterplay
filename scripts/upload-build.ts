/**
 * Uploads a Godot web export to R2 at builds/{playtestId}/… (SPEC §6, §8).
 *
 *   pnpm upload-build -- --playtest pt_<ULID> --dir godot/export/web            # local (wrangler dev state)
 *   pnpm upload-build -- --playtest pt_<ULID> --dir godot/export/web --remote   # your Cloudflare account
 *
 * Runs with Node's built-in TypeScript type stripping (Node 22.18+ / 24): no build step, no extra deps.
 * Each file goes through `wrangler r2 object put` from the api/ folder, so --local writes to the same
 * .wrangler/state that `pnpm -F api dev` reads, and --remote uses your `wrangler login`.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BUCKET = 'afterplay';
const PLAYTEST_ID = /^pt_[0-9A-HJKMNP-TV-Z]{26}$/;
// Mirrors api/src/play/mime.ts. The Worker sets Content-Type from the extension anyway;
// storing it in R2 just keeps the dashboard and `r2 object get` honest.
const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  wasm: 'application/wasm',
  pck: 'application/octet-stream',
  json: 'application/json',
  png: 'image/png',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  css: 'text/css; charset=utf-8',
  webmanifest: 'application/manifest+json',
};

type Args = { playtest: string; dir: string; remote: boolean };

function usage(message?: string): never {
  if (message) console.error(`upload-build: ${message}`);
  console.error('usage: pnpm upload-build -- --playtest pt_<ULID> --dir godot/export/web [--remote]');
  process.exit(2);
}

function parseArgs(argv: string[]): Args {
  let playtest = '';
  let dir = '';
  let remote = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') continue; // pnpm forwards the separator
    else if (arg === '--playtest') playtest = argv[++i] ?? '';
    else if (arg === '--dir') dir = argv[++i] ?? '';
    else if (arg === '--remote') remote = true;
    else if (arg === '--local') remote = false;
    else usage(`unknown argument ${arg}`);
  }
  if (!PLAYTEST_ID.test(playtest)) usage('--playtest must be a pt_<ULID> id from POST /v1/playtests');
  if (!dir) usage('--dir is required');
  return { playtest, dir, remote };
}

function listFiles(root: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const apiDir = path.join(repoRoot, 'api');
  const dir = path.resolve(process.cwd(), args.dir);
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) usage(`${dir} is not a folder`);

  const files = listFiles(dir);
  if (!files.some((f) => path.relative(dir, f) === 'index.html')) {
    usage(`${dir} has no index.html; export with the "Web (no threads)" preset first`);
  }

  // Run wrangler's JS entry with this Node: no shell, so it behaves the same in PowerShell and bash.
  const wrangler = path.join(apiDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  if (!statSync(wrangler, { throwIfNoEntry: false })?.isFile()) usage('wrangler not found; run pnpm install first');
  const target = args.remote ? '--remote' : '--local';
  console.log(`Uploading ${files.length} files to r2://${BUCKET}/builds/${args.playtest}/ (${target.slice(2)})`);

  for (const file of files) {
    const rel = path.relative(dir, file).split(path.sep).join('/');
    const ext = rel.slice(rel.lastIndexOf('.') + 1).toLowerCase();
    const key = `${BUCKET}/builds/${args.playtest}/${rel}`;
    const sizeMb = (statSync(file).size / 1024 / 1024).toFixed(1);
    console.log(`  ${rel} (${sizeMb} MB)`);
    const result = spawnSync(
      process.execPath,
      [wrangler, 'r2', 'object', 'put', key, '--file', file, '--content-type', MIME[ext] ?? 'application/octet-stream', target],
      { cwd: apiDir, stdio: ['ignore', 'ignore', 'inherit'] },
    );
    if (result.status !== 0) {
      console.error(`upload-build: failed on ${rel} (exit ${result.status ?? 'signal'})`);
      process.exit(1);
    }
  }
  const base = args.remote ? 'https://<your-worker>.workers.dev' : 'http://127.0.0.1:8787';
  console.log(`Done. Play at ${base}/play/${args.playtest}/`);
}

main();
