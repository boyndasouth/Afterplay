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
});
export type EndSessionResponse = z.infer<typeof EndSessionResponse>;
