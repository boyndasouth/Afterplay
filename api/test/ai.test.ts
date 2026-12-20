import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  BudgetExceededError,
  TransientAIError,
  budgetDecision,
  nextUtcMidnight,
  parseWhisperOutput,
  pickLlmModel,
  recordUsage,
  neuronsSpentToday,
  transcribe,
  transcribeCost,
  utcDay,
  workersAIProvider,
} from '../src/ai';
import { cleanSegments, hallucinationOnset, hasRepeatedPhrase, segmentsFromWords } from '../src/pipeline/cleanup';
import { LLM_FALLBACK_MODEL, LLM_MODEL, WHISPER_MODEL, WHISPER_TURBO_MODEL } from '../src/config';
import { WHISPER_FIXTURES, fakeAiBinding, fakeProvider } from './fake-ai';

const NOW = Date.UTC(2026, 11, 19, 20, 30); // 2026-12-19 20:30 UTC
const AUDIO = new Uint8Array(90_000); // ~30 s at the player's bitrate

const seg = (text: string, extra = {}) => ({ start: 1, end: 2, text, words: [], ...extra });
const w = (word: string, start: number, end: number) => ({ word, start, end });
const split = (s: string) => s.split(' ');

async function setSpent(neurons: number, day = utcDay(NOW)) {
  await env.DB.prepare('DELETE FROM ai_usage').run();
  if (neurons > 0) {
    await env.DB.prepare("INSERT INTO ai_usage (day, model, neurons, calls) VALUES (?1, 'seed', ?2, 1)")
      .bind(day, neurons)
      .run();
  }
}

describe('UTC day helpers', () => {
  it('keys spend by UTC day and resets at the next 00:00 UTC', () => {
    expect(utcDay(NOW)).toBe('2026-12-19');
    expect(nextUtcMidnight(NOW)).toBe(Date.UTC(2026, 11, 20));
    expect(nextUtcMidnight(Date.UTC(2026, 11, 31, 23, 59))).toBe(Date.UTC(2027, 0, 1));
    expect(nextUtcMidnight(Date.UTC(2026, 11, 20))).toBe(Date.UTC(2026, 11, 21));
  });
});

describe('budget rules (SPEC §13)', () => {
  it('stops Whisper at 7,000 but lets write-ups run until 9,500', () => {
    expect(budgetDecision('transcribe', 6_976, 24)).toEqual({ ok: true });
    expect(budgetDecision('transcribe', 6_977, 24)).toEqual({ ok: false, limit: 7_000 });
    expect(budgetDecision('writeup', 8_000, 135)).toEqual({ ok: true });
    expect(budgetDecision('writeup', 9_400, 135)).toEqual({ ok: false, limit: 9_500 });
    expect(budgetDecision('transcribe', 9_600, 1)).toEqual({ ok: false, limit: 9_500 });
  });

  it('switches write-ups to the 8B model above 8,500', () => {
    expect(pickLlmModel(0)).toBe(LLM_MODEL);
    expect(pickLlmModel(8_500)).toBe(LLM_MODEL);
    expect(pickLlmModel(8_500.1)).toBe(LLM_FALLBACK_MODEL);
  });

  it('prices audio per minute', () => {
    expect(transcribeCost(WHISPER_MODEL, 60)).toBeCloseTo(41.14);
    expect(transcribeCost(WHISPER_TURBO_MODEL, 30)).toBeCloseTo(23.315, 3);
  });
});

describe('transcribe() budget guard', () => {
  beforeEach(() => setSpent(0));

  it('records the neurons the provider reports, by UTC day and model', async () => {
    const provider = fakeProvider(WHISPER_FIXTURES.speechTurbo);
    const out = await transcribe(env.DB, provider, { audio: AUDIO, durationSec: 29.9, now: () => NOW });
    expect(out.neurons).toBeCloseTo(23.315, 3);
    await transcribe(env.DB, provider, { audio: AUDIO, durationSec: 29.9, now: () => NOW });
    const row = await env.DB.prepare('SELECT * FROM ai_usage WHERE day = ?1 AND model = ?2')
      .bind('2026-12-19', WHISPER_TURBO_MODEL)
      .first<{ neurons: number; calls: number }>();
    expect(row?.calls).toBe(2);
    expect(row?.neurons).toBeCloseTo(46.63, 2);
  });

  it('falls back to the estimate when the provider reports no usage (whisper v1)', async () => {
    const provider = fakeProvider(WHISPER_FIXTURES.speechV1);
    const out = await transcribe(env.DB, provider, {
      audio: AUDIO,
      durationSec: 30,
      model: WHISPER_MODEL,
      now: () => NOW,
    });
    expect(out.neurons).toBeCloseTo(20.57, 2);
  });

  it('does not call the model once Whisper would pass 7,000, and resumes at 00:00 UTC', async () => {
    await setSpent(6_990);
    const provider = fakeProvider(WHISPER_FIXTURES.speechTurbo);
    const err = await transcribe(env.DB, provider, { audio: AUDIO, durationSec: 30, now: () => NOW }).catch((e) => e);
    expect(err).toBeInstanceOf(BudgetExceededError);
    expect((err as BudgetExceededError).resumeAt).toBe(Date.UTC(2026, 11, 20));
    expect((err as BudgetExceededError).limit).toBe(7_000);
    expect(provider.calls).toHaveLength(0);
    expect(await neuronsSpentToday(env.DB, NOW)).toBe(6_990);
  });

  it("ignores yesterday's spend", async () => {
    await setSpent(9_999, '2026-12-18');
    const provider = fakeProvider(WHISPER_FIXTURES.speechTurbo);
    await expect(transcribe(env.DB, provider, { audio: AUDIO, durationSec: 30, now: () => NOW })).resolves.toBeTruthy();
  });

  it("maps Workers AI's own 'daily free allocation' error (4006) to a budget wait", async () => {
    const provider = fakeProvider(new Error('4006: you have used up your daily free allocation of 10,000 neurons'));
    const err = await transcribe(env.DB, provider, { audio: AUDIO, durationSec: 30, now: () => NOW }).catch((e) => e);
    expect(err).toBeInstanceOf(BudgetExceededError);
    expect((err as BudgetExceededError).resumeAt).toBe(Date.UTC(2026, 11, 20));
  });

  it('maps capacity errors (3040, seen in real testing) to a transient error and records no spend', async () => {
    const provider = fakeProvider(new Error('3040: Capacity temporarily exceeded, please try again.'));
    const err = await transcribe(env.DB, provider, { audio: AUDIO, durationSec: 30, now: () => NOW }).catch((e) => e);
    expect(err).toBeInstanceOf(TransientAIError);
    expect(await neuronsSpentToday(env.DB, NOW)).toBe(0);
  });

  it('recordUsage adds to an existing row', async () => {
    await recordUsage(env.DB, NOW, 'm', 1.5);
    await recordUsage(env.DB, NOW, 'm', 2.5);
    expect(await neuronsSpentToday(env.DB, NOW)).toBe(4);
  });
});

describe('Workers AI provider (fake binding)', () => {
  it('sends turbo base64 audio with vad_filter and initial_prompt and parses segments', async () => {
    const { binding, run } = fakeAiBinding(WHISPER_FIXTURES.speechTurbo);
    const out = await workersAIProvider(binding).transcribe({
      model: WHISPER_TURBO_MODEL,
      audio: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]),
      vadFilter: true,
      initialPrompt: 'jump, bridge.',
    });
    expect(run).toHaveBeenCalledWith(WHISPER_TURBO_MODEL, {
      audio: 'GkXfow==',
      vad_filter: true,
      initial_prompt: 'jump, bridge.',
    });
    expect(out.segments).toHaveLength(1);
    expect(out.neurons).toBeCloseTo(23.315, 3);
    expect(out.durationSec).toBe(30);
  });

  it('sends whisper v1 audio as a uint8 number array', async () => {
    const { binding, run } = fakeAiBinding(WHISPER_FIXTURES.speechV1);
    await workersAIProvider(binding).transcribe({
      model: WHISPER_MODEL,
      audio: new Uint8Array([1, 2]),
      vadFilter: true,
      initialPrompt: null,
    });
    expect(run).toHaveBeenCalledWith(WHISPER_MODEL, { audio: [1, 2] });
  });
});

describe('cleanup rules on real Whisper output', () => {
  it('turbo, speech chunk: keeps the one segment with its real start time', () => {
    const { kept, dropped } = cleanSegments(parseWhisperOutput(WHISPER_TURBO_MODEL, WHISPER_FIXTURES.speechTurbo).segments);
    expect(dropped).toEqual([]);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ start: 20.05, end: 21.79, text: 'I feel like Joan could be hiring me.' });
  });

  it('turbo, silent chunk: nothing to keep', () => {
    const { kept } = cleanSegments(parseWhisperOutput(WHISPER_TURBO_MODEL, WHISPER_FIXTURES.silentTurbo).segments);
    expect(kept).toEqual([]);
  });

  it('v1, speech chunk: fixes the start that absorbed 19 s of silence and drops the invented sign-off', () => {
    const parsed = parseWhisperOutput(WHISPER_MODEL, WHISPER_FIXTURES.speechV1);
    expect(parsed.discardedTail).toBe("Thank you very much for your time and I'll see you in the next video.");
    const { kept, dropped } = cleanSegments(parsed.segments);
    expect(dropped).toEqual([]);
    expect(kept).toHaveLength(1);
    expect(kept[0]?.text).toBe('Oh, a jump could be higher maybe.');
    expect(kept[0]?.start).toBeCloseTo(19.22, 2); // raw output said 0
    expect(kept[0]?.end).toBeCloseTo(22.56, 2);
  });

  it('v1, silent chunk: drops the 345-word "I don\'t know how to do it" loop', () => {
    const parsed = parseWhisperOutput(WHISPER_MODEL, WHISPER_FIXTURES.silentV1);
    expect(parsed.segments).toEqual([]);
    expect(parsed.discardedTail?.split(' ')).toHaveLength(345);
  });

  it('drops high no_speech_prob and stock phrases, keeps normal speech', () => {
    const { kept, dropped } = cleanSegments([
      seg('where do I go now', { noSpeechProb: 0.1 }),
      seg('the bridge keeps moving', { noSpeechProb: 0.9 }),
      seg('Thanks for watching!'),
      seg('Subtitles by the Amara.org community'),
      seg('   '),
    ]);
    expect(kept.map((s) => s.text)).toEqual(['where do I go now']);
    expect(dropped.map((d) => d.reason)).toEqual(['no_speech', 'stock_phrase', 'stock_phrase', 'empty']);
  });

  it('drops an echo of the initial_prompt vocabulary, keeps speech that uses game words', () => {
    const { kept, dropped } = cleanSegments([
      seg('Jump, jumped, spikes, bridge, key.'),
      seg('the bridge keeps moving'),
      seg('jump jump'),
    ]);
    expect(kept.map((s) => s.text)).toEqual(['the bridge keeps moving', 'jump jump']);
    expect(dropped.map((d) => d.reason)).toEqual(['prompt_echo']);
  });

  it('drops whole-segment silence inventions seen on real turbo output, keeps them inside speech', () => {
    const { kept, dropped } = cleanSegments([seg('To be continued...'), seg('Thank you.'), seg('Thank you for the key!')]);
    expect(kept.map((s) => s.text)).toEqual(['Thank you for the key!']);
    expect(dropped.map((d) => d.reason)).toEqual(['stock_phrase', 'stock_phrase']);
  });

  it('the segment-level rules alone also catch the v1 invented sign-off', () => {
    const words = WHISPER_FIXTURES.speechV1.words.slice(7);
    const { kept, dropped } = cleanSegments(segmentsFromWords(words));
    expect(kept.map((s) => s.text)).toEqual(['video.']);
    expect(dropped.map((d) => d.reason)).toEqual(['zero_length_words']);
  });

  it('a zero-length run cuts from the word before it', () => {
    expect(hallucinationOnset([w('a', 0, 1), w('b', 1, 5), w('c', 5, 5), w('d', 5, 5), w('e', 5, 5)])).toBe(1);
    expect(hallucinationOnset([w('a', 0, 1), w('b', 1, 1), w('c', 1, 2)])).toBe(3);
  });

  it('repetition detector needs 4 back-to-back repeats', () => {
    expect(hasRepeatedPhrase(split('a b c a b c a b c'))).toBe(false);
    expect(hasRepeatedPhrase(split('a b c a b c a b c a b c'))).toBe(true);
    expect(hasRepeatedPhrase(split('i keep dying on the spikes i keep dying'))).toBe(false);
  });
});
