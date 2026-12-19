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
│  ├─ src/queue/             # queue producer (enqueueJob) and consumer
│  ├─ src/pipeline/          # transcribe, align, cluster, writeup, validate
│  ├─ src/ai.ts              # ONLY place that calls Workers AI / Gemini
│  ├─ src/config.ts          # tunable constants (idle threshold, death penalty, DBSCAN eps)
│  ├─ migrations/            # D1 SQL migrations (0001_init.sql, …)
│  ├─ test/
│  └─ wrangler.toml
├─ web/                      # SvelteKit 3 on Cloudflare Workers (adapter-cloudflare): player page + dashboard
│  ├─ vite.config.ts         # SvelteKit config lives here (svelte.config.js is not supported in Kit 3)
│  ├─ src/routes/p/[playtestId]/     # tester player page: consent, mic, recorder, embeds the game
│  ├─ src/routes/dash/[playtestId]/  # dashboard (Day 6, not built yet)
│  └─ src/lib/               # imported as #lib/* (package.json "imports"); duck.ts (DuckDB-WASM) comes on Day 6
├─ godot/
│  ├─ addons/afterplay/      # the addon (GDScript)
│  └─ demo/                  # "Ember Hollow" demo level with 4 planted friction points
└─ scripts/
   ├─ upload-build.ts        # pushes Godot web export to R2
   └─ seed-demo.ts           # seeds a demo playtest
```

## Commands

```bash
pnpm install
pnpm -F api dev                 # wrangler dev (local D1/R2 emulation)
pnpm -F api test                # vitest with @cloudflare/vitest-pool-workers
pnpm -F api db:migrate:local    # wrangler d1 migrations apply afterplay --local
pnpm -F api db:migrate:remote
pnpm -F api deploy
pnpm -F web dev                 # http://localhost:5173/p/<playtestId>, talks to the API at VITE_AFTERPLAY_API
pnpm -F web build               # web deploy (wrangler deploy to Workers) is set up on Day 7
pnpm upload-build -- --playtest <id> --dir godot/export/web
pnpm seed-demo
pnpm typecheck && pnpm lint     # run before saying a task is done
```

Godot: open `godot/` in Godot 4.8 (the project file is saved in 4.8 format). Export preset **"Web (no threads)"** goes to `godot/export/web/`. GDScript tests use GUT (`godot --headless -s addons/gut/gut_cmdln.gd`).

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
2. **Structured evidence in, JSON out.** `writeFinding()` gets cluster stats + ≤ 8 utterances + event IDs, and returns JSON matching `FindingDraft` in `shared/schema.ts`.
3. **Every claim is cited.** `citations` must reference ids from that cluster's evidence.
4. **Validate, then trust.** `pipeline/validate.ts` drops unknown citations and checks the numbers in `summary` against cluster stats. On failure: retry once, then use the template in `pipeline/templates.ts`.
5. **Hypotheses, not orders.** Prompts phrase causes as "possible cause" and never suggest code or content changes.
6. Prompts live in `api/src/pipeline/prompts/` as versioned files (`writeup.v1.md`). Save the prompt version and model on each finding.

## Free-tier budget rules (see SPEC.md §13)

- Workers AI free allowance: **10,000 neurons/day, resets 00:00 UTC**. Over the limit, calls throw. They are not queued.
- Models: `@cf/openai/whisper-large-v3-turbo` with `vad_filter` (transcription; picked over `@cf/openai/whisper` on Day 4 because v1 has no segments, mis-times the first word and invents text on silence; switch back with `TRANSCRIBE_MODEL` in config.ts), `@cf/meta/llama-3.3-70b-instruct-fp8-fast` (write-ups), `@cf/meta/llama-3.1-8b-instruct-fp8-fast` (low-budget fallback). Neuron costs per model are constants in `api/src/config.ts`.
- `ai.ts` must check `ai_usage` before every call and record spend after it. Thresholds: Whisper stops at 7,000/day; switch to 8B at 8,500; above 9,500, set the job to `waiting_budget` until the next UTC midnight.
- Queues free plan: **10,000 ops/day, 24h message retention**. Queue messages carry only a job id (<1 KB). Durable state is in the D1 `jobs` table, and a cron trigger re-enqueues due jobs. Never enqueue per event or per audio chunk.
- Tests must cover: the budget guard switching models, `waiting_budget` scheduling, and a job surviving a dropped or expired queue message.

## Privacy rules

- Audio only with explicit consent (`consent_audio = 1`). Off by default.
- Testers are only ever `T1…Tn`. Never store names, emails or IP addresses in D1 or logs.
- Hash owner tokens (SHA-256) before storing. Never log tokens.
- R2 lifecycle deletes `audio/` after 30 days.

## Testing expectations

- Every pipeline stage has unit tests with fixture sessions in `api/test/fixtures/` (including the 4 planted friction points).
- Ingest tests: idempotent re-POST of the same event IDs, oversized batch rejection, bad token → 401.
- `validate.ts` tests: fabricated citation is dropped; mismatched number triggers fallback.
- Before marking a task done: `pnpm typecheck && pnpm lint && pnpm -F api test` all pass.

## Working style for agents

- Follow the day-by-day plan in SPEC.md §14. If behind, use the cut order there. Don't silently expand scope.
- Make small, reviewable commits with conventional messages (`feat(api): …`, `fix(addon): …`).
- Check free-tier limits (Workers AI, Queues, D1) in the current Cloudflare docs before relying on them. They change often.
- If a Workers AI model name in SPEC.md isn't in the current catalog, pick the closest current Whisper / Llama-instruct model, update `ai.ts`, and note the change.
- Ask before: adding a dependency over 1 MB, adding a new Cloudflare product, or changing a D1 schema that's already been applied remotely.
- Never commit `.dev.vars`, `.env`, tokens or `wrangler` account IDs.

## Definition of done (v1)

See SPEC.md §15. In short: playable from a link, findings with 100% valid citations, ≥ 3 of 4 planted issues found across 10 sessions, deployed on the free tier, README with metrics and a GIF.
