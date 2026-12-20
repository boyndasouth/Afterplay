/** Direct D1 seeding for pipeline tests (kept apart from helpers.ts, which the fixtures import). */
import { env } from 'cloudflare:workers';
import type { EventRow } from '../src/pipeline/signals';
import { SESSIONS, buildEmberHollow } from './fixtures/ember-hollow';
import { fixtureId } from './helpers';

/** Inserts pipeline event rows directly (bypassing ingest), e.g. from the Ember Hollow fixture. */
export async function insertEvents(events: EventRow[]): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO events (id, session_id, t, type, x, y, zone_id, data)
     SELECT json_extract(j.value, '$.id'), json_extract(j.value, '$.session_id'), json_extract(j.value, '$.t'),
            json_extract(j.value, '$.type'), json_extract(j.value, '$.x'), json_extract(j.value, '$.y'),
            json_extract(j.value, '$.zone_id'), json_extract(j.value, '$.data')
     FROM json_each(?1) AS j`,
  )
    .bind(JSON.stringify(events))
    .run();
}

/**
 * The 4 Ember Hollow fixture sessions (T1-T4, 'processed') in `playtestId`, with their events and
 * one think-aloud line aligned to T2's idle at the locked gate. 6 clusters.
 */
export async function seedEmberHollow(playtestId: string) {
  const fx = buildEmberHollow();
  // The fixture's session ids are fixed and storage is shared within a test file: take them over.
  const ids = JSON.stringify(Object.values(SESSIONS));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM events WHERE session_id IN (SELECT value FROM json_each(?1))').bind(ids),
    env.DB.prepare('DELETE FROM utterances WHERE session_id IN (SELECT value FROM json_each(?1))').bind(ids),
    env.DB.prepare('DELETE FROM positions WHERE session_id IN (SELECT value FROM json_each(?1))').bind(ids),
    env.DB.prepare('DELETE FROM sessions WHERE id IN (SELECT value FROM json_each(?1))').bind(ids),
  ]);
  for (const label of ['T1', 'T2', 'T3', 'T4'] as const) {
    await env.DB.prepare(
      `INSERT INTO sessions (id, playtest_id, tester_label, consent_audio, started_at, status) VALUES (?1, ?2, ?3, 1, 0, 'processed')`,
    )
      .bind(SESSIONS[label], playtestId, label)
      .run();
  }
  await insertEvents(fx.all.flatMap((s) => s.events));
  const quote = fixtureId('evt', 80_001).replace('evt_', 'utt_');
  await env.DB.prepare(
    `INSERT INTO utterances (id, session_id, t_start, t_end, text, audio_key, friction_event_id, zone_id)
     VALUES (?1, ?2, 110, 112, 'where is the key', 'k', ?3, 'locked_gate')`,
  )
    .bind(quote, SESSIONS.T2, fx.t2.ids.get('t2_gate_idle_start'))
    .run();
  return { fx, quote };
}
