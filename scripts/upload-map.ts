/**
 * Uploads a level map captured by godot/addons/afterplay/tools/capture_map.gd to R2:
 *   <dir>/map.png  -> maps/{playtestId}.png   dashboard background
 *   <dir>/map.json -> maps/{playtestId}.json  world bounds + zone rectangles (checked against MapManifest)
 *
 *   pnpm upload-map -- --playtest pt_<ULID> --dir C:\dev\afterplay-maps\level_2            # local (wrangler dev state)
 *   pnpm upload-map -- --playtest pt_<ULID> --dir C:\dev\afterplay-maps\level_2 --remote   # your Cloudflare account
 *   (--persist-to <dir> is passed to wrangler for a non-default local state folder)
 *
 * Like upload-build.ts: Node's built-in TypeScript type stripping, `wrangler r2 object put` from api/.
 * Reads only the two files; writes nothing to disk.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MapManifest } from '../shared/src/schema.ts';

const BUCKET = 'afterplay';
const PLAYTEST_ID = /^pt_[0-9A-HJKMNP-TV-Z]{26}$/;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

type Args = { playtest: string; dir: string; remote: boolean; persistTo: string };

function usage(message?: string): never {
  if (message) console.error(`upload-map: ${message}`);
  console.error('usage: pnpm upload-map -- --playtest pt_<ULID> --dir <folder with map.png and map.json> [--remote] [--persist-to <dir>]');
  process.exit(2);
}

function parseArgs(argv: string[]): Args {
  const args: Args = { playtest: '', dir: '', remote: false, persistTo: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') continue;
    else if (a === '--playtest') args.playtest = argv[++i] ?? '';
    else if (a === '--dir') args.dir = argv[++i] ?? '';
    else if (a === '--remote') args.remote = true;
    else if (a === '--local') args.remote = false;
    else if (a === '--persist-to') args.persistTo = argv[++i] ?? '';
    else usage(`unknown argument ${a}`);
  }
  if (!PLAYTEST_ID.test(args.playtest)) usage('--playtest must be a pt_<ULID> id from POST /v1/playtests');
  if (!args.dir) usage('--dir is required');
  if (args.remote && args.persistTo) usage('--persist-to is for local state only');
  return args;
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const apiDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'api');
  const dir = path.resolve(process.cwd(), args.dir);
  const png = path.join(dir, 'map.png');
  const json = path.join(dir, 'map.json');
  if (!statSync(png, { throwIfNoEntry: false })?.isFile()) usage(`${png} not found; run capture_map.gd first`);
  if (!statSync(json, { throwIfNoEntry: false })?.isFile()) usage(`${json} not found; run capture_map.gd first`);

  const head = readFileSync(png).subarray(0, PNG_MAGIC.length);
  if (!PNG_MAGIC.every((b, i) => head[i] === b)) usage(`${png} is not a PNG`);
  let manifest: MapManifest;
  try {
    manifest = MapManifest.parse(JSON.parse(readFileSync(json, 'utf8')));
  } catch (err) {
    usage(`${json} is not a valid map manifest: ${err instanceof Error ? err.message : String(err)}`);
  }

  const wrangler = path.join(apiDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  if (!statSync(wrangler, { throwIfNoEntry: false })?.isFile()) usage('wrangler not found; run pnpm install first');
  const target = args.remote ? ['--remote'] : ['--local', ...(args.persistTo ? ['--persist-to', path.resolve(args.persistTo)] : [])];
  console.log(`Uploading map (${manifest.image.width}x${manifest.image.height} px, ${manifest.zones.length} zones) to r2://${BUCKET}/maps/ (${args.remote ? 'remote' : 'local'})`);
  for (const [file, ext, type] of [
    [png, 'png', 'image/png'],
    [json, 'json', 'application/json'],
  ] as const) {
    const key = `${BUCKET}/maps/${args.playtest}.${ext}`;
    const result = spawnSync(process.execPath, [wrangler, 'r2', 'object', 'put', key, '--file', file, '--content-type', type, ...target], {
      cwd: apiDir,
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    if (result.status !== 0) {
      console.error(`upload-map: failed on ${key} (exit ${result.status ?? 'signal'})`);
      process.exit(1);
    }
    console.log(`  ${key}`);
  }
  console.log('Done. Reload the dashboard to see the map.');
}

main();
