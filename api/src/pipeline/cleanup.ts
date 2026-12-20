/**
 * Stage 1 cleanup: drops segments Whisper invented rather than heard. Deterministic rules,
 * tested against real Workers AI output in test/fixtures/whisper/. Works for both models:
 * turbo reports no_speech_prob / compression_ratio; v1 output is caught by the word-level rules.
 */
import type { TranscriptSegment, TranscriptWord } from '../ai';
import {
  MAX_COMPRESSION_RATIO,
  MAX_NO_SPEECH_PROB,
  MAX_WORD_SEC,
  REPEATED_PHRASE_MAX,
  SEGMENT_GAP_SEC,
  SILENCE_SEGMENTS,
  STOCK_PHRASES,
  TRANSCRIBE_VOCABULARY,
  WORD_START_FALLBACK_SEC,
  ZERO_LENGTH_WORDS_MIN,
  ZERO_LENGTH_WORDS_SHARE,
} from '../config';

export type DropReason = 'empty' | 'no_speech' | 'compression' | 'zero_length_words' | 'repeated_phrase' | 'stock_phrase' | 'prompt_echo';

export type CleanupResult = {
  kept: TranscriptSegment[];
  dropped: { segment: TranscriptSegment; reason: DropReason }[];
};

/** Lowercase words without punctuation, for phrase matching. */
export function normalizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Index where a phrase of 3..8 words starts repeating `maxRepeats` times back to back, or -1.
 * Real output: "I don't know how to do it," ×49 on a silent chunk (whisper v1).
 */
export function repeatedPhraseStart(words: string[], maxRepeats = REPEATED_PHRASE_MAX): number {
  for (let i = 0; i < words.length; i++) {
    for (let n = 3; n <= 8 && i + n * maxRepeats <= words.length; n++) {
      let repeats = 1;
      for (let j = i + n; j + n <= words.length && repeats < maxRepeats; j += n) {
        let same = true;
        for (let k = 0; k < n && same; k++) same = words[i + k] === words[j + k];
        if (!same) break;
        repeats++;
      }
      if (repeats >= maxRepeats) return i;
    }
  }
  return -1;
}

export function hasRepeatedPhrase(words: string[], maxRepeats = REPEATED_PHRASE_MAX): boolean {
  return repeatedPhraseStart(words, maxRepeats) >= 0;
}

/**
 * whisper (v1) only: where invented text starts. On both real chunks it ran from that point to
 * the end of the 30 s window, as a phrase loop or as a run of zero-length words (all stamped
 * 28.32 s). Returns words.length if there is none. A zero-length run takes the word before it
 * too: that word stretches over the silence the run was invented in ("Thank" 22 → 28.32 s).
 */
export function hallucinationOnset(words: TranscriptWord[]): number {
  let onset = words.length;
  const loop = repeatedPhraseStart(words.map((w) => normalizeWords(w.word).join(' ')));
  if (loop >= 0) onset = loop;
  let run = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    run = w && w.end - w.start <= 0 ? run + 1 : 0;
    if (run >= ZERO_LENGTH_WORDS_MIN) {
      onset = Math.min(onset, Math.max(0, i - run));
      break;
    }
  }
  return onset;
}

/**
 * whisper (v1) gives words, not segments. Split on pauses; a word longer than MAX_WORD_SEC
 * absorbed the silence before it ("Oh," from 0 to 19.72 s), so it starts a new segment and its
 * start moves to end - WORD_START_FALLBACK_SEC.
 */
export function segmentsFromWords(words: TranscriptWord[]): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  let current: TranscriptWord[] = [];
  const flush = () => {
    const first = current[0];
    const last = current[current.length - 1];
    if (first && last) {
      segments.push({ start: first.start, end: last.end, text: current.map((w) => w.word).join(' '), words: current });
    }
    current = [];
  };
  for (const raw of words) {
    const word = raw.word.trim();
    if (!word) continue;
    const long = raw.end - raw.start > MAX_WORD_SEC;
    const w = { word, start: long ? raw.end - WORD_START_FALLBACK_SEC : raw.start, end: raw.end };
    const prev = current[current.length - 1];
    if (prev && (long || w.start - prev.end > SEGMENT_GAP_SEC)) flush();
    current.push(w);
  }
  flush();
  return segments;
}

const VOCABULARY = new Set(TRANSCRIBE_VOCABULARY.map((w) => w.toLowerCase()));

export function dropReason(seg: TranscriptSegment): DropReason | null {
  const words = normalizeWords(seg.text);
  if (words.length === 0) return 'empty';
  if (seg.noSpeechProb !== undefined && seg.noSpeechProb > MAX_NO_SPEECH_PROB) return 'no_speech';
  if (seg.compressionRatio !== undefined && seg.compressionRatio > MAX_COMPRESSION_RATIO) return 'compression';
  const zero = seg.words.filter((w) => w.end - w.start <= 0).length;
  if (zero >= ZERO_LENGTH_WORDS_MIN && zero / seg.words.length >= ZERO_LENGTH_WORDS_SHARE) return 'zero_length_words';
  if (hasRepeatedPhrase(words)) return 'repeated_phrase';
  const flat = ` ${words.join(' ').replace(/'/g, '')} `;
  if (STOCK_PHRASES.some((p) => flat.includes(` ${p} `))) return 'stock_phrase';
  if (SILENCE_SEGMENTS.includes(flat.trim())) return 'stock_phrase';
  // Whisper can echo its initial_prompt on silence: 3+ words, every one a vocabulary word.
  if (words.length >= 3 && words.every((w) => VOCABULARY.has(w))) return 'prompt_echo';
  return null;
}

export function cleanSegments(segments: TranscriptSegment[]): CleanupResult {
  const result: CleanupResult = { kept: [], dropped: [] };
  for (const segment of segments) {
    const reason = dropReason(segment);
    if (reason) result.dropped.push({ segment, reason });
    else result.kept.push(segment);
  }
  return result;
}
