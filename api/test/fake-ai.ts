/**
 * Fakes for Workers AI. Tests never call the real binding (remoteBindings: false in
 * vitest.config.ts); they use these instead and replay real Whisper output from fixtures.
 */
import { vi } from 'vitest';
import { parseWhisperOutput, type AIProvider, type ProviderTranscript, type TranscribeRequest } from '../src/ai';
import speechTurbo from './fixtures/whisper/speech-chunk.turbo.json';
import silentTurbo from './fixtures/whisper/silent-chunk.turbo.json';
import speechV1 from './fixtures/whisper/speech-chunk.whisper.json';
import silentV1 from './fixtures/whisper/silent-chunk.whisper.json';

/** Raw Workers AI responses recorded on 2026-12-19 from real think-aloud chunks. */
export const WHISPER_FIXTURES = { speechTurbo, silentTurbo, speechV1, silentV1 } as const;

type Reply = unknown | Error;

/**
 * A fake `Ai` binding: `run()` returns the queued raw replies in order (or throws queued errors),
 * then repeats the last one. `calls` records (model, inputs) for assertions.
 */
export function fakeAiBinding(...replies: Reply[]) {
  const queue = [...replies];
  const run = vi.fn<(model: string, inputs: unknown) => Promise<unknown>>(async () => {
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (next instanceof Error) throw next;
    return structuredClone(next);
  });
  return { binding: { run } as unknown as Ai, run };
}

/** A fake provider that parses queued raw turbo replies, as the Workers AI provider would. */
export function fakeProvider(...replies: Reply[]): AIProvider & { calls: TranscribeRequest[] } {
  const queue = [...replies];
  const calls: TranscribeRequest[] = [];
  return {
    name: 'fake',
    calls,
    async transcribe(req): Promise<ProviderTranscript> {
      calls.push(req);
      const next = queue.length > 1 ? queue.shift() : queue[0];
      if (next instanceof Error) throw next;
      return parseWhisperOutput(req.model, structuredClone(next));
    },
    async generate() {
      throw new Error('fakeProvider: no LLM replies queued');
    },
  };
}
