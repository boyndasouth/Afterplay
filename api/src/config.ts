/** Tunable constants for the API and the analysis pipeline (SPEC §10, §13). */

/** Events POST token bucket per session: average 1 request/s with a small burst for unload flushes. */
export const EVENTS_RATE_CAPACITY = 5;
export const EVENTS_RATE_REFILL_PER_SEC = 1;

/** Cache lifetime for build assets other than index.html (seconds). Re-uploads show up within this window. */
export const BUILD_ASSET_MAX_AGE = 300;

// --- Workers AI models and neuron costs (pricing page, checked 2026-12-19) ----------------------

export const WHISPER_MODEL = '@cf/openai/whisper';
export const WHISPER_TURBO_MODEL = '@cf/openai/whisper-large-v3-turbo';
export type TranscribeModel = typeof WHISPER_MODEL | typeof WHISPER_TURBO_MODEL;

/**
 * Transcription model. Turbo won the Day 4 side-by-side on real chunks: correct segment start
 * times and no invented text on silence (fixtures in test/fixtures/whisper/). Switch to
 * WHISPER_MODEL to save ~12% neurons; the cleanup rules below handle its output too.
 */
export const TRANSCRIBE_MODEL: TranscribeModel = WHISPER_TURBO_MODEL;
/** Turbo only: skip silence with voice activity detection before decoding. */
export const TRANSCRIBE_VAD_FILTER = true;
/**
 * Turbo only: game words passed as Whisper's initial_prompt so think-aloud lines spell them
 * right (Day 4 heard "the green meat also jumped up"). Keep it to words players actually say.
 */
export const TRANSCRIBE_VOCABULARY: readonly string[] = ['jump', 'jumped', 'spikes', 'bridge', 'key', 'gate', 'ledge', 'door'];
export const TRANSCRIBE_INITIAL_PROMPT = `${TRANSCRIBE_VOCABULARY.join(', ')}.`;

/** Neurons per audio minute. */
export const NEURONS_PER_AUDIO_MIN: Record<TranscribeModel, number> = {
  [WHISPER_MODEL]: 41.14,
  [WHISPER_TURBO_MODEL]: 46.63,
};

/** LLM write-up models and their neurons per million tokens (pricing page, checked 2026-12-20). */
export const LLM_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
/**
 * Low-budget fallback. On 2026-12-20 it still answered (and accepted response_format), but its
 * docs page was gone (404) and it was missing from the JSON mode list and `wrangler ai models`.
 * If the model is removed, writeFinding() throws ModelUnavailableError and the write-up stage
 * uses the stats template instead of failing the job. Replacement to price and test later:
 * @cf/meta/llama-4-scout-17b-16e-instruct (in the catalog, supports JSON mode).
 */
export const LLM_FALLBACK_MODEL = '@cf/meta/llama-3.1-8b-instruct-fp8-fast';
export const LLM_NEURONS_PER_M: Record<string, { input: number; output: number }> = {
  [LLM_MODEL]: { input: 26_668, output: 204_805 },
  [LLM_FALLBACK_MODEL]: { input: 4_119, output: 34_868 },
};

/**
 * Models sent Workers AI JSON mode (response_format: json_schema). The 70B is on the JSON mode
 * docs list; the 8B fp8-fast is not, but accepted response_format on 2026-12-20. Stage 5
 * validates the reply either way.
 */
export const LLM_JSON_MODE: Record<string, boolean> = {
  [LLM_MODEL]: true,
  [LLM_FALLBACK_MODEL]: true,
};

// --- Stage 4: write-up --------------------------------------------------------------------------

/** Most clusters written up per synthesis run, highest impact first. */
export const MAX_FINDINGS_PER_RUN = 10;
/**
 * Write-ups per queue invocation. Each is up to 2 LLM calls and ~4 D1 queries; the free plan
 * allows 50 subrequests per invocation, and the job saves its cursor after every finding.
 */
export const WRITEUPS_PER_INVOCATION = 3;
/** Evidence sent to the LLM for one cluster (SPEC §10: at most 8 utterances). */
export const MAX_EVIDENCE_EVENTS = 24;
export const MAX_EVIDENCE_QUOTES = 8;
export const MAX_QUOTE_CHARS = 300;
/** Output cap for one write-up; the SPEC §13 math assumes ~400 output tokens. */
export const WRITEUP_MAX_TOKENS = 600;
/** Low temperature: the write-up should restate evidence, not get creative. */
export const WRITEUP_TEMPERATURE = 0.2;
/** Rough tokens-per-character for the pre-call estimate (English text and JSON ids). */
export const CHARS_PER_TOKEN_ESTIMATE = 3;

// --- Daily budget guard (SPEC §13 "Budget rules") -------------------------------------------------

/** Free allocation; resets 00:00 UTC. */
export const DAILY_NEURON_ALLOWANCE = 10_000;
/** No transcription once today's spend plus the call's estimate would pass this. */
export const WHISPER_STOP_NEURONS = 7_000;
/** Write-ups switch to LLM_FALLBACK_MODEL above this. */
export const LLM_FALLBACK_NEURONS = 8_500;
/** No AI call at all above this: the job waits for the next 00:00 UTC. */
export const HARD_STOP_NEURONS = 9_500;

/** Opus at the player's ~24 kbps: used to estimate a chunk's length when R2 has no duration. */
export const AUDIO_BYTES_PER_SEC_ESTIMATE = 3_000;
/** Longest chunk the player records (30 s) plus slack; caps the estimate. */
export const AUDIO_CHUNK_MAX_SEC = 32;

// --- Stage 1: transcript cleanup --------------------------------------------------------------

/** Turbo segments with a higher no-speech probability are dropped. */
export const MAX_NO_SPEECH_PROB = 0.6;
/** Turbo segments with a higher gzip compression ratio are repetition loops (Whisper's own default). */
export const MAX_COMPRESSION_RATIO = 2.4;
/** whisper (v1) words: a pause longer than this starts a new segment. */
export const SEGMENT_GAP_SEC = 0.8;
/**
 * whisper (v1) words: a word "longer" than this absorbed the silence before it (seen on real
 * output: "Oh," from 0 to 19.72 s). Its start is moved to end - WORD_START_FALLBACK_SEC.
 */
export const MAX_WORD_SEC = 1.5;
export const WORD_START_FALLBACK_SEC = 0.5;
/** A segment whose words are mostly zero-length (at least this many, and this share) is invented. */
export const ZERO_LENGTH_WORDS_MIN = 3;
export const ZERO_LENGTH_WORDS_SHARE = 0.5;
/** A phrase of 3+ words repeated this many times in a row is a decoding loop. */
export const REPEATED_PHRASE_MAX = 4;
/** Text Whisper invents on silence (lowercase, punctuation-free substring match). */
export const STOCK_PHRASES: readonly string[] = [
  'thanks for watching',
  'thank you for watching',
  'see you in the next video',
  'see you next time',
  'like and subscribe',
  'please subscribe',
  'subtitles by',
  'transcribed by',
  'amara org',
];

/**
 * Whole segments Whisper turbo invents on silence even with VAD (seen on Day 3 mic-test chunks).
 * Matched against the entire segment only, so "thank you for the key" is kept.
 */
export const SILENCE_SEGMENTS: readonly string[] = ['thank you', 'thanks', 'to be continued', 'you', 'bye'];

// --- Per-session job ------------------------------------------------------------------------

/** Audio counts as settled when nothing arrived for this long after /end or the last chunk. */
export const AUDIO_SETTLE_MS = 20_000;
/** Chunks transcribed per queue invocation (free plan: 50 subrequests and 50 D1 queries each). */
export const CHUNKS_PER_INVOCATION = 6;
/** A job is marked failed after this many failed attempts, with the error saved on the row. */
export const JOB_MAX_ATTEMPTS = 3;
/** Retry delay after attempt n is RETRY_BASE_DELAY_SEC × 2^(n-1). */
export const RETRY_BASE_DELAY_SEC = 30;
/** A 'running' job not updated for this long is treated as a crashed attempt by the cron. */
export const STALE_RUNNING_MS = 20 * 60_000;
/** Most jobs the cron re-enqueues per run (one sendBatch call; 100 messages max). */
export const CRON_MAX_JOBS = 50;

// --- Stage 2: align ---------------------------------------------------------------------------

/** An utterance links to the nearest friction signal within this many seconds. */
export const ALIGN_WINDOW_SEC = 6;

// --- Stage 3: friction signals, grouping, score -----------------------------------------------

/** Idle stretches shorter than this are not friction. */
export const IDLE_MIN_SEC = 10;
/** Seconds lost charged per death. */
export const DEATH_PENALTY_SEC = 8;
/** Re-entering a zone sooner than this after leaving it is boundary jitter, not a backtrack. */
export const BACKTRACK_MIN_SEC = 3;
/** Zone exits this soon after a respawn are the teleport, not the player walking out. */
export const RESPAWN_EXIT_GRACE_SEC = 1;
/** DBSCAN over unzoned idle and death points, in game pixels. */
export const DBSCAN_EPS_PX = 48;
export const DBSCAN_MIN_PTS = 3;
/** A DBSCAN cluster is kept only if its points come from at least this many testers. */
export const DBSCAN_MIN_TESTERS = 2;
