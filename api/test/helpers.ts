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

export async function createSession(playtestId: string, consentAudio = false): Promise<CreateSessionResponse> {
  const res = await postJson('/v1/sessions', { playtestId, consentAudio });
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

/** A tiny stand-in for a WebM chunk: the EBML magic plus filler. The API stores bytes as-is. */
export function fakeWebm(bytes = 2048, fill = 1): Uint8Array {
  const out = new Uint8Array(bytes).fill(fill);
  out.set([0x1a, 0x45, 0xdf, 0xa3]);
  return out;
}

export function putAudio(
  sessionId: string,
  chunk: number | string,
  token: string | undefined,
  body: Uint8Array = fakeWebm(),
  headers: Record<string, string> = {},
): Promise<Response> {
  const h: Record<string, string> = {
    'Content-Type': 'audio/webm;codecs=opus',
    'X-Afterplay-Chunk-Start': '12.5',
    ...headers,
  };
  if (token) h['Authorization'] = `Bearer ${token}`;
  return api(`/v1/sessions/${sessionId}/audio/${chunk}`, { method: 'PUT', headers: h, body });
}

