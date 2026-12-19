import {
  AUDIO_CHUNK_DURATION_HEADER,
  AUDIO_CHUNK_START_HEADER,
  CreateSessionResponse,
  type CreateSessionRequest,
} from '@afterplay/shared';
import { API_BASE } from './config';

/** 0 means the request never got an answer (offline, CORS, aborted). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Same rule as the addon (afterplay_transport.gd): these are worth retrying, other 4xx are not. */
export function isRetryable(status: number): boolean {
  return status === 0 || status === 408 || status === 425 || status === 429 || status >= 500;
}

export async function createSession(body: CreateSessionRequest): Promise<CreateSessionResponse> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/v1/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'omit',
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(0, 'network error');
  }
  if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
  const parsed = CreateSessionResponse.safeParse(await res.json());
  if (!parsed.success) throw new ApiError(502, 'unexpected session response');
  return parsed.data;
}

/** Returns the HTTP status, or 0 on a network error. */
export async function endSession(sessionId: string, token: string, reason: string, keepalive = false): Promise<number> {
  try {
    const res = await fetch(`${API_BASE}/v1/sessions/${sessionId}/end`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ reason }),
      keepalive,
      credentials: 'omit',
      cache: 'no-store',
    });
    return res.status;
  } catch {
    return 0;
  }
}

export type AudioChunk = {
  index: number;
  /** Session-clock seconds when MediaRecorder started this chunk. */
  tStart: number;
  duration: number;
  blob: Blob;
};

/** Returns the HTTP status, or 0 on a network error. */
export async function putAudioChunk(
  sessionId: string,
  token: string,
  chunk: AudioChunk,
  keepalive = false,
): Promise<number> {
  const type = chunk.blob.type.startsWith('audio/webm') ? chunk.blob.type : 'audio/webm;codecs=opus';
  try {
    const res = await fetch(`${API_BASE}/v1/sessions/${sessionId}/audio/${chunk.index}`, {
      method: 'PUT',
      headers: {
        'Content-Type': type,
        Authorization: `Bearer ${token}`,
        [AUDIO_CHUNK_START_HEADER]: chunk.tStart.toFixed(3),
        [AUDIO_CHUNK_DURATION_HEADER]: Math.max(0, chunk.duration).toFixed(3),
      },
      body: chunk.blob,
      keepalive,
      credentials: 'omit',
      cache: 'no-store',
    });
    return res.status;
  } catch {
    return 0;
  }
}
