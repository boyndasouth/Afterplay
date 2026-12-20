# CLAUDE.md — Afterplay

Guidance for Claude (and any coding agent) working in this repo. Read `SPEC.md` first. It is the source of truth for scope, schemas and the 7-day plan.

## What this project is

Afterplay is an AI playtest analyst for indie game developers. A Godot 4 addon records gameplay telemetry, the browser records optional think-aloud audio, and a Cloudflare pipeline turns many sessions into ranked friction findings with cited evidence. The designer accepts, rejects or marks each finding as by design.

**Core rule: Afterplay analyzes. It never creates game content and never writes to the game project.** Don't add features that generate art, code, levels or dialogue, or that modify a user's Godot project. If a task seems to need that, stop and ask.

## Repo layout

```
afterplay/
├─ CLAUDE.md
├─ SPEC.md
├─ package.json              # pnpm workspaces root
├─ pnpm-workspace.yaml
├─ shared/                   # Zod schemas + types used by api and web
│  └─ src/schema.ts
├─ api/                      # Cloudflare Worker (Hono)
│  ├─ src/index.ts           # routes
│  ├─ src/ingest/            # sessions, events, audio
│  ├─ src/play/              # serves Godot builds from R2 at /play/:playtestId/ + host bridge
│  ├─ src/queue/             # queue producer (enqueueJob), consumer and cron
│  ├─ src/pipeline/          # session job (transcribe, align), synthesis job (cluster, writeup), validate, templates
│  ├─ src/pipeline/prompts/  # versioned LLM prompts (writeup.v2.ts is current; each exports PROMPT_VERSION)
│  ├─ src/findings/          # GET findings read model + PUT decision route
│  ├─ src/dashboard/         # GET dashboard (sessions, key figures, map geometry), timeline, map.png
│  ├─ src/ai.ts              # ONLY place that calls Workers AI / Gemini
│  ├─ src/config.ts          # tunable constants (idle threshold, death penalty, DBSCAN eps)
│  ├─ migrations/            # D1 SQL migrations (0001_init.sql, …)
│  ├─ scripts/probe-writeup.ts  # dev-only Worker: one real write-up on a local cluster (spends neurons)
│  ├─ test/
│  └─ wrangler.toml
├─ web/                      # SvelteKit 3 on Cloudflare Workers (adapter-cloudflare): player page + dashboard
│  ├─ vite.config.ts         # SvelteKit config lives here (svelte.config.js is not supported in Kit 3)
│  ├─ src/routes/p/[playtestId]/     # tester player page: consent, mic, recorder, embeds the game
│  ├─ src/routes/d/[playtestId]/     # designer dashboard: owner token in sessionStorage only
│  └─ src/lib/               # imported as #lib/* (package.json "imports"); dashboard/ = pure shaping modules (+ *.test.ts) and components
├─ godot/
│  ├─ addons/afterplay/      # the addon (GDScript)
│  ├─ addons/afterplay/tools/capture_map.gd  # command-line map capture (PNG + zone rects) to a folder OUTSIDE the project
│  └─ demo/                  # "Ember Hollow" demo level with 4 planted friction points
└─ scripts/
   ├─ upload-build.ts        # pushes Godot web export to R2
   ├─ upload-map.ts          # pushes capture_map.gd output to R2 maps/{playtestId}.png/.json
   ├─ check-findings.ts      # GET findings → Zod schema + 100% citation check against D1
   └─ seed-demo.ts           # seeds a demo playtest
```

## Commands

```bash
pnpm install
pnpm -F api dev                 # wrangler dev (local D1/R2 emulation; Workers AI is remote and spends real neurons)
curl.exe http://127.0.0.1:8787/cdn-cgi/local/scheduled   # run the cron locally: wrangler dev never fires it by itself
pnpm -F api test                # vitest with @cloudflare/vitest-pool-workers
pnpm -F web test                # vitest over the dashboard's pure modules (web/src/lib/**/*.test.ts)
pnpm -F api db:migrate:local    # wrangler d1 migrations apply afterplay --local
pnpm -F api db:migrate:remote
pnpm -F api deploy
pnpm -F web dev                 # http://localhost:5173/p/<playtestId> (player), /d/<playtestId> (dashboard); API at VITE_AFTERPLAY_API
pnpm -F web build               # web deploy (wrangler deploy to Workers) is set up on Day 7
pnpm upload-build -- --playtest <id> --dir godot/export/web
pnpm upload-map -- --playtest <id> --dir <capture folder>   # after capture_map.gd (see below)
pnpm check-findings -- --playtest <id>   # needs $env:OWNER_TOKEN; add --api <url> --remote for a deployed Worker
pnpm seed-demo
pnpm typecheck && pnpm lint     # run before saying a task is done
```

Godot: open `godot/` in Godot 4.8 (the project file is saved in 4.8 format). Export preset **"Web (no threads)"** goes to `godot/export/web/`. GDScript tests use GUT (`godot --headless -s addons/gut/gut_cmdln.gd`).

## Opening the dashboard (local)

You need the playtest id (`pt_…`, from `POST /v1/playtests`) and its owner token (shown once at creation; only its hash is stored, so it can't be recovered from D1).

1. **Capture the level map** (once per level, again when the level layout changes). This is a command-line Godot run, not headless (it renders), and not an editor plugin. It writes `map.png` and `map.json` (world bounds + AfterplayZone rectangles) to `--out`, which must be **outside the Godot project** (the script refuses a folder inside it). It never writes into `res://` or saves the scene. `--afterplay-off` keeps the addon from recording a session; `--hide Player` leaves the player out of the picture.
   ```powershell
   & "<path to>\Godot_v4.8-stable_win64_console.exe" --path godot --script res://addons/afterplay/tools/capture_map.gd -- --afterplay-off --scene res://demo/level_2.tscn --out C:\dev\afterplay-maps\level_2 --hide Player
   ```
2. **Upload it to R2** as `maps/{playtestId}.png` and `.json`. The manifest is checked against `MapManifest` first. Add `--remote` for your Cloudflare account. Skipping steps 1-2 still works: the map is plain dark, and zone outlines are estimated from tester positions (drawn dashed).
   ```powershell
   pnpm upload-map -- --playtest pt_<ULID> --dir C:\dev\afterplay-maps\level_2
   ```
3. **Run the API and the web app**, then open the dashboard and paste the owner token. Restart `pnpm -F api dev` if it was running before the API changed.
   ```powershell
   pnpm -F api dev        # http://127.0.0.1:8787
   pnpm -F web dev        # http://localhost:5173 (must be in WEB_ORIGINS for CORS)
   start http://localhost:5173/d/pt_<ULID>
   ```
   The token stays in that tab's sessionStorage only (never the URL, localStorage or logs). "Forget token" clears it; a 401 clears it and asks again.

## Environment notes (developer machine)

- **Windows**, with dev folders under OneDrive. Keep this repo **outside OneDrive** (e.g. `C:\dev\afterplay`). OneDrive syncing `node_modules` and `.wrangler/` causes lock and EBUSY errors.
- Integrated GPU only. Godot's Compatibility renderer is fine; don't add features that need a discrete GPU.
- Avoid dependencies that compile native code on install. The stack is pure JS/TS and Godot.
- Use PowerShell-compatible commands in docs and scripts. Prefer `pnpm` scripts over bash one-liners.
- Prefer setups that run from the terminal and demo well.

## Stack and conventions

- **TypeScript strict** everywhere. No `any`; use `unknown` and parse with Zod.
- **Hono** for routes. Validate every request body with `@hono/zod-validator` using schemas from `shared/`.
- **D1**: write raw SQL via prepared statements (`env.DB.prepare(...).bind(...)`); no ORM. Schema changes only through new files in `api/migrations/`. Never edit an applied migration.
- **IDs**: ULIDs with prefixes (`pt_`, `ses_`, `evt_`, `utt_`, `cl_`, `fnd_`).
- **Time**: event `t` is float seconds since session start. Wall-clock fields are Unix ms integers.
- **AI calls** go only through `api/src/ai.ts` (`transcribe()`, `writeFinding()`). Pipeline code never calls a model directly, so the provider stays swappable.
- **SvelteKit 3**: config goes in `sveltekit({...})` in `web/vite.config.ts`; `web/tsconfig.json` extends `$app/tsconfig`; import shared code with `#lib/...`, not `$lib`. Player page is client-only (`ssr = false`).
- **Player handoff**: the web page creates the session, then embeds the game from the API at `/play/:playtestId/#embed&t0=<epoch ms>` in a cross-origin iframe. The game's host bridge posts `afterplay:hello`; the page answers with `afterplay:session {sessionId, uploadToken, testerLabel}` via `postMessage` (exact target origin, both sides check origin and source). The game posts `afterplay:ended` when it quits; the page then flushes audio and calls `/end`. Allowed page origins come from `WEB_ORIGINS` in wrangler.toml (also used for CORS). Message schemas are in `shared/src/schema.ts`.
- **Svelte 5** runes syntax. Styling with plain CSS and custom properties (match the Fieldnotes demo look: Literata, white/ink, carmine accent, prussian blue for selection, dark game map). No component library.
- **GDScript**: static typing (`var x: int`), `snake_case`, signals over polling, and nothing that blocks the main thread. The addon must never crash or stall the game when the network fails.

## AI pipeline rules (important)

1. **Clustering is deterministic.** Stages 1–3 (transcribe → align → cluster) involve no LLM reasoning. The LLM only *writes up* clusters.
2. **Structured evidence in, JSON out.** `writeFinding()` gets cluster stats + ≤ 8 utterances + event IDs (built by `pipeline/evidence.ts`; tester labels only, no positions or session ids), and returns text that must parse as `FindingDraft` in `shared/schema.ts`. The 70B gets JSON mode (`response_format: json_schema`).
3. **Every claim is cited.** `citations` must reference ids from that cluster's evidence.
4. **Validate, then trust.** `pipeline/validate.ts` drops citations that are not in the cluster's evidence, checks every number in `title` and `summary` against the cluster stats, and rejects code, telling the designer what to change or make, causes stated as fact, gendered references, titles that don't name the zone and the friction, and an `ask_next` that asks testers for fixes instead of what they saw, expected or were trying to do. On failure: retry once with the reasons, then use the stats template in `pipeline/templates.ts`. Each finding stores `model`, `prompt_version`, `used_template`, `dropped_citations` and `rejected_reasons`.
5. **Hypotheses, not orders.** Prompts phrase causes as "possible cause" and never suggest code or content changes.
6. Prompts live in `api/src/pipeline/prompts/` as versioned TypeScript modules (`writeup.v2.ts` is current, `writeup.v1.ts` stays because stored findings name it; each exports `PROMPT_VERSION`; `.ts` so the Worker bundle and vitest load them without custom rules). A changed prompt is a new file with a new version. Save the prompt version and model on each finding.
7. **Decisions survive re-runs.** Synthesis replaces clusters and findings, so decisions live in `finding_decisions` keyed by `(playtest_id, finding_key)`: `zone:<zone_id>`, or `hotspot:<x>,<y>` reused by a later hotspot within `DBSCAN_EPS_PX` (`pipeline/finding-keys.ts`). A run's findings stay hidden until its last write-up, then one batch swaps out the old set. A decision is `stale` when the finding's `testers_affected` differs from when it was made.

## Free-tier budget rules (see SPEC.md §13)

- Workers AI free allowance: **10,000 neurons/day, resets 00:00 UTC**. Over the limit, calls throw. They are not queued.
- Models: `@cf/openai/whisper-large-v3-turbo` with `vad_filter` and the game words in `TRANSCRIBE_VOCABULARY` as `initial_prompt` (transcription; picked over `@cf/openai/whisper` on Day 4 because v1 has no segments, mis-times the first word and invents text on silence; switch back with `TRANSCRIBE_MODEL` in config.ts), `@cf/meta/llama-3.3-70b-instruct-fp8-fast` (write-ups, ~56–59 neurons each on real clusters), `@cf/meta/llama-3.1-8b-instruct-fp8-fast` (low-budget fallback). Neuron costs per model are constants in `api/src/config.ts`.
- The 8B fallback still answered on 2026-12-20 but has no docs page and is missing from the JSON-mode list and `wrangler ai models`. If it is removed (`5007: No such model`), write-ups use the template instead of failing the job. Replacement to price and test: `@cf/meta/llama-4-scout-17b-16e-instruct`.
- `ai.ts` must check `ai_usage` before every call and record spend after it. Thresholds: Whisper stops at 7,000/day; switch to 8B at 8,500; above 9,500, set the job to `waiting_budget` until the next UTC midnight.
- Queues free plan: **10,000 ops/day, 24h message retention**. Queue messages carry only a job id (<1 KB). Durable state is in the D1 `jobs` table, and a cron trigger re-enqueues due jobs. Never enqueue per event or per audio chunk.
- Tests must cover: the budget guard switching models, `waiting_budget` scheduling (a synthesis job resumes at its write-up cursor), and a job surviving a dropped or expired queue message.

## Privacy rules

- Audio only with explicit consent (`consent_audio = 1`). Off by default.
- Testers are only ever `T1…Tn`. Never store names, emails or IP addresses in D1 or logs.
- Hash owner tokens (SHA-256) before storing. Never log tokens.
- R2 lifecycle deletes `audio/` after 30 days.

## Testing expectations

- Every pipeline stage has unit tests with fixture sessions in `api/test/fixtures/` (including the 4 planted friction points).
- Ingest tests: idempotent re-POST of the same event IDs, oversized batch rejection, bad token → 401.
- `validate.ts` tests: fabricated citation is dropped; mismatched number, code or a content suggestion triggers the retry and then the template. Real 70B replies (v1 and v2) are fixtures in `api/test/fixtures/writeup/`.
- Dashboard: data shaping (headline, figures, pipeline strip, map layers, feed, replay) and token handling live in pure modules under `web/src/lib/dashboard/` with unit tests; components only draw. The dashboard writes nothing but decisions.
- Before marking a task done: `pnpm typecheck && pnpm lint && pnpm -F api test && pnpm -F web test` all pass.

## Working style for agents

- Follow the day-by-day plan in SPEC.md §14. If behind, use the cut order there. Don't silently expand scope.
- Make small, reviewable commits with conventional messages (`feat(api): …`, `fix(addon): …`).
- Check free-tier limits (Workers AI, Queues, D1) in the current Cloudflare docs before relying on them. They change often.
- If a Workers AI model name in SPEC.md isn't in the current catalog, pick the closest current Whisper / Llama-instruct model, update `ai.ts`, and note the change.
- Ask before: adding a dependency over 1 MB, adding a new Cloudflare product, or changing a D1 schema that's already been applied remotely.
- Never commit `.dev.vars`, `.env`, tokens or `wrangler` account IDs.

## Definition of done (v1)

See SPEC.md §15. In short: playable from a link, findings with 100% valid citations, ≥ 3 of 4 planted issues found across 10 sessions, deployed on the free tier, README with metrics and a GIF.
