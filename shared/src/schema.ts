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
