/**
 * Shared Zod schemas for Afterplay. Used by the API (request validation) and the
 * dashboard. SPEC.md §7 is the source of truth for the event shape.
 */
import { z } from 'zod';

/** Crockford base32 ULID body (26 chars, no I, L, O, U). */
const ULID_BODY = '[0-9A-HJKMNP-TV-Z]{26}';

const prefixedUlid = (prefix: string) =>
  z.string().regex(new RegExp(`^${prefix}_${ULID_BODY}$`), `expected ${prefix}_<ULID>`);

export const EventId = prefixedUlid('evt');
export const SessionId = prefixedUlid('ses');
export const PlaytestId = prefixedUlid('pt');
export const JobId = prefixedUlid('job');

export const EVENT_TYPES = [
  'session_start',
  'pos',
  'idle_start',
  'idle_end',
  'death',
  'respawn',
  'zone_enter',
  'zone_exit',
  'checkpoint',
  'level_start',
  'level_end',
  'quit',
  'custom',
] as const;

export const EventType = z.enum(EVENT_TYPES);
export type EventType = z.infer<typeof EventType>;

/** Max serialized size of `data`, in bytes (SPEC §7). */
export const MAX_EVENT_DATA_BYTES = 1024;

const utf8Length = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

export const EventData = z
  .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
  .refine((d) => utf8Length(d) <= MAX_EVENT_DATA_BYTES, {
    message: `data must serialize to at most ${MAX_EVENT_DATA_BYTES} bytes`,
  });
export type EventData = z.infer<typeof EventData>;

export const Event = z.object({
  /** ULID generated client-side by the Godot addon, prefixed `evt_`. */
  id: EventId,
  session_id: SessionId,
  /** Seconds since session start (float, monotonic clock). */
  t: z.number().nonnegative(),
  type: EventType,
  x: z.number().optional(),
  y: z.number().optional(),
  /** From the AfterplayZone the player is in. */
  zone_id: z.string().max(64).optional(),
  /** Scene-relative NodePath of that zone; becomes the "scene node" on finding cards. */
  node_path: z.string().max(256).optional(),
  data: EventData.optional(),
});
export type Event = z.infer<typeof Event>;

/** Server-side batch limits (SPEC §7). The addon sends at most 50 events per batch. */
export const MAX_BATCH_EVENTS = 200;
export const MAX_BATCH_BYTES = 64 * 1024;

// --- API bodies (SPEC §9) ----------------------------------------------------

/** Generic error body returned by every non-2xx API response. */
export const ErrorResponse = z.object({
  error: z.string(),
  /** Zod issue summaries on 400 invalid_body ("path: message"). */
  issues: z.array(z.string()).optional(),
  /** Present on 413 batch_too_large. */
  maxEvents: z.number().int().optional(),
  maxBytes: z.number().int().optional(),
});
export type ErrorResponse = z.infer<typeof ErrorResponse>;

/** POST /v1/playtests */
export const CreatePlaytestRequest = z.object({
  game: z.string().trim().min(1).max(100).optional(),
  build: z.string().trim().min(1).max(50).optional(),
  /** R2 key of the level screenshot; defaults to maps/{playtestId}.png. */
  levelMapKey: z.string().max(200).optional(),
});
export type CreatePlaytestRequest = z.infer<typeof CreatePlaytestRequest>;

export const CreatePlaytestResponse = z.object({
  playtestId: PlaytestId,
  /** Shown once. Only its SHA-256 hash is stored. */
  ownerToken: z.string(),
});
export type CreatePlaytestResponse = z.infer<typeof CreatePlaytestResponse>;

/** POST /v1/sessions */
export const CreateSessionRequest = z.object({
  playtestId: PlaytestId,
  /** Audio is off unless the tester opts in (SPEC §12). */
  consentAudio: z.boolean().default(false),
});
export type CreateSessionRequest = z.infer<typeof CreateSessionRequest>;

export const CreateSessionResponse = z.object({
  sessionId: SessionId,
  /** Bearer token scoped to this one session. Only its hash is stored. */
  uploadToken: z.string(),
  testerLabel: z.string().regex(/^T[1-9][0-9]*$/),
});
export type CreateSessionResponse = z.infer<typeof CreateSessionResponse>;

/**
 * POST /v1/sessions/:id/events. The addon's batch envelope; extra keys it sends
 * (playtest_id, session_id) are ignored, the session comes from the URL.
 */
export const EventBatchRequest = z.object({
  batch: z.number().int().nonnegative().optional(),
  sent_at: z.number().int().nonnegative().optional(),
  events: z.array(Event).min(1).max(MAX_BATCH_EVENTS),
});
export type EventBatchRequest = z.infer<typeof EventBatchRequest>;

export const EventBatchResponse = z.object({
  accepted: z.number().int().nonnegative(),
  /** Rows actually written; lower than accepted when a batch is re-sent. */
  inserted: z.object({
    events: z.number().int().nonnegative(),
    positions: z.number().int().nonnegative(),
  }),
});
export type EventBatchResponse = z.infer<typeof EventBatchResponse>;

/** POST /v1/sessions/:id/end */
export const EndSessionRequest = z.object({
  reason: z.string().max(64).optional(),
});
export type EndSessionRequest = z.infer<typeof EndSessionRequest>;

export const EndSessionResponse = z.object({
  sessionId: SessionId,
  status: z.literal('ended'),
  /** The pending per-session job; the same id on repeated calls. */
  jobId: JobId,
  /** true only on the call that created the job and sent its queue message. */
  enqueued: z.boolean(),
});
export type EndSessionResponse = z.infer<typeof EndSessionResponse>;

// --- Audio chunks (SPEC §5, §9, §12) -------------------------------------------

/** At most 120 chunks per session (SPEC §9): 60 minutes of think-aloud at 30 s each. */
export const MAX_AUDIO_CHUNKS = 120;
/** Upper bound for one ≤ 30 s WebM/Opus chunk. The player records ~24 kbps (~90 KB per chunk). */
export const MAX_AUDIO_CHUNK_BYTES = 512 * 1024;
/** Target chunk length; the recorder restarts after this many ms so each chunk is a standalone WebM. */
export const AUDIO_CHUNK_MS = 30_000;
/** Request header: the chunk's start time on the game's session clock (float seconds). */
export const AUDIO_CHUNK_START_HEADER = 'X-Afterplay-Chunk-Start';
/** Optional request header: the chunk's recorded length in seconds. */
export const AUDIO_CHUNK_DURATION_HEADER = 'X-Afterplay-Chunk-Duration';

/** R2 key for a chunk: audio/{sessionId}/{chunk}.webm (SPEC §8). */
export function audioChunkKey(sessionId: string, chunk: number): string {
  return `audio/${sessionId}/${chunk}.webm`;
}

/** `:chunk` path segment: 0..119 as a plain decimal (no signs, no leading zeros). */
export const AudioChunkIndex = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,3})$/, 'expected a chunk index')
  .transform(Number);

/** Session-clock seconds, as sent in the chunk headers. */
export const AudioSeconds = z
  .string()
  .regex(/^[0-9]{1,6}(\.[0-9]{1,6})?$/, 'expected seconds as a decimal')
  .transform(Number);

/** PUT /v1/sessions/:id/audio/:chunk */
export const AudioChunkResponse = z.object({
  chunk: z.number().int().nonnegative(),
  key: z.string(),
  /** false when this chunk was already stored (a retried upload); the first upload wins. */
  stored: z.boolean(),
});
export type AudioChunkResponse = z.infer<typeof AudioChunkResponse>;

// --- Synthesis (SPEC §9, §10 stage 3) -------------------------------------------

/** POST /v1/playtests/:id/synthesize (owner token, empty body) */
export const SynthesizeResponse = z.object({
  playtestId: PlaytestId,
  /** The unfinished synthesis job for this playtest; the same id until it finishes. */
  jobId: JobId,
  /** true only on the call that created the job and sent its queue message. */
  enqueued: z.boolean(),
  sessions: z.object({
    /** Sessions whose transcripts and alignment are done; synthesis clusters these. */
    processed: z.number().int().nonnegative(),
    /** Sessions still live, ended but not processed yet, or failed: left out of this run. */
    other: z.number().int().nonnegative(),
  }),
});
export type SynthesizeResponse = z.infer<typeof SynthesizeResponse>;

// --- Findings (SPEC §10 stages 4-5) ----------------------------------------------

export const FindingId = prefixedUlid('fnd');
export const ClusterId = prefixedUlid('cl');
export const UtteranceId = prefixedUlid('utt');

export const SEVERITIES = ['high', 'medium', 'low'] as const;
export const Severity = z.enum(SEVERITIES);
export type Severity = z.infer<typeof Severity>;

/** A citation: an event or utterance id from the finding's own cluster. */
export const CitationId = z.union([EventId, UtteranceId]);

/**
 * Stage 4 output (SPEC §10): what the LLM must return for one cluster. Parsed from the model's
 * text, then checked by stage 5 (citations, numbers, no content suggestions) before it is stored.
 */
export const FindingDraft = z.object({
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().min(1).max(600),
  possible_cause: z.string().trim().min(1).max(600),
  ask_next: z.string().trim().min(1).max(300),
  severity: Severity,
  citations: z.array(z.string()).min(1).max(30),
});
export type FindingDraft = z.infer<typeof FindingDraft>;

/** The designer's call on a finding (SPEC §2): Afterplay suggests, the designer decides. */
export const DECISIONS = ['accepted', 'rejected', 'by_design'] as const;
export const Decision = z.enum(DECISIONS);
export type Decision = z.infer<typeof Decision>;

/** PUT /v1/findings/:id/decision (owner token of the finding's playtest) */
export const DecisionRequest = z.object({
  decision: Decision,
  note: z.string().trim().max(1000).optional(),
});
export type DecisionRequest = z.infer<typeof DecisionRequest>;

export const FindingDecision = z.object({
  decision: Decision,
  note: z.string().nullable(),
  /** Unix ms */
  decidedAt: z.number().int(),
  /** The evidence changed since the decision: testers_affected is not what it was then. */
  stale: z.boolean(),
});
export type FindingDecision = z.infer<typeof FindingDecision>;

export const DecisionResponse = z.object({
  findingId: FindingId,
  findingKey: z.string(),
  decision: FindingDecision,
});
export type DecisionResponse = z.infer<typeof DecisionResponse>;

export const SignalCounts = z.object({
  idle: z.number().int().nonnegative(),
  death: z.number().int().nonnegative(),
  quit: z.number().int().nonnegative(),
  backtrack: z.number().int().nonnegative(),
});

/** One finding as the API returns it: the validated write-up, its cluster's stats and any decision. */
export const Finding = z.object({
  id: FindingId,
  playtestId: PlaytestId,
  clusterId: ClusterId,
  /** Stable across synthesis runs ('zone:<zone_id>' or 'hotspot:<x>,<y>'); decisions follow it. */
  findingKey: z.string().min(1),
  /** 0-based, highest impact first. */
  rank: z.number().int().nonnegative(),
  title: z.string(),
  summary: z.string(),
  possibleCause: z.string(),
  askNext: z.string(),
  severity: Severity,
  /** Every id is an event or utterance in this finding's cluster (stage 5 drops any other). */
  citations: z.array(CitationId).min(1),
  cluster: z.object({
    kind: z.enum(['zone', 'hotspot']),
    zoneId: z.string().nullable(),
    /** NodePath of the zone, shown as the "scene node" on the card. */
    sceneNode: z.string().nullable(),
    cx: z.number().nullable(),
    cy: z.number().nullable(),
    testersAffected: z.number().int().nonnegative(),
    sessionsTotal: z.number().int().nonnegative(),
    secondsLost: z.number().nonnegative(),
    impact: z.number().nonnegative(),
    signals: SignalCounts,
  }),
  /** The model last called for this finding (also when the template text was used). */
  model: z.string(),
  /** The prompt sent, e.g. 'writeup.v1'. */
  promptVersion: z.string(),
  /** true: validation failed twice (or the fallback model was gone), so the text is the stats template. */
  usedTemplate: z.boolean(),
  /** Unix ms */
  createdAt: z.number().int(),
  decision: FindingDecision.nullable(),
});
export type Finding = z.infer<typeof Finding>;

export const SYNTHESIS_STATUSES = ['pending', 'running', 'waiting_budget', 'done', 'failed'] as const;

/** GET /v1/playtests/:id/findings (owner token) */
export const FindingsResponse = z.object({
  playtestId: PlaytestId,
  /** The latest synthesis job, for the dashboard's pipeline strip; null if none ran yet. */
  synthesis: z
    .object({
      jobId: JobId,
      status: z.enum(SYNTHESIS_STATUSES),
      stage: z.string(),
      /** Unix ms; when a 'pending' or 'waiting_budget' job runs next (budget waits resume at 00:00 UTC). Else null. */
      nextRunAt: z.number().int().nullable(),
    })
    .nullable(),
  /** The last finished run's findings, highest impact first. */
  findings: z.array(Finding),
});
export type FindingsResponse = z.infer<typeof FindingsResponse>;

// --- Dashboard (SPEC §11) ------------------------------------------------------------

export const TesterLabel = z.string().regex(/^T[1-9][0-9]*$/);

/** A rectangle in game world units (Godot 2D: x right, y down). */
export const WorldRect = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number().nonnegative(),
  h: z.number().nonnegative(),
});
export type WorldRect = z.infer<typeof WorldRect>;

/**
 * maps/{playtestId}.json in R2, written by godot/addons/afterplay/tools/capture_map.gd next to
 * maps/{playtestId}.png and uploaded with `pnpm upload-map`. `world` is the area the image shows.
 */
export const MapManifest = z.object({
  version: z.literal(1),
  scene: z.string().max(256).optional(),
  world: WorldRect.refine((r) => r.w > 0 && r.h > 0, 'world must have an area'),
  image: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }),
  zones: z
    .array(
      WorldRect.extend({
        zone_id: z.string().min(1).max(64),
        display_name: z.string().max(100).default(''),
        node_path: z.string().max(256).optional(),
      }),
    )
    .max(200),
});
export type MapManifest = z.infer<typeof MapManifest>;

export const MapZone = z.object({
  zoneId: z.string(),
  /** Designer's display name, or the zone id when it has none. */
  name: z.string(),
  sceneNode: z.string().nullable(),
  rect: WorldRect,
  /** manifest: the AfterplayZone's real shape. observed: the extent of tester positions in it (approximate). */
  source: z.enum(['manifest', 'observed']),
});
export type MapZone = z.infer<typeof MapZone>;

export const SESSION_STATUSES = ['live', 'ended', 'processed', 'failed'] as const;
export const JOB_STATUSES = SYNTHESIS_STATUSES;
export const JobStatus = z.enum(JOB_STATUSES);
export type JobStatus = z.infer<typeof JobStatus>;

/** How one session ended: reached the level end, quit, or neither (still playing, closed the tab). */
export const SessionResult = z.enum(['finished', 'quit', 'unfinished']);
export type SessionResult = z.infer<typeof SessionResult>;

export const DashboardSession = z.object({
  label: TesterLabel,
  status: z.enum(SESSION_STATUSES),
  consentAudio: z.boolean(),
  /** Unix ms */
  startedAt: z.number().int().nullable(),
  endedAt: z.number().int().nullable(),
  result: SessionResult,
  /** Session-clock seconds at the level end (finished only). */
  finishSec: z.number().nonnegative().nullable(),
  deaths: z.number().int().nonnegative(),
  /** Idle stretches of at least IDLE_MIN_SEC, the pipeline's idle friction signal. */
  stuckSec: z.number().nonnegative(),
  /** The per-session pipeline job (transcribe, align); null before the session ended. */
  job: z.object({ stage: z.string(), status: JobStatus, nextRunAt: z.number().int().nullable() }).nullable(),
});
export type DashboardSession = z.infer<typeof DashboardSession>;

/** Key figures (SPEC §11), computed in the API (SPEC §14 cut order: no DuckDB-WASM). */
export const KeyFigures = z.object({
  sessions: z.number().int().nonnegative(),
  finished: z.number().int().nonnegative(),
  quit: z.number().int().nonnegative(),
  deaths: z.number().int().nonnegative(),
  /** null when nobody finished. */
  medianFinishSec: z.number().nonnegative().nullable(),
  secondsStuck: z.number().nonnegative(),
});
export type KeyFigures = z.infer<typeof KeyFigures>;

/** GET /v1/playtests/:id/dashboard (owner token) */
export const DashboardResponse = z.object({
  playtest: z.object({
    id: PlaytestId,
    game: z.string().nullable(),
    build: z.string().nullable(),
    /** Unix ms */
    createdAt: z.number().int().nullable(),
  }),
  sessions: z.array(DashboardSession),
  figures: KeyFigures,
  map: z.object({
    /** The world area to draw; null when there is neither a manifest nor any position. */
    world: WorldRect.nullable(),
    /** GET /v1/playtests/:id/map.png serves it (owner token); null when R2 has no image. */
    image: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).nullable(),
    zones: z.array(MapZone),
  }),
});
export type DashboardResponse = z.infer<typeof DashboardResponse>;

export const TimelineEvent = z.object({
  id: EventId,
  t: z.number(),
  type: EventType,
  x: z.number().nullable(),
  y: z.number().nullable(),
  zoneId: z.string().nullable(),
  nodePath: z.string().nullable(),
  data: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).nullable(),
});
export type TimelineEvent = z.infer<typeof TimelineEvent>;

export const TimelineUtterance = z.object({
  id: UtteranceId,
  tStart: z.number(),
  tEnd: z.number(),
  text: z.string(),
  zoneId: z.string().nullable(),
});
export type TimelineUtterance = z.infer<typeof TimelineUtterance>;

/** GET /v1/playtests/:id/timeline (owner token): what each tester did and said. Labels only. */
export const TimelineResponse = z.object({
  sessions: z.array(
    z.object({
      label: TesterLabel,
      /** Every event but 'pos', by t. */
      events: z.array(TimelineEvent),
      /** Position samples [t, x, y], by t. */
      positions: z.array(z.tuple([z.number(), z.number(), z.number()])),
      utterances: z.array(TimelineUtterance),
    }),
  ),
});
export type TimelineResponse = z.infer<typeof TimelineResponse>;

// --- Queue (SPEC §13 rule 4) ---------------------------------------------------

/** The only thing a queue message carries: a pointer to the durable row in `jobs`. */
export const JobMessage = z.object({ jobId: JobId });
export type JobMessage = z.infer<typeof JobMessage>;

// --- Player page <-> game iframe (postMessage) ---------------------------------

/** Parent page -> game iframe: the session the page created. Sent with an exact targetOrigin. */
export const HostSessionMessage = z.object({
  type: z.literal('afterplay:session'),
  sessionId: SessionId,
  uploadToken: z.string().min(16).max(256),
  testerLabel: z.string(),
});
export type HostSessionMessage = z.infer<typeof HostSessionMessage>;

/** Game iframe -> parent page. `hello`: the bridge is listening. `ended`: the game ended the session. */
export const GameMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('afterplay:hello') }),
  z.object({ type: z.literal('afterplay:ended'), reason: z.string().max(64) }),
]);
export type GameMessage = z.infer<typeof GameMessage>;
