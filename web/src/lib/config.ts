/** Where the API Worker lives. The game build is served by the same Worker at /play/:id/. */
const configured: unknown = import.meta.env.VITE_AFTERPLAY_API;

export const API_BASE = (typeof configured === 'string' && configured ? configured : 'http://127.0.0.1:8787').replace(
  /\/+$/,
  '',
);
export const API_ORIGIN = new URL(API_BASE).origin;

/** Speech-friendly Opus bitrate: ~90 KB per 30 s chunk, so a cut-short final chunk usually fits a 64 KB keepalive. */
export const AUDIO_BITS_PER_SECOND = 24_000;
/** MediaRecorder hands over data this often inside a chunk, so a closing tab loses at most ~1 s. */
export const RECORDER_TIMESLICE_MS = 1_000;
