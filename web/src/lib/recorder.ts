import { AUDIO_CHUNK_MS, MAX_AUDIO_CHUNKS } from '@afterplay/shared';
import { AUDIO_BITS_PER_SECOND, RECORDER_TIMESLICE_MS } from './config';
import type { AudioChunk } from './api';

const PREFERRED_TYPES = ['audio/webm;codecs=opus', 'audio/webm'];

/** The WebM/Opus type this browser can record, or null (no MediaRecorder or no WebM). */
export function recordableType(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  return PREFERRED_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? null;
}

export type RecorderState = 'recording' | 'paused' | 'stopped';

type Segment = {
  recorder: MediaRecorder;
  index: number;
  tStart: number;
  tLastData: number;
  parts: Blob[];
  /** Set once the chunk was handed to onChunk (normally on 'stop'; on unload, synchronously). */
  emitted: boolean;
  stopped: Promise<void>;
};

export type ChunkRecorderOptions = {
  stream: MediaStream;
  mimeType: string;
  /** Session clock in seconds (shared with the game). */
  now: () => number;
  onChunk: (chunk: AudioChunk) => void;
  onState: (state: RecorderState) => void;
  /** Hit MAX_AUDIO_CHUNKS: recording stopped for good. */
  onLimit: () => void;
  /** Chunk index to start from (continues across mic off/on in one session). */
  startIndex?: number;
  chunkMs?: number;
};

/**
 * Records think-aloud audio in ~30 s chunks. Each chunk comes from its own MediaRecorder run
 * (stop + start every chunkMs), so every chunk is a self-contained, playable WebM with its own
 * header; nothing depends on stitching fragments across chunks.
 *
 * Inside a run the recorder delivers data every RECORDER_TIMESLICE_MS. The parts are only ever
 * concatenated within that same run (which is a valid WebM), and keeping them lets flushSync()
 * hand over everything recorded so far without waiting for an async 'stop' while the page unloads.
 */
export class ChunkRecorder {
  private readonly opts: ChunkRecorderOptions;
  private readonly chunkMs: number;
  private active: Segment | null = null;
  private readonly open = new Set<Segment>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private nextIndex: number;
  private current: RecorderState = 'stopped';

  constructor(opts: ChunkRecorderOptions) {
    this.opts = opts;
    this.chunkMs = opts.chunkMs ?? AUDIO_CHUNK_MS;
    this.nextIndex = opts.startIndex ?? 0;
  }

  get state(): RecorderState {
    return this.current;
  }

  /** The index the next chunk will get. */
  get index(): number {
    return this.nextIndex;
  }

  /** Starts (or resumes) recording a new chunk. */
  start(): void {
    if (this.active) return;
    if (!this.beginSegment()) return;
    this.setState('recording');
  }

  /** Ends the current chunk (it is uploaded) and records nothing until start(). */
  pause(): void {
    if (!this.active) return;
    this.endSegment(this.active);
    this.active = null;
    clearTimeout(this.timer);
    this.setState('paused');
  }

  /** Ends recording and resolves once the last chunk has been handed to onChunk. */
  async stop(): Promise<void> {
    clearTimeout(this.timer);
    if (this.active) this.endSegment(this.active);
    this.active = null;
    this.setState('stopped');
    await Promise.all([...this.open].map((s) => s.stopped));
  }

  /**
   * Unload path: synchronously returns what has been recorded but not handed over yet (the
   * current chunk up to the last timeslice), and stops the recorders. Chunks still finishing
   * from a rotation are returned as well. Never throws.
   */
  flushSync(): AudioChunk[] {
    clearTimeout(this.timer);
    const out: AudioChunk[] = [];
    for (const seg of this.open) {
      if (!seg.emitted && seg.parts.length > 0) {
        seg.emitted = true;
        out.push(this.toChunk(seg));
      }
      seg.emitted = true;
      try {
        if (seg.recorder.state !== 'inactive') seg.recorder.stop();
      } catch {
        // already stopped
      }
    }
    this.active = null;
    this.setState('stopped');
    return out;
  }

  private beginSegment(): boolean {
    if (this.nextIndex >= MAX_AUDIO_CHUNKS) {
      this.setState('stopped');
      this.opts.onLimit();
      return false;
    }
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(this.opts.stream, {
        mimeType: this.opts.mimeType,
        audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
      });
    } catch (err) {
      console.warn('[afterplay] MediaRecorder could not start', err);
      this.setState('stopped');
      return false;
    }
    const now = this.opts.now();
    const seg: Segment = {
      recorder,
      index: this.nextIndex++,
      tStart: now,
      tLastData: now,
      parts: [],
      emitted: false,
      stopped: new Promise<void>((resolve) => recorder.addEventListener('stop', () => resolve(), { once: true })),
    };
    recorder.addEventListener('start', () => {
      // The recorder really starts a moment after start(); this is the time Day 4 aligns on.
      seg.tStart = this.opts.now();
      seg.tLastData = seg.tStart;
    });
    recorder.addEventListener('dataavailable', (e: BlobEvent) => {
      if (e.data.size > 0) {
        seg.parts.push(e.data);
        seg.tLastData = this.opts.now();
      }
    });
    recorder.addEventListener('stop', () => {
      this.open.delete(seg);
      if (!seg.emitted && seg.parts.length > 0) {
        seg.emitted = true;
        this.opts.onChunk(this.toChunk(seg));
      }
    });
    recorder.addEventListener('error', () => {
      console.warn(`[afterplay] recorder error in chunk ${seg.index}`);
    });
    this.open.add(seg);
    this.active = seg;
    recorder.start(RECORDER_TIMESLICE_MS);
    this.timer = setTimeout(() => this.rotate(), this.chunkMs);
    return true;
  }

  /** Every chunkMs: start the next chunk first, then stop the old one, so no speech falls in a gap. */
  private rotate(): void {
    const old = this.active;
    if (!old) return;
    this.active = null;
    const started = this.beginSegment();
    this.endSegment(old);
    if (!started) this.setState('stopped');
  }

  private endSegment(seg: Segment): void {
    try {
      if (seg.recorder.state !== 'inactive') seg.recorder.stop();
    } catch {
      // already stopped
    }
  }

  private toChunk(seg: Segment): AudioChunk {
    const blob = new Blob(seg.parts, { type: seg.recorder.mimeType || this.opts.mimeType });
    return { index: seg.index, tStart: seg.tStart, duration: seg.tLastData - seg.tStart, blob };
  }

  private setState(state: RecorderState): void {
    if (this.current === state) return;
    this.current = state;
    this.opts.onState(state);
  }
}
