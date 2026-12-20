/**
 * Dashboard API calls. Every response is parsed with the shared Zod schema before use. Errors
 * carry the HTTP status only: never the token, never a response body.
 */
import {
  DashboardResponse,
  DecisionResponse,
  FindingsResponse,
  TimelineResponse,
  type DecisionRequest,
} from '@afterplay/shared';
import type { z } from 'zod';
import { API_BASE } from '../config.ts';
import { authHeaders } from './token.ts';

/** status 0: no answer (offline, CORS). 502: the answer did not match the schema. */
export class DashboardApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function send(path: string, token: string, init: RequestInit = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers: { ...authHeaders(token), ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    throw new DashboardApiError(0, 'The API did not answer.');
  }
  if (!res.ok) throw new DashboardApiError(res.status, `The API answered ${res.status}.`);
  return res;
}

async function getParsed<S extends z.ZodType>(path: string, token: string, schema: S, init?: RequestInit): Promise<z.infer<S>> {
  const res = await send(path, token, init);
  const parsed = schema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw new DashboardApiError(502, `Unexpected response from ${path.split('/').pop() ?? 'the API'}.`);
  return parsed.data;
}

export const getFindings = (playtestId: string, token: string) =>
  getParsed(`/v1/playtests/${playtestId}/findings`, token, FindingsResponse);

export const getDashboard = (playtestId: string, token: string) =>
  getParsed(`/v1/playtests/${playtestId}/dashboard`, token, DashboardResponse);

export const getTimeline = (playtestId: string, token: string) =>
  getParsed(`/v1/playtests/${playtestId}/timeline`, token, TimelineResponse);

/** The only write the dashboard makes. */
export const putDecision = (findingId: string, token: string, body: DecisionRequest) =>
  getParsed(`/v1/findings/${findingId}/decision`, token, DecisionResponse, { method: 'PUT', body: JSON.stringify(body) });

/** The level screenshot as an object URL (an <img> can't send the Bearer header), or null. */
export async function getMapImageUrl(playtestId: string, token: string): Promise<string | null> {
  try {
    const res = await send(`/v1/playtests/${playtestId}/map.png`, token);
    const blob = await res.blob();
    return blob.type === 'image/png' ? URL.createObjectURL(blob) : null;
  } catch {
    return null;
  }
}
