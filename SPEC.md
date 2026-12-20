# Afterplay — Product & Technical Spec

> **Afterplay turns human playtests into findings a designer can act on.**
> A Godot addon records what players *do*, the browser records what they *say*, and an AI pipeline finds where they got stuck and explains why, with every claim linked to evidence. The designer makes every decision. Afterplay never edits the game.

- **Status:** v1 spec for a one-week build (portfolio project, Dec 2026)
- **Owner:** Shiwin
- **Formerly:** "Fieldnotes" (renamed to Afterplay)
- **Reference demo:** the interactive Fieldnotes simulation built during planning. Its layout is the target for the dashboard.

---

## 1. Problem

Indie developers can usually find a few playtesters. What they can't do well is turn those sessions into decisions.

| Signal | Data point | Source |
|---|---|---|
| Playtesting is the top AI use case | Among developers who use AI, playtesting and balancing is the most common use (~47%) | GDC State of the Game Industry 2026 (via Rework summary) |
| AI backlash is real | 40% of developers use generative AI at work; 55% think it harms the industry | GDC State of the Game Industry, Nov 2026 |
| Creative work is off-limits | Developers are open to "select uses," but creative and player-facing content is largely off the table | GDC 2026 via Game Developer |
| Indies lack playtest capacity | Time and resource limits restrict how much playtesting indies can do, e.g. limited access to participants | Linåker et al., arXiv 2411.17183 |
| The market punishes rough games | ~19,100 Steam releases in 2025; ~9,300 have fewer than 10 reviews | SteamDB via PC Gamer |
| Existing AI tools test code, not experience | Godot MCP servers can drive a running game, but their authors say they "won't tell you if your game is fun" | godot-mcp-runtime README |

**The gap:** Engine-side AI tools (Godot MCPs, Unity AI) check whether the game *works*. Enterprise bots (modl.ai) simulate players. Recording services (Poki Playtesting, PlaytestCloud) give you hours of video to watch yourself. None of them do the *synthesis*: grouping many real human sessions into ranked, evidence-backed friction findings for a small team.

## 2. Positioning

**Afterplay is an analyst, not a creator.**

- It never generates art, code, levels or dialogue for the game.
- It never writes to the game project.
- Each finding is a hypothesis with cited evidence. The designer accepts it, rejects it or marks it as by design.

This positioning answers the industry's AI skepticism directly, and it's the story to tell in interviews.

## 3. Users

| Persona | Need |
|---|---|
| **Solo/indie dev** (primary) | "I had 6 friends play. Tell me the 3 things to fix first, and show me proof." |
| **Playtester** | Click a link, play in the browser, optionally talk out loud. No install, no account. |
| **Small-team designer** (secondary) | Compare build 0.4 to 0.5: did the bridge fix work? |

## 4. Scope

### v1 (this week): must have
1. **Godot 4 addon** (`addons/afterplay/`): an autoload that batches telemetry, plus an `AfterplayZone` node (Area2D/Area3D) for designers to label regions.
2. **Hosted web player**: a tester opens `/{playtestId}`, gives consent, plays the Godot web build, and can optionally turn on the mic.
3. **Ingest API** on Cloudflare Workers (Hono), with storage in D1 + R2.
4. **Transcription**: think-aloud audio chunks → Whisper (Workers AI) → timestamped transcript lines.
5. **Synthesis pipeline**: align events and speech → cluster friction → LLM write-up with event-ID citations → validation pass.
6. **Dashboard** (SvelteKit on Cloudflare Workers): map with paths, confusion-heat and death layers; session replay scrubber; event and transcript feed; finding cards with Accept / Reject / By design.
7. **Demo game**: a small Godot 2D level ("Ember Hollow, Level 2") with built-in friction: spike corridor, moving-platform bridge, hidden key room, locked gate.
8. **Deployed and public**: live URL, README with GIF, seeded demo playtest.

### v1.1 (stretch, only if time allows)
- Build-over-build comparison: did accepted findings shrink in the next build?
- Export findings as GitHub Issues or Markdown.
- An Afterplay MCP server so a designer's coding agent can *read* findings (read-only).

### Non-goals
- No game content generation of any kind.
- No automated bot playtesting.
- No native desktop or mobile builds in v1 (web export only).
- No payments, teams or org accounts.

## 5. Architecture

```
 Tester browser                                   Cloudflare
┌──────────────────────────────┐           ┌───────────────────────────────┐
│ Web player page /p/:id       │           │ Worker API (Hono, TypeScript) │
│  (SvelteKit on Workers)      │  audio    │  POST /v1/sessions            │
│  ├─ consent + mic toggle     ├──────────▶│  PUT  /v1/sessions/:id/audio  │
│  ├─ MediaRecorder (30s chunks)│  /end    │  POST /v1/sessions/:id/end    │
│  └─ <iframe> /play/:id/      │           │  POST /v1/sessions/:id/events │
│      ▲ postMessage session   │  events   │  GET  /play/:id/* (R2 build)  │
│      └─ Godot build + host ──┼──────────▶│                               │
│         bridge (JS)          │           └──────┬─────────────┬──────────┘
└──────────────────────────────┘                  │             │
                                           ┌──────▼───┐   ┌─────▼─────┐
                                           │   D1     │   │    R2     │
                                           │ sessions │   │ audio,    │
                                           │ events   │   │ builds,   │
                                           │ findings │   │ snapshots │
                                           └──────┬───┘   └─────┬─────┘
                                                  │  Queue      │
                                           ┌──────▼─────────────▼──────┐
                                           │ Synthesis consumer Worker │
                                           │ 1 transcribe (Whisper)    │
                                           │ 2 align speech↔events     │
                                           │ 3 cluster friction        │
                                           │ 4 LLM write-up + cite     │
                                           │ 5 validate citations      │
                                           └──────────────┬────────────┘
 Designer browser                                         │
┌──────────────────────────────┐                          │
│ Dashboard (SvelteKit/Workers)│◀─────────────────────────┘
│  map layers, feed, replay    │   GET /v1/playtests/:id/dashboard, /timeline
│  key figures from the API    │   (DuckDB-WASM cut on Day 6, §14)
└──────────────────────────────┘
```

### Stack (all free tier; check current limits before building)

| Layer | Choice | Why / new for Shiwin? |
|---|---|---|
| Game + addon | Godot 4.4+, GDScript | New engine; light Windows install, nothing to compile |
| API | Cloudflare Workers + **Hono** (TypeScript) | New |
| Database | **Cloudflare D1** (SQLite at the edge) | New (SQLite is familiar) |
| Blob storage | **Cloudflare R2** | New |
| Async jobs | **Cloudflare Queues** (on the Free plan: 10,000 ops/day, 24h retention) + a cron Worker that re-enqueues pending jobs | New |
| Speech-to-text | **Workers AI** `@cf/openai/whisper-large-v3-turbo` with `vad_filter: true` (46.63 neurons/audio min). Picked on Day 4 over `@cf/openai/whisper` (41.14), which has no segments, mis-times the first word and invents text on silence. Turbo gave correct segment times and returned nothing on a silent chunk. Switch with `TRANSCRIBE_MODEL` in `api/src/config.ts` | New |
| LLM | Workers AI `@cf/meta/llama-3.3-70b-instruct-fp8-fast`; budget fallback `@cf/meta/llama-3.1-8b-instruct-fp8-fast` (last resort: Gemini API free tier) | New provider |
| Frontend | **SvelteKit 3** on Cloudflare Workers (`@sveltejs/adapter-cloudflare`, Workers Static Assets; Pages is no longer the adapter's target) | New (replaces React/Next) |
| Analytics | Key figures computed in the API (Day 6). DuckDB-WASM was cut: npm `latest` 1.33.1-dev57 ships a 36 MB `duckdb-eh.wasm` (8 MB gzip), over the 25 MiB Workers Static Assets file limit, and nothing else needed Parquet | Cut |
| Validation | **Zod** schemas shared by API and dashboard | New |
| Tests | Vitest + `@cloudflare/vitest-pool-workers`; GUT for GDScript | New |

## 6. Godot addon

### Files
```
addons/afterplay/
  plugin.cfg
  plugin.gd              # registers autoload + AfterplayZone custom type
  afterplay.gd           # autoload singleton "Afterplay"
  afterplay_zone.gd      # Area2D subclass with zone_id, display_name
  afterplay_config.tres  # endpoint URL, playtest_id, sample_hz, idle thresholds
```

### Public API (GDScript)
```gdscript
Afterplay.track_player(node: Node2D)          # position source, required
Afterplay.event(type: String, data := {})     # custom event
Afterplay.death(cause: String)                # sugar for event("death")
Afterplay.checkpoint(id: String)
Afterplay.level_start(level_id: String)
Afterplay.level_end(level_id: String, result: String)  # "complete"|"quit"
```

### Automatic behavior
- **Position sampling** at 2 Hz (configurable): `{t, x, y, zone_id}`.
- **Idle detection**: no input AND speed < threshold for ≥ 4s → `idle_start`; resumes → `idle_end` with duration. This is the main "confusion" signal.
- **Zone enter/exit** from every `AfterplayZone`; events carry the zone's **NodePath**, which becomes the "scene node" on finding cards.
- **Batching**: flush every 5s or 50 events via `JavaScriptBridge` → host bridge script (injected by the Worker into the served build) → `fetch`. This keeps network code out of GDScript on web; native builds use `HTTPRequest`.
- **Session handoff (web)**: the player page at `web/` route `/p/[playtestId]` creates the session (`POST /v1/sessions`) and embeds the build from the API origin in a cross-origin iframe at `/play/:playtestId/#embed&t0=<epoch ms>`. The host bridge posts `afterplay:hello` to the parent; the page replies with `afterplay:session {sessionId, uploadToken, testerLabel}` via `postMessage` with an exact target origin. The bridge accepts it only from `window.parent` with an origin listed in `WEB_ORIGINS`. When the game quits, the addon calls `endSession()` and the bridge posts `afterplay:ended`; the page flushes the last audio chunk and calls `/end`. Opened directly (no `#embed`), the build creates its own session and calls `/end` itself.
- **Session clock**: monotonic `t` in seconds since session start, shared with the host page so audio and events line up. The page passes its clock origin as `t0` in the iframe hash; the iframe offsets by `t0 - performance.timeOrigin`. Each audio chunk carries its start time on this clock.
- **Failure handling**: queue in memory, retry with backoff, drop after 500 buffered events (never stall the game).

### Export settings
- Web export with **threads disabled** (Godot 4.3+), so no COOP/COEP headers are needed.
- Builds are uploaded to R2 via `npm run upload-build -- --playtest <id> --dir ./export/web` (the `.wasm` is too big for the static-assets per-file limit, so R2 serves it through the Worker at `/play/:playtestId/`).

## 7. Event schema

```ts
// shared/schema.ts (Zod)
Event = {
  id: string            // ulid, generated client-side
  session_id: string
  t: number             // seconds since session start (float)
  type: 'session_start'|'pos'|'idle_start'|'idle_end'|'death'|'respawn'
       |'zone_enter'|'zone_exit'|'checkpoint'|'level_start'|'level_end'
       |'quit'|'custom'
  x?: number; y?: number
  zone_id?: string      // from AfterplayZone
  node_path?: string
  data?: Record<string, string|number|boolean>   // max 1 KB
}
```
- `pos` events go to a separate table/stream because they make up most of the volume.
- The server rejects batches > 200 events or > 64 KB.

## 8. Data model (D1)

```sql
CREATE TABLE playtests (id TEXT PRIMARY KEY, game TEXT, build TEXT, level_map_key TEXT,
  created_at INTEGER, owner_token_hash TEXT);
CREATE TABLE sessions (id TEXT PRIMARY KEY, playtest_id TEXT REFERENCES playtests(id),
  tester_label TEXT, consent_audio INTEGER, started_at INTEGER, ended_at INTEGER,
  status TEXT CHECK (status IN ('live','ended','processed','failed')));
CREATE TABLE events (id TEXT PRIMARY KEY, session_id TEXT, t REAL, type TEXT,
  x REAL, y REAL, zone_id TEXT, node_path TEXT, data TEXT);
CREATE INDEX ev_session_t ON events(session_id, t);
CREATE TABLE positions (session_id TEXT, t REAL, x REAL, y REAL, zone_id TEXT);
CREATE TABLE utterances (id TEXT PRIMARY KEY, session_id TEXT, t_start REAL, t_end REAL,
  text TEXT, audio_key TEXT);
CREATE TABLE clusters (id TEXT PRIMARY KEY, playtest_id TEXT, kind TEXT, zone_id TEXT,
  cx REAL, cy REAL, testers_affected INTEGER, seconds_lost REAL, evidence TEXT /* JSON ids */);
CREATE TABLE findings (id TEXT PRIMARY KEY, playtest_id TEXT, cluster_id TEXT,
  title TEXT, summary TEXT, possible_cause TEXT, ask_next TEXT, severity TEXT,
  citations TEXT /* JSON: event + utterance ids */, model TEXT, created_at INTEGER);
-- Decisions survive synthesis re-runs: keyed by a stable finding_key ('zone:<zone_id>' or
-- 'hotspot:<x>,<y>'), not by finding id (migration 0003; the 0001 `decisions` table is unused).
CREATE TABLE finding_decisions (playtest_id TEXT, finding_key TEXT,
  decision TEXT CHECK (decision IN ('accepted','rejected','by_design')), note TEXT, decided_at INTEGER,
  finding_id TEXT, testers_affected INTEGER /* for the stale flag */, PRIMARY KEY (playtest_id, finding_key));
-- Durable job state. Queue messages only point here (see §13: free-tier messages expire after 24h).
CREATE TABLE jobs (id TEXT PRIMARY KEY, kind TEXT CHECK (kind IN ('session','synthesis')),
  ref_id TEXT, stage TEXT, status TEXT CHECK (status IN ('pending','running','waiting_budget','done','failed')),
  attempts INTEGER DEFAULT 0, next_run_at INTEGER, error TEXT, updated_at INTEGER);
-- Neuron spend per UTC day, written by ai.ts after every call.
CREATE TABLE ai_usage (day TEXT, model TEXT, neurons REAL, calls INTEGER, PRIMARY KEY (day, model));
```

R2 keys: `builds/{playtestId}/…`, `audio/{sessionId}/{chunkIndex}.webm`, `maps/{playtestId}.png` (level screenshot used as the dashboard background) and `maps/{playtestId}.json` (`MapManifest`: world bounds of the image + AfterplayZone rectangles), both written by the addon's command-line tool `tools/capture_map.gd` to a folder outside the game project and uploaded with `pnpm upload-map`. Without a manifest the dashboard estimates zone outlines from tester positions.

## 9. API (Hono)

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/v1/playtests` | owner token | Create playtest, returns `playtestId` + owner token (shown once) |
| POST | `/v1/sessions` | playtest id | Body: `{playtestId, consentAudio}` → `{sessionId, uploadToken}` |
| POST | `/v1/sessions/:id/events` | session token | Batched events, idempotent on event `id` |
| PUT | `/v1/sessions/:id/audio/:chunk` | session token | ≤ 30s WebM/Opus chunk, sent only if `consentAudio` |
| POST | `/v1/sessions/:id/end` | session token | Enqueues per-session processing |
| POST | `/v1/playtests/:id/synthesize` | owner token | Enqueues cross-session synthesis |
| GET | `/v1/playtests/:id/findings` | owner token | Findings + decisions |
| PUT | `/v1/findings/:id/decision` | owner token | `{decision: accepted\|rejected\|by_design, note?}`; the finding must belong to the token's playtest |
| GET | `/v1/playtests/:id/dashboard` | owner token | Playtest, sessions by T-label with job status, key figures, map geometry |
| GET | `/v1/playtests/:id/timeline` | owner token | Events, positions and transcript lines per T-label (map, feed, replay) |
| GET | `/v1/playtests/:id/map.png` | owner token | Level screenshot from R2 |
| GET | `/play/:playtestId/*` | public | Serves the web build from R2 with correct MIME types |

Rate limits: ≤ 1 events POST/sec/session, ≤ 120 audio chunks/session.

## 10. AI pipeline

### Stage 1: Transcribe (per session)
- Each audio chunk → Whisper → segments with offsets.
- `utterance.t_start = chunk_start_t + segment.start`, where `chunk_start_t` is the session clock when MediaRecorder started that chunk.
- Cleanup before storing (`pipeline/cleanup.ts`, tested on real Whisper output): drop segments with high `no_speech_prob` or compression ratio, mostly zero-length words, phrase loops, or stock phrases ("see you in the next video").

### Stage 2: Align
- Attach each utterance to the nearest friction event within ±6s, and to the zone the player was in at `t_start`.

### Stage 3: Cluster (deterministic, no LLM)
Friction signals per session:
- `idle` stretches ≥ 10s
- `death` events
- `quit` events
- **backtrack**: re-entering a zone already left, with no checkpoint in between

Grouping:
1. **Labeled**: group by `zone_id` (designer-defined `AfterplayZone`).
2. **Unlabeled**: DBSCAN over idle and death coordinates (eps ≈ 48 px, minPts = 3 points from ≥ 2 testers) to catch friction the designer didn't predict.

Score: `impact = testers_affected × seconds_lost`, where seconds_lost = idle time + 8s per death + backtrack duration (tunable constants in `config.ts`).

### Stage 4: Write-up (LLM)
- Input: **structured evidence only** (cluster stats, ≤ 8 utterances, event ids). No raw logs.
- Output: JSON validated by Zod:
  ```json
  {"title": "...", "summary": "...", "possible_cause": "...",
   "ask_next": "...", "severity": "high|medium|low",
   "citations": ["evt_…", "utt_…"]}
  ```
- Prompt rules: phrase causes as hypotheses; never suggest code or content; never mention a tester's identity beyond their label. Prompt in `api/src/pipeline/prompts/writeup.v2.ts` (`PROMPT_VERSION`). Titles name the zone and the friction ("Repeated falls on bridge"); `ask_next` asks what the tester saw, expected or was trying to do, never for fix or design ideas.
- One write-up per cluster, highest impact first, at most 10 per run (`MAX_FINDINGS_PER_RUN`). The job saves a cursor after each finding, so a budget pause resumes without redoing finished write-ups.

### Stage 5: Validate
- Every citation id must exist and belong to the cluster. Drop any that don't; if none is left, the reply fails.
- Numbers in `title` and `summary` must match the cluster stats (regex check, number words included).
- No code, no telling the designer what to change or make, causes phrased as hypotheses, no personal details beyond T-labels.
- The title names the zone (or "an unlabeled spot") and the friction; `ask_next` asks about what the tester saw, expected or was trying to do and never asks for fixes.
- On any failure, retry once with the reasons, then fall back to a template built from the stats. If the fallback model has been removed from the catalog, use the template instead of failing the job.
- Store the `model`, prompt version and whether the template was used on each finding.

### Evaluation (proof for the README)
- The demo game has **4 planted friction points**. Run 10+ sessions (real friends plus scripted runs).
- Report **recall** (planted issues found), **precision** (findings that match a real issue), and **citation validity rate** (target 100% after validation).

## 11. Dashboard

Based on the Fieldnotes demo:
- **Header**: game, build, playtest; decision tally.
- **Headline** written from the top finding ("4 of 6 testers got stuck at the bridge gap").
- **Map**: level screenshot plus layers (paths / confusion heat / deaths), with zone outlines labeled in place.
- **Replay scrubber**: pick a session, scrub the timeline, see the dot move; transcript lines appear at their timestamps.
- **Feed**: Telemetry and Think-aloud tabs; clicking a finding filters the feed to its zone.
- **Key figures**: finished, quit, deaths, median finish time, seconds stuck.
- **Finding cards**: severity, testers affected, seconds-lost bar, evidence, quote with timestamp, scene node path, possible cause, question for next time, Accept / Reject / By design.
- **Pipeline strip** showing processing status per stage.

### Changes from the plan (Day 6, as built)
- **Route and token**: `/d/:playtestId` (not `/dash/`). The owner token is asked for once and kept in the tab's sessionStorage only.
- **Key figures are computed in the API** (`GET /v1/playtests/:id/dashboard`), not with DuckDB-WASM in the browser (§14 cut order). The npm `latest` build ships a 36 MB wasm (8 MB gzip), over the 25 MiB Workers Static Assets file limit. `export.parquet` was not built. "Seconds stuck" is the pipeline's idle signal (stretches ≥ `IDLE_MIN_SEC`), so it agrees with the findings. "Finished" means `level_end` with `result: complete`; median finish time uses its `duration`.
- **Map data**: `GET /v1/playtests/:id/timeline` gives events, positions and transcript lines per T-label (never session ids), and `GET /v1/playtests/:id/map.png` gives the screenshot. Zone rectangles come from `maps/{id}.json`, written by the addon's **command-line** tool `tools/capture_map.gd` (not an editor tool) to a folder outside the game project and uploaded with `pnpm upload-map`. Without it, outlines are estimated from tester positions and drawn dashed. Paths break at time gaps, long jumps and respawns. Heat is idle stretches weighted by duration.
- **Headline** is a fixed sentence from the top finding's stats, not model text: "{n} of {m} testers {verb} at the {zone}". For deaths in a zone, n counts the testers who died there (verb "fell" when most deaths have `cause: fell`). A cluster with mixed signals reads "ran into trouble".
- **Feed filter**: a zone finding filters to its zone. A hotspot finding (no zone) filters to its cited events and quotes.
- **Pipeline strip**: five cells (Play, Transcribe, Align, Cluster, Write-up + validate). The reset hour is computed in America/Chicago, so the budget message reads 7 PM during daylight saving time. A note appears when processed sessions are newer than the shown findings.
- **Replay scrubber** was built (not cut): pick a tester, scrub or play at 4×, and the dot holds across gaps and respawns instead of sliding.
- **400 px**: one column with findings first. The map keeps a 640 px minimum and scrolls sideways inside its own box.

## 12. Privacy & consent

- Testers see a plain consent screen. Audio is **off by default** and records only while the mic indicator is visible.
- Testers are labeled T1…Tn. No names, emails or IPs are stored.
- Audio is deleted from R2 30 days after transcription (R2 lifecycle rule). Transcripts are kept.
- Owner tokens are stored hashed (SHA-256). Session tokens are scoped to a single session.
- The LLM only receives transcript snippets and aggregate stats.

## 13. Free-tier budget (verified against Cloudflare pricing pages, Dec 18, 2026)

### Limits that matter
| Product | Free plan limit | Notes |
|---|---|---|
| Workers AI | **10,000 neurons/day**, resets **00:00 UTC** (6 PM Central) | Over the limit, calls **fail with an error**; they don't queue |
| Queues | **10,000 operations/day**; retention **24h, not configurable** | ~3 ops per delivered message (write + read + delete); each 64 KB = 1 op |

### Neuron costs (from the pricing page)
| Model | Cost | Afterplay use |
|---|---|---|
| `@cf/openai/whisper` | 41.14 neurons / audio min | Fallback (word timestamps only; cleanup rules handle its invented text) |
| `@cf/openai/whisper-large-v3-turbo` | 46.63 neurons / audio min | **Default transcription**, with `vad_filter: true`. Day 4 side-by-side on real chunks: correct segment start times with `no_speech_prob`, and no invented text on a silent chunk (v1 produced a 345-word loop). Billed on the full chunk length; VAD trimming doesn't lower the cost |
| `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | 26,668 in / 204,805 out per M tokens | Finding write-ups |
| `@cf/meta/llama-3.1-8b-instruct-fp8-fast` | 4,119 in / 34,868 out per M tokens | Fallback when the budget is low |

### Daily math
- **One finding write-up**: measured on Day 5 at ~1,000 input + ~150 output tokens, **~56–59 neurons on 70B** (4 real clusters), ~10 on 8B. A cluster with 8 quotes adds a few hundred input tokens; budget ~100 to be safe.
- **Whisper ceiling** (turbo): 10,000 ÷ 46.63 ≈ **214 min of audio/day** if nothing else runs; the 7,000 reserve stops it at ≈ **150 min**.
- **Demo day** (10 sessions × 6 min audio = 60 min ≈ 2,800 neurons on turbo, plus 10 findings × 2 attempts on 70B ≈ 2,000 worst case): **under 5,000 neurons, about half the daily allowance.**
- **Queues**: one message per session end + one per synthesis run (ids only, never events). Even 300 sessions/day ≈ 900 ops. Never one message per event or audio chunk.

### Budget rules (enforced in code)
1. `ai.ts` estimates cost before each call and records actual spend in `ai_usage` keyed by UTC day.
2. **Reserve:** stop Whisper at 7,000 neurons/day so ~3,000 stay for write-ups.
3. Over 8,500 for the day: switch write-ups to the 8B model. Over 9,500: set the job to `waiting_budget` with `next_run_at` = next 00:00 UTC.
4. **Never rely on Queues to hold waiting work.** Free-plan messages expire after 24h, so job state lives in the D1 `jobs` table. The queue message is only a wake-up. A cron trigger (every 15 min) re-enqueues `pending` and due `waiting_budget` jobs.
5. The dashboard's pipeline strip shows "Waiting for tomorrow's AI budget (resets 6 PM Central)" rather than an error.

### Other resources
| Resource | Demo scale | Comfortably free? |
|---|---|---|
| Worker requests | ~10 sessions × ~150 batches | Yes |
| D1 rows | ~10 sessions × ~2k rows | Yes |
| R2 storage | audio ~1 MB/min × ~60 min | Yes |

## 14. Seven-day plan

| Day | Goal | Done when |
|---|---|---|
| 1 | Godot demo level + addon v0 (positions, deaths, zones, idle) printing JSON locally | Playing the level logs events to the console |
| 2 | Worker + Hono + D1 schema + ingest endpoints; web build served from R2 | A browser session shows up in D1 |
| 3 | Web player page: consent, mic, MediaRecorder chunks → R2; session end → queue | Audio chunks in R2, session status `ended` |
| 4 | Pipeline stages 1–3 (Whisper, align, cluster) with unit tests | Clusters table populated from 3 real sessions |
| 5 | Stages 4–5 (LLM + validation) + findings API + decisions | Findings JSON passes Zod and citation checks |
| 6 | SvelteKit dashboard: map layers, feed, cards, key figures (server-side; DuckDB-WASM cut) | Dashboard matches the demo layout with live data |
| 7 | Run 10 sessions, evaluation numbers, README + GIF, deploy, polish | Public URL + metrics table in the README |

**Cut order if behind:** replay scrubber → DBSCAN (keep zone grouping) → DuckDB-WASM (compute figures server-side) → audio (keep text "what were you thinking?" prompts on quit and death).

## 15. Acceptance criteria

- [ ] A tester can play the demo from a link on a Windows laptop in Chrome with no install.
- [ ] Event loss < 1% in a 10-minute session (checked against the client-side counter).
- [ ] Transcript timestamps are within ±2s of the matching in-game moment (manual check on 3 clips).
- [ ] Synthesis finds ≥ 3 of the 4 planted friction points across 10 sessions.
- [ ] 100% of displayed citations resolve to real events or utterances.
- [ ] Afterplay never writes to the game project (the addon has no editor-write code).
- [ ] Dashboard is usable at 400px wide.
- [ ] Deployed on Cloudflare free tier; README includes architecture, metrics and a demo GIF.

## 16. Risks

| Risk | Mitigation |
|---|---|
| Godot web export quirks (audio, threads) | Threads off; use the host page's MediaRecorder rather than Godot's mic |
| Whisper quality on noisy mics | Show confidence; testers can type a comment when they die or quit |
| LLM states numbers that don't match the data | Stage 5 validation + template fallback |
| Too few real testers | Scripted "personas" replay inputs for load and pipeline tests, clearly labeled as synthetic and never mixed into evaluation numbers |
| Free-tier limits change | Keep providers behind one `ai.ts` interface; Gemini fallback |
| Neuron allowance runs out mid-pipeline (calls error rather than queue) | Budget guard + `waiting_budget` jobs resume after 00:00 UTC (§13) |
| Queue messages expire after 24h on the free plan | Job state in D1; cron re-enqueues; messages are disposable |

## 17. Interview talking points

- Why an *analyst* AI instead of a generator, given the GDC sentiment data.
- Evidence-first LLM design: structured inputs, cited outputs, validation, deterministic fallback.
- Edge-native, free-tier architecture: Workers, D1, R2, Queues, Workers AI.
- Measured results: recall/precision on planted friction, and citation validity.
