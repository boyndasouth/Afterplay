/**
 * Fakes for Workers AI. Tests never call the real binding (remoteBindings: false in
 * vitest.config.ts); they use these instead and replay real Whisper output from fixtures.
 */
import { vi } from 'vitest';
import { parseWhisperOutput, workersAIProvider, type AIProvider, type ProviderTranscript, type TranscribeRequest } from '../src/ai';
import type { WriteupEvidence } from '../src/pipeline/evidence';
import realWriteupV1 from './fixtures/writeup/bridge.v1.llama-3.3-70b.json';
import realWriteup from './fixtures/writeup/bridge.v2.llama-3.3-70b.json';
import speechTurbo from './fixtures/whisper/speech-chunk.turbo.json';
import silentTurbo from './fixtures/whisper/silent-chunk.turbo.json';
import speechV1 from './fixtures/whisper/speech-chunk.whisper.json';
import silentV1 from './fixtures/whisper/silent-chunk.whisper.json';

type WriteupFixture = {
  prompt_version: string;
  model: string;
  evidence: WriteupEvidence;
  text: string;
  usage: { promptTokens: number; completionTokens: number };
};

/**
 * Real 70B write-ups of the Day 4 bridge cluster (2026-12-20): the evidence each was given, the
 * reply text verbatim and its token usage. v2 is the current prompt; v1 is kept to show what v2's
 * rules now reject (its ask_next asked the tester for a fix).
 */
export const WRITEUP_FIXTURE = realWriteup as unknown as WriteupFixture;
export const WRITEUP_V1_FIXTURE = realWriteupV1 as unknown as WriteupFixture;

/** A raw Workers AI text-generation response as the binding returns it. */
export function llmReply(body: unknown, usage = { prompt_tokens: 1038, completion_tokens: 153 }) {
  return { response: typeof body === 'string' ? body : JSON.stringify(body), usage };
}

/** The recorded real reply, as the binding returned it (response text + usage). */
export function realWriteupReply() {
  return llmReply(WRITEUP_FIXTURE.text, {
    prompt_tokens: WRITEUP_FIXTURE.usage.promptTokens,
    completion_tokens: WRITEUP_FIXTURE.usage.completionTokens,
  });
}

/** The evidence JSON in a write-up request (the user message; a retry appends text after it). */
export function evidenceOf(inputs: unknown): WriteupEvidence {
  const messages = (inputs as { messages: { role: string; content: string }[] }).messages;
  const user = messages.find((m) => m.role === 'user')?.content ?? '';
  return JSON.parse(user.split('\n\n')[0] ?? '') as WriteupEvidence;
}

/**
 * A fake binding whose LLM writes a valid finding from whatever evidence it is sent (correct
 * numbers, real citations), wrapped in the real Workers AI provider.
 */
export function echoWriter() {
  const run = vi.fn<(model: string, inputs: unknown) => Promise<unknown>>(async (_model, inputs) => {
    const ev = evidenceOf(inputs);
    const c = ev.cluster;
    return llmReply({
      title: `Repeated stalls ${c.zone_id ? `in ${c.zone_id}` : 'at an unlabeled spot'}`,
      summary: `${c.testers_affected} of ${c.sessions_total} testers lost ${c.seconds_lost} seconds here.`,
      possible_cause: 'Possibly the way forward is not visible from here.',
      ask_next: 'What were you looking for at this point?',
      severity: 'medium',
      citations: [ev.events[0]?.id, ev.quotes[0]?.id].filter(Boolean),
    });
  });
  const binding = { run } as unknown as Ai;
  return { binding, run, provider: workersAIProvider(binding) };
}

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
