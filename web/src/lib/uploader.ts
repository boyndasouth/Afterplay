import { putAudioChunk, isRetryable, type AudioChunk } from './api';

/** keepalive bodies are capped at 64 KiB by the browser; leave room for headers. */
const KEEPALIVE_MAX_BYTES = 60_000;
const MAX_ATTEMPTS = 6;
const MAX_BACKOFF_MS = 30_000;

export type UploadStats = { uploaded: number; pending: number; failed: number };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Uploads audio chunks one at a time, in order, retrying failures with exponential backoff
 * (1 s, 2 s, 4 s ... capped at 30 s, plus jitter). The API's create-only PUT makes re-sending a
 * chunk harmless, so the unload path can resend whatever might still be in flight.
 */
export class AudioUploader {
  private readonly queue: AudioChunk[] = [];
  private running = false;
  private unloading = false;
  private waiters: (() => void)[] = [];
  readonly stats: UploadStats = { uploaded: 0, pending: 0, failed: 0 };

  constructor(
    private readonly sessionId: string,
    private readonly token: string,
    private readonly onChange: (stats: UploadStats) => void = () => {},
  ) {}

  enqueue(chunk: AudioChunk): void {
    if (this.unloading) return;
    this.queue.push(chunk);
    this.changed();
    void this.pump();
  }

  /** Resolves true once everything queued so far is uploaded (or given up on), false on timeout. */
  drain(timeoutMs: number): Promise<boolean> {
    if (!this.running && this.queue.length === 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      this.waiters.push(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  /**
   * Page is going away: fire every unsent chunk without waiting. Small ones use keepalive so they
   * survive the unload; bigger ones are best effort (the browser may cancel them).
   */
  flushOnUnload(extra: AudioChunk[] = []): void {
    if (this.unloading) return;
    this.unloading = true;
    const chunks = [...this.queue, ...extra];
    let keepaliveBudget = KEEPALIVE_MAX_BYTES;
    for (const chunk of chunks) {
      const keepalive = chunk.blob.size <= keepaliveBudget;
      if (keepalive) keepaliveBudget -= chunk.blob.size;
      void putAudioChunk(this.sessionId, this.token, chunk, keepalive);
    }
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    while (this.queue.length > 0 && !this.unloading) {
      const chunk = this.queue[0];
      if (!chunk) break;
      const ok = await this.upload(chunk);
      if (this.unloading) break;
      this.queue.shift();
      if (ok) this.stats.uploaded++;
      else this.stats.failed++;
      this.changed();
    }
    this.running = false;
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w();
  }

  private async upload(chunk: AudioChunk): Promise<boolean> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS && !this.unloading; attempt++) {
      const status = await putAudioChunk(this.sessionId, this.token, chunk);
      if (status >= 200 && status < 300) return true;
      if (!isRetryable(status)) {
        console.warn(`[afterplay] audio chunk ${chunk.index} rejected (HTTP ${status}); skipping it`);
        return false;
      }
      const backoff = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt);
      await sleep(backoff + Math.random() * 250);
    }
    console.warn(`[afterplay] audio chunk ${chunk.index} failed after ${MAX_ATTEMPTS} attempts`);
    return false;
  }

  private changed(): void {
    this.stats.pending = this.queue.length;
    this.onChange({ ...this.stats });
  }
}
