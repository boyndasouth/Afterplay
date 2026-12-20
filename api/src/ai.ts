/**
 * The ONLY module that calls an AI model (CLAUDE.md). Pipeline code calls `transcribe()` here and
 * never touches `env.AI`, so the provider stays swappable: anything implementing `AIProvider`
 * (Workers AI today, Gemini later) can be passed in.
 *
 * Budget guard (SPEC §13): before every call the cost is estimated and checked against today's
 * spend in `ai_usage` (UTC day); after it, the actual spend is recorded. Over a threshold the call
 * is not made and `BudgetExceededError` tells the job to wait for the next 00:00 UTC.
 */
import { z } from 'zod';
import {
  AUDIO_BYTES_PER_SEC_ESTIMATE,
  AUDIO_CHUNK_MAX_SEC,
  CHARS_PER_TOKEN_ESTIMATE,
  HARD_STOP_NEURONS,
  LLM_FALLBACK_MODEL,
  LLM_FALLBACK_NEURONS,
  LLM_JSON_MODE,
  LLM_MODEL,
  LLM_NEURONS_PER_M,
  NEURONS_PER_AUDIO_MIN,
  TRANSCRIBE_INITIAL_PROMPT,
  TRANSCRIBE_MODEL,
  TRANSCRIBE_VAD_FILTER,
  WHISPER_STOP_NEURONS,
  WRITEUP_MAX_TOKENS,
  WRITEUP_TEMPERATURE,
  WHISPER_TURBO_MODEL,
  type TranscribeModel,
} from './config';
import { hallucinationOnset, segmentsFromWords } from './pipeline/cleanup';

// --- Provider-neutral shapes ------------------------------------------------------------------

export type TranscriptWord = { word: string; start: number; end: number };

/** One stretch of speech, times in seconds from the start of the chunk. */
export type TranscriptSegment = {
  start: number;
  end: number;
  text: string;
  words: TranscriptWord[];
  /** Provider's probability that the segment is not speech, when it reports one. */
  noSpeechProb?: number;
  /** gzip compression ratio of the text, when reported (high = repetition loop). */
  compressionRatio?: number;
};

export type ProviderTranscript = {
  segments: TranscriptSegment[];
  /** Audio length the provider measured, if it reports it. */
  durationSec: number | null;
  /** Neurons the provider says the call used, if it reports them. */
  neurons: number | null;
  /** whisper (v1): the invented tail cut off by hallucinationOnset(), for the log. */
  discardedTail?: string;
};

export type TranscribeRequest = {
  model: TranscribeModel;
  audio: Uint8Array;
  vadFilter: boolean;
  /** Spelling hint for game words (turbo only; v1 has no such input). */
  initialPrompt: string | null;
};

export type GenerateRequest = {
  model: string;
  system: string;
  user: string;
  /** JSON Schema for constrained output, sent only to models with JSON mode; null for free text. */
  jsonSchema: Readonly<Record<string, unknown>> | null;
  maxTokens: number;
  temperature: number;
};

export type TokenUsage = { promptTokens: number; completionTokens: number };

export type ProviderCompletion = {
  /** The model's reply as text (JSON mode objects are re-serialized). */
  text: string;
  /** Token counts, when the provider reports them. */
  usage: TokenUsage | null;
};

/** What a model provider must implement. Gemini (SPEC §16) would be a second implementation. */
export interface AIProvider {
  readonly name: string;
  transcribe(req: TranscribeRequest): Promise<ProviderTranscript>;
  generate(req: GenerateRequest): Promise<ProviderCompletion>;
}

// --- Errors -------------------------------------------------------------------------------------

/** The daily budget does not allow this call. The job should wait until `resumeAt` (Unix ms). */
export class BudgetExceededError extends Error {
  constructor(
    readonly resumeAt: number,
    readonly spent: number,
    readonly limit: number,
  ) {
    super(`AI budget: ${Math.round(spent)} neurons spent today, limit ${limit}; resumes ${new Date(resumeAt).toISOString()}`);
    this.name = 'BudgetExceededError';
  }
}

/** Workers AI over capacity (3040) or a network blip: worth retrying later. */
export class TransientAIError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TransientAIError';
  }
}

/**
 * Workers AI could not decode the audio (3030 "Failed to decode audio file"). Permanent for that
 * chunk: retrying the same bytes never helps, so the session job skips the chunk instead.
 */
export class AudioDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AudioDecodeError';
  }
}

/** The model id is not (or no longer) in the Workers AI catalog: "5007: No such model … or task". */
export class ModelUnavailableError extends Error {
  /** The model that was called, when known (writeFinding sets it). */
  model: string | null = null;
  constructor(message: string) {
    super(message);
    this.name = 'ModelUnavailableError';
  }
}

/** Maps a provider error to ours. Workers AI errors read like "3040: Capacity temporarily exceeded". */
export function classifyAIError(err: unknown, now: number): Error {
  const message = err instanceof Error ? err.message : String(err);
  if (/\b4006\b|daily free allocation/i.test(message)) {
    // The platform itself says the allowance is gone: same handling as our own guard.
    return new BudgetExceededError(nextUtcMidnight(now), Number.NaN, HARD_STOP_NEURONS);
  }
  if (/\b3030\b|failed to decode audio/i.test(message)) return new AudioDecodeError(message);
  if (/\b5007\b|no such model/i.test(message)) return new ModelUnavailableError(message);
  if (/\b3040\b|capacity|temporar|timed? ?out|network|connection|\b5\d\d\b/i.test(message)) {
    return new TransientAIError(message);
  }
  return err instanceof Error ? err : new Error(message);
}

// --- UTC day helpers ---------------------------------------------------------------------------

/** YYYY-MM-DD of `ms` in UTC: the `ai_usage.day` key. */
export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The next 00:00 UTC strictly after `ms`, when the free allocation resets. */
export function nextUtcMidnight(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

// --- Budget rules (pure) ----------------------------------------------------------------------

export type CallKind = 'transcribe' | 'writeup';

export type BudgetDecision = { ok: true } | { ok: false; limit: number };

/**
 * SPEC §13 rules 2-3. A call is allowed only if today's spend plus its estimate stays within the
 * limit for its kind: 7,000 for Whisper (so ~3,000 stay for write-ups), 9,500 for anything.
 */
export function budgetDecision(kind: CallKind, spent: number, estimate: number): BudgetDecision {
  const after = spent + estimate;
  if (after > HARD_STOP_NEURONS) return { ok: false, limit: HARD_STOP_NEURONS };
  if (kind === 'transcribe' && after > WHISPER_STOP_NEURONS) return { ok: false, limit: WHISPER_STOP_NEURONS };
  return { ok: true };
}

/** SPEC §13 rule 3: write-ups use the fallback model once today's spend is over 8,500. */
export function pickLlmModel(spent: number): string {
  return spent > LLM_FALLBACK_NEURONS ? LLM_FALLBACK_MODEL : LLM_MODEL;
}

/** Neurons for `durationSec` of audio on `model`. */
export function transcribeCost(model: TranscribeModel, durationSec: number): number {
  return (NEURONS_PER_AUDIO_MIN[model] * Math.max(0, durationSec)) / 60;
}

/** Neurons for a completion on `model` (per-million-token prices in config.ts). */
export function llmCost(model: string, promptTokens: number, completionTokens: number): number {
  const price = LLM_NEURONS_PER_M[model];
  if (!price) throw new Error(`no neuron price for ${model} in config.ts`);
  return (price.input * Math.max(0, promptTokens) + price.output * Math.max(0, completionTokens)) / 1_000_000;
}

/** Pre-call token estimate from text length; deliberately on the high side. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN_ESTIMATE) + 16;
}

/** Chunk length for the estimate: R2 metadata if the player sent it, else from the byte size. */
export function estimateAudioSec(byteLength: number, metadataDuration: number | null): number {
  if (metadataDuration !== null && Number.isFinite(metadataDuration) && metadataDuration > 0) {
    return Math.min(metadataDuration, AUDIO_CHUNK_MAX_SEC);
  }
  return Math.min(byteLength / AUDIO_BYTES_PER_SEC_ESTIMATE, AUDIO_CHUNK_MAX_SEC);
}

// --- ai_usage ----------------------------------------------------------------------------------

export async function neuronsSpentToday(db: D1Database, now: number): Promise<number> {
  const row = await db
    .prepare('SELECT COALESCE(SUM(neurons), 0) AS spent FROM ai_usage WHERE day = ?1')
    .bind(utcDay(now))
    .first<{ spent: number }>();
  return row?.spent ?? 0;
}

export async function recordUsage(db: D1Database, now: number, model: string, neurons: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO ai_usage (day, model, neurons, calls) VALUES (?1, ?2, ?3, 1)
       ON CONFLICT (day, model) DO UPDATE SET neurons = neurons + excluded.neurons, calls = calls + 1`,
    )
    .bind(utcDay(now), model, neurons)
    .run();
}

/** Throws BudgetExceededError if `kind` may not spend `estimate` neurons now. */
export async function assertBudget(db: D1Database, kind: CallKind, estimate: number, now: number): Promise<number> {
  const spent = await neuronsSpentToday(db, now);
  const decision = budgetDecision(kind, spent, estimate);
  if (!decision.ok) throw new BudgetExceededError(nextUtcMidnight(now), spent, decision.limit);
  return spent;
}

// --- transcribe() ------------------------------------------------------------------------------

export type TranscribeResult = ProviderTranscript & { model: TranscribeModel; neurons: number };

export type TranscribeOptions = {
  audio: Uint8Array;
  /** From the chunk's R2 metadata, if present. */
  durationSec: number | null;
  model?: TranscribeModel;
  now?: () => number;
};

/**
 * Stage 1 entry point: budget check → provider call → record spend. Throws BudgetExceededError
 * (no call made), TransientAIError (retry later) or the provider's error.
 */
export async function transcribe(db: D1Database, provider: AIProvider, opts: TranscribeOptions): Promise<TranscribeResult> {
  const now = opts.now ?? Date.now;
  const model = opts.model ?? TRANSCRIBE_MODEL;
  const estimate = transcribeCost(model, estimateAudioSec(opts.audio.byteLength, opts.durationSec));
  await assertBudget(db, 'transcribe', estimate, now());

  let out: ProviderTranscript;
  try {
    out = await provider.transcribe({
      model,
      audio: opts.audio,
      vadFilter: TRANSCRIBE_VAD_FILTER,
      initialPrompt: model === WHISPER_TURBO_MODEL ? TRANSCRIBE_INITIAL_PROMPT : null,
    });
  } catch (err) {
    throw classifyAIError(err, now());
  }
  // Prefer what the provider reports; else price the measured (or estimated) length.
  const neurons =
    out.neurons ?? (out.durationSec !== null ? transcribeCost(model, out.durationSec) : estimate);
  await recordUsage(db, now(), model, neurons);
  return { ...out, model, neurons };
}

// --- writeFinding() ----------------------------------------------------------------------------

export type WriteFindingOptions = {
  system: string;
  user: string;
  /** Sent as response_format only if the chosen model supports JSON mode (LLM_JSON_MODE). */
  jsonSchema: Readonly<Record<string, unknown>>;
  /** Force a model (probe script, tests). Default: pickLlmModel(today's spend). */
  model?: string;
  /** Force JSON mode on or off (probe script, tests). Default: LLM_JSON_MODE[model]. */
  jsonMode?: boolean;
  maxTokens?: number;
  now?: () => number;
};

export type WriteFindingResult = {
  model: string;
  /** The raw reply text. Stage 5 (pipeline/validate.ts) parses and checks it; nothing here trusts it. */
  text: string;
  usage: TokenUsage | null;
  neurons: number;
  jsonMode: boolean;
};

/** Workers AI could not make the reply fit the schema ("JSON Mode couldn't be met"). */
export class JsonModeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JsonModeError';
  }
}

/**
 * Stage 4 entry point: pick the model for today's spend (70B, or the fallback above 8,500),
 * budget check (nothing above 9,500) → provider call → record spend. Throws BudgetExceededError
 * (no call made), TransientAIError (retry later), JsonModeError (counts as invalid output),
 * ModelUnavailableError (model removed from the catalog) or the provider's error.
 */
export async function writeFinding(db: D1Database, provider: AIProvider, opts: WriteFindingOptions): Promise<WriteFindingResult> {
  const now = opts.now ?? Date.now;
  const maxTokens = opts.maxTokens ?? WRITEUP_MAX_TOKENS;
  const spent = await neuronsSpentToday(db, now());
  const model = opts.model ?? pickLlmModel(spent);
  const promptEstimate = estimateTokens(opts.system) + estimateTokens(opts.user);
  const estimate = llmCost(model, promptEstimate, maxTokens);
  const decision = budgetDecision('writeup', spent, estimate);
  if (!decision.ok) throw new BudgetExceededError(nextUtcMidnight(now()), spent, decision.limit);

  const jsonMode = opts.jsonMode ?? LLM_JSON_MODE[model] === true;
  let out: ProviderCompletion;
  try {
    out = await provider.generate({
      model,
      system: opts.system,
      user: opts.user,
      jsonSchema: jsonMode ? opts.jsonSchema : null,
      maxTokens,
      temperature: WRITEUP_TEMPERATURE,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/json mode couldn.?t be met/i.test(message)) {
      // The prompt was processed even though no reply came back: charge the input side.
      await recordUsage(db, now(), model, llmCost(model, promptEstimate, 0));
      throw new JsonModeError(message);
    }
    const mapped = classifyAIError(err, now());
    if (mapped instanceof ModelUnavailableError) mapped.model = model;
    throw mapped;
  }
  const neurons = out.usage ? llmCost(model, out.usage.promptTokens, out.usage.completionTokens) : estimate;
  await recordUsage(db, now(), model, neurons);
  return { model, text: out.text, usage: out.usage, neurons, jsonMode };
}

// --- Workers AI provider -----------------------------------------------------------------------

const WhisperV1Output = z.object({
  text: z.string(),
  words: z.array(z.object({ word: z.string(), start: z.number(), end: z.number() })).optional(),
});

const TurboOutput = z.object({
  transcription_info: z.object({ duration: z.number().optional() }).partial().optional(),
  text: z.string(),
  segments: z
    .array(
      z.object({
        start: z.number(),
        end: z.number(),
        text: z.string(),
        no_speech_prob: z.number().optional(),
        compression_ratio: z.number().optional(),
        words: z.array(z.object({ word: z.string(), start: z.number(), end: z.number() })).optional(),
      }),
    )
    .optional(),
  usage: z.object({ neurons: z.number().optional() }).partial().optional(),
});

/** Parses a Workers AI Whisper response (unknown → Zod) into provider-neutral segments. */
export function parseWhisperOutput(model: TranscribeModel, raw: unknown): ProviderTranscript {
  if (model === WHISPER_TURBO_MODEL) {
    const out = TurboOutput.parse(raw);
    return {
      segments: (out.segments ?? []).map((s) => {
        const seg: TranscriptSegment = {
          start: s.start,
          end: s.end,
          text: s.text.trim(),
          words: (s.words ?? []).map((w) => ({ word: w.word.trim(), start: w.start, end: w.end })),
        };
        if (s.no_speech_prob !== undefined) seg.noSpeechProb = s.no_speech_prob;
        if (s.compression_ratio !== undefined) seg.compressionRatio = s.compression_ratio;
        return seg;
      }),
      durationSec: out.transcription_info?.duration ?? null,
      neurons: out.usage?.neurons ?? null,
    };
  }
  const out = WhisperV1Output.parse(raw);
  if (!out.words?.length) {
    const text = out.text.trim();
    return { segments: text ? [{ start: 0, end: 0, text, words: [] }] : [], durationSec: null, neurons: null };
  }
  const words = out.words.map((w) => ({ word: w.word.trim(), start: w.start, end: w.end })).filter((w) => w.word);
  const onset = hallucinationOnset(words);
  const result: ProviderTranscript = { segments: segmentsFromWords(words.slice(0, onset)), durationSec: null, neurons: null };
  if (onset < words.length) result.discardedTail = words.slice(onset).map((w) => w.word).join(' ');
  return result;
}

const LlmOutput = z.union([
  z.string(),
  z.object({
    // The JSON mode docs show `response` as an object; the model schema says string. Accept both.
    response: z.union([z.string(), z.record(z.string(), z.unknown()), z.null()]).optional(),
    usage: z
      .object({ prompt_tokens: z.number().optional(), completion_tokens: z.number().optional() })
      .partial()
      .optional(),
  }),
]);

/** Parses a Workers AI text-generation response (unknown → Zod) into text + token usage. */
export function parseLlmOutput(raw: unknown): ProviderCompletion {
  const out = LlmOutput.parse(raw);
  if (typeof out === 'string') return { text: out, usage: null };
  const response = out.response ?? '';
  const text = typeof response === 'string' ? response : JSON.stringify(response);
  const p = out.usage?.prompt_tokens;
  const c = out.usage?.completion_tokens;
  return { text, usage: p !== undefined && c !== undefined ? { promptTokens: p, completionTokens: c } : null };
}

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Workers AI through the `AI` binding. Accepts WebM/Opus chunks as recorded (checked 2026-12-19). */
export function workersAIProvider(ai: Ai): AIProvider {
  return {
    name: 'workers-ai',
    async transcribe({ model, audio, vadFilter, initialPrompt }) {
      const raw: unknown =
        model === WHISPER_TURBO_MODEL
          ? await ai.run(WHISPER_TURBO_MODEL, {
              audio: toBase64(audio),
              vad_filter: vadFilter,
              ...(initialPrompt ? { initial_prompt: initialPrompt } : {}),
            })
          : await ai.run('@cf/openai/whisper', { audio: Array.from(audio) });
      return parseWhisperOutput(model, raw);
    },
    async generate({ model, system, user, jsonSchema, maxTokens, temperature }) {
      // Models are chosen at runtime from config.ts, so the typed per-model overloads don't apply.
      const run = ai.run.bind(ai) as unknown as (model: string, inputs: Record<string, unknown>) => Promise<unknown>;
      const raw = await run(model, {
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        max_tokens: maxTokens,
        temperature,
        ...(jsonSchema ? { response_format: { type: 'json_schema', json_schema: jsonSchema } } : {}),
      });
      return parseLlmOutput(raw);
    },
  };
}
