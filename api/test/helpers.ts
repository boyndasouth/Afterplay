import { exports } from 'cloudflare:workers';
import type { CreatePlaytestResponse, CreateSessionResponse, Event } from '@afterplay/shared';

const BASE = 'http://afterplay.test';
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function api(path: string, init: RequestInit = {}): Promise<Response> {
  return exports.default.fetch(new Request(BASE + path, init));
}

export function postJson(path: string, body: unknown, token?: string): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return api(path, { method: 'POST', headers, body: JSON.stringify(body) });
}

export async function createPlaytest(): Promise<CreatePlaytestResponse> {
  const res = await postJson('/v1/playtests', { game: 'Ember Hollow', build: 'test' });
  if (res.status !== 201) throw new Error(`createPlaytest: ${res.status}`);
  return res.json<CreatePlaytestResponse>();
}

export async function createSession(playtestId: string): Promise<CreateSessionResponse> {
  const res = await postJson('/v1/sessions', { playtestId, consentAudio: false });
  if (res.status !== 201) throw new Error(`createSession: ${res.status}`);
  return res.json<CreateSessionResponse>();
}

/** Deterministic, schema-valid prefixed ULID for fixtures. */
export function fixtureId(prefix: 'evt' | 'ses', n: number): string {
  let body = '';
  let v = n;
  for (let i = 0; i < 26; i++) {
    body = CROCKFORD.charAt(v % 32) + body;
    v = Math.floor(v / 32);
  }
  return `${prefix}_${body}`;
}

let counter = 1;

/** A fresh event for `sessionId`; ids never repeat within a test file. */
export function makeEvent(sessionId: string, type: Event['type'], extra: Partial<Event> = {}): Event {
  const n = counter++;
  return { id: fixtureId('evt', n), session_id: sessionId, t: n / 2, type, x: n, y: -n, ...extra };
}

export function postEvents(sessionId: string, token: string | undefined, events: Event[]): Promise<Response> {
  return postJson(`/v1/sessions/${sessionId}/events`, { batch: 1, events }, token);
}
