<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { GameMessage, MAX_AUDIO_CHUNKS, type CreateSessionResponse, type HostSessionMessage } from '@afterplay/shared';
  import { ApiError, createSession, endSession, isRetryable } from '#lib/api.ts';
  import { SessionClock } from '#lib/clock.ts';
  import { API_BASE, API_ORIGIN } from '#lib/config.ts';
  import { ChunkRecorder, recordableType, type RecorderState } from '#lib/recorder.ts';
  import { AudioUploader, type UploadStats } from '#lib/uploader.ts';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  const playtestId = $derived(data.playtestId);

  type Phase = 'consent' | 'starting' | 'playing' | 'ending' | 'done' | 'error';
  type Mic = 'off' | 'asking' | 'ready' | 'denied' | 'unsupported' | 'lost';

  let phase = $state<Phase>('consent');
  let mic = $state<Mic>('off');
  let recState = $state<RecorderState>('stopped');
  let hiddenPause = $state(false);
  let limitReached = $state(false);
  let uploads = $state<UploadStats>({ uploaded: 0, pending: 0, failed: 0 });
  let errorText = $state('');
  let testerLabel = $state('');
  let consentAudio = $state(false);
  let gameSrc = $state('');
  let endReason = $state('');

  // Not reactive: browser objects owned by this page.
  let iframe: HTMLIFrameElement | undefined = $state();
  let stream: MediaStream | null = null;
  let clock: SessionClock | null = null;
  let session: CreateSessionResponse | null = null;
  let recorder: ChunkRecorder | null = null;
  let uploader: AudioUploader | null = null;
  let nextChunk = 0;
  let ended = false;

  const mimeType = recordableType();

  // --- Microphone ------------------------------------------------------------

  async function micOn(): Promise<boolean> {
    if (!mimeType || !navigator.mediaDevices?.getUserMedia) {
      mic = 'unsupported';
      return false;
    }
    mic = 'asking';
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
    } catch (err) {
      stream = null;
      mic = err instanceof DOMException && err.name === 'NotAllowedError' ? 'denied' : 'unsupported';
      return false;
    }
    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', onTrackEnded);
    }
    mic = 'ready';
    return true;
  }

  function releaseStream(): void {
    for (const track of stream?.getTracks() ?? []) {
      track.removeEventListener('ended', onTrackEnded);
      track.stop();
    }
    stream = null;
  }

  function onTrackEnded(): void {
    // Microphone unplugged or permission revoked mid-session.
    void stopRecording();
    releaseStream();
    mic = 'lost';
  }

  async function toggleConsentMic(): Promise<void> {
    if (mic === 'ready') {
      releaseStream();
      mic = 'off';
    } else if (mic !== 'asking') {
      await micOn();
    }
  }

  // --- Recording (only after the session exists, and only with consent) --------

  function startRecording(): void {
    if (!consentAudio || !stream || !mimeType || !clock || !uploader || limitReached || ended) return;
    const c = clock;
    const u = uploader;
    recorder = new ChunkRecorder({
      stream,
      mimeType,
      now: () => c.now(),
      onChunk: (chunk) => u.enqueue(chunk),
      onState: (s) => (recState = s),
      onLimit: () => (limitReached = true),
      startIndex: nextChunk,
    });
    recorder.start();
  }

  async function stopRecording(): Promise<void> {
    const r = recorder;
    recorder = null;
    if (!r) return;
    nextChunk = r.index;
    // A recorder that never fires 'stop' must not hold up the end of the session.
    await Promise.race([r.stop(), new Promise((resolve) => setTimeout(resolve, 3000))]);
  }

  async function toggleSessionMic(): Promise<void> {
    if (recorder && recState === 'recording') {
      await stopRecording();
      releaseStream();
      mic = 'off';
      recState = 'stopped';
    } else if (await micOn()) {
      startRecording();
    }
  }

  function onVisibility(): void {
    if (phase !== 'playing') return;
    if (document.visibilityState === 'hidden') {
      // SPEC §12: record only while the indicator can be seen. Ends the chunk so it uploads now.
      if (recorder && recState === 'recording') {
        recorder.pause();
        hiddenPause = true;
      }
    } else if (hiddenPause) {
      hiddenPause = false;
      recorder?.start();
    }
  }

  // --- Session ------------------------------------------------------------------

  async function start(): Promise<void> {
    phase = 'starting';
    errorText = '';
    consentAudio = mic === 'ready';
    clock = new SessionClock();
    try {
      session = await createSession({ playtestId, consentAudio });
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      phase = 'error';
      errorText =
        status === 404
          ? 'This playtest link is not valid, or the playtest was removed.'
          : isRetryable(status)
            ? 'Could not reach the playtest server. Check your connection and try again.'
            : `The playtest server refused to start a session (HTTP ${status}).`;
      return;
    }
    testerLabel = session.testerLabel;
    if (!consentAudio) releaseStream();
    const s = session;
    uploader = new AudioUploader(s.sessionId, s.uploadToken, (stats) => (uploads = stats));
    gameSrc = `${API_BASE}/play/${playtestId}/#embed&t0=${clock.epochOrigin.toFixed(3)}`;
    phase = 'playing';
    startRecording();
  }

  function postSession(): void {
    if (!session || !iframe?.contentWindow) return;
    const message: HostSessionMessage = {
      type: 'afterplay:session',
      sessionId: session.sessionId,
      uploadToken: session.uploadToken,
      testerLabel: session.testerLabel,
    };
    // Exact target origin: the token only ever goes to the API's own origin.
    iframe.contentWindow.postMessage(message, API_ORIGIN);
  }

  function onMessage(e: MessageEvent): void {
    if (e.origin !== API_ORIGIN || !iframe || e.source !== iframe.contentWindow) return;
    const parsed = GameMessage.safeParse(e.data);
    if (!parsed.success) return;
    if (parsed.data.type === 'afterplay:hello') postSession();
    else void finish(parsed.data.reason);
  }

  /** Quit in the game, or the tester pressed End: last audio chunk -> uploads -> /end. */
  async function finish(reason: string): Promise<void> {
    if (ended || !session) return;
    ended = true;
    endReason = reason;
    // Unmounting the iframe fires its pagehide, so the game flushes its remaining events first.
    phase = 'ending';
    await stopRecording();
    releaseStream();
    await uploader?.drain(20_000);
    const s = session;
    for (let attempt = 0; attempt < 4; attempt++) {
      const status = await endSession(s.sessionId, s.uploadToken, reason);
      if (!isRetryable(status)) break;
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
    }
    phase = 'done';
  }

  /** Tab closing: nothing async will finish, so hand everything to keepalive requests now. */
  function onPageHide(): void {
    if (ended || !session) return;
    ended = true;
    const pending = recorder?.flushSync() ?? [];
    recorder = null;
    uploader?.flushOnUnload(pending);
    void endSession(session.sessionId, session.uploadToken, 'pagehide', true);
  }

  onMount(() => {
    window.addEventListener('message', onMessage);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisibility);
  });

  onDestroy(() => {
    if (typeof window === 'undefined') return;
    window.removeEventListener('message', onMessage);
    window.removeEventListener('pagehide', onPageHide);
    document.removeEventListener('visibilitychange', onVisibility);
    void recorder?.stop();
    releaseStream();
  });

  const recording = $derived(phase === 'playing' && recState === 'recording');
</script>

<svelte:head>
  <title>Playtest · Afterplay</title>
</svelte:head>

<main class={{ wide: phase === 'playing' }}>
  {#if phase === 'consent' || phase === 'starting' || phase === 'error'}
    <section class="card" aria-labelledby="consent-title">
      <p class="eyebrow">Afterplay playtest</p>
      <h1 id="consent-title">Before you play</h1>
      <p>Thanks for testing this game. Here is exactly what this page records.</p>
      <ul>
        <li><strong>What you do in the game:</strong> where you move, when you stand still, die, reach a checkpoint or quit.</li>
        <li><strong>Your voice, only if you turn the microphone on.</strong> It is <strong>off by default</strong>. If you turn it on, please think out loud while you play. A red <em>Recording</em> label is shown the whole time, and recording pauses when you switch away from this tab.</li>
        <li><strong>No names, emails or IP addresses.</strong> You are labelled T1, T2 and so on.</li>
        <li>Audio is <strong>deleted 30 days after it is transcribed</strong>. The text transcript is kept for the game's designer.</li>
      </ul>

      <div class="mic-row">
        <button
          type="button"
          role="switch"
          aria-checked={mic === 'ready'}
          class={['switch', { on: mic === 'ready' }]}
          disabled={mic === 'asking' || phase === 'starting'}
          onclick={toggleConsentMic}
        >
          <span class="knob" aria-hidden="true"></span>
          Microphone {mic === 'ready' ? 'on' : 'off'}
        </button>
        <p class="mic-note" aria-live="polite">
          {#if mic === 'asking'}
            Your browser is asking for permission…
          {:else if mic === 'ready'}
            Mic allowed. Recording starts when the game starts.
          {:else if mic === 'denied'}
            Microphone blocked, so no audio will be recorded. You can still play.
          {:else if mic === 'unsupported'}
            This browser can't record audio here, so no audio will be recorded. You can still play.
          {:else}
            Optional. Leave it off to play without audio.
          {/if}
        </p>
      </div>

      {#if phase === 'error'}
        <p class="error" role="alert">{errorText}</p>
      {/if}

      <button type="button" class="primary start" disabled={phase === 'starting' || mic === 'asking'} onclick={start}>
        {phase === 'starting' ? 'Starting…' : phase === 'error' ? 'Try again' : 'I agree, start playing'}
      </button>
    </section>
  {:else if phase === 'playing'}
    <header class="bar">
      <span class="label" title="Your tester label">{testerLabel}</span>
      {#if recording}
        <span class="rec" role="status"><span class="dot" aria-hidden="true"></span>Recording</span>
      {:else if consentAudio && hiddenPause}
        <span class="paused" role="status">Mic paused</span>
      {:else if consentAudio && limitReached}
        <span class="paused" role="status">Audio limit reached ({MAX_AUDIO_CHUNKS / 2} min)</span>
      {:else if mic === 'lost'}
        <span class="paused" role="status">Mic disconnected</span>
      {/if}
      <span class="spacer"></span>
      {#if consentAudio && !limitReached}
        <button type="button" class="small" onclick={toggleSessionMic} aria-pressed={recording}>
          {recording ? 'Mic off' : 'Mic on'}
        </button>
      {/if}
      <button type="button" class="small" onclick={() => finish('tester_ended')}>End</button>
    </header>
    <div class="game">
      <iframe
        bind:this={iframe}
        src={gameSrc}
        title="Game"
        allow="autoplay; fullscreen; gamepad"
        referrerpolicy="no-referrer"
        onload={postSession}
      ></iframe>
    </div>
    <p class="hint">Click the game first so it gets your keyboard. Esc quits the level and ends the session.</p>
  {:else}
    <section class="card" aria-live="polite">
      <p class="eyebrow">Session {testerLabel}</p>
      {#if phase === 'ending'}
        <h1>Saving your session…</h1>
        <p>Uploading the last bits. Please keep this tab open for a moment.</p>
      {:else}
        <h1>Thanks for playing!</h1>
        <p>Your session is saved{endReason === 'quit' ? ' (you quit the level)' : ''}. You can close this tab.</p>
      {/if}
      {#if consentAudio}
        <p class="meta">
          Audio chunks uploaded: {uploads.uploaded}{uploads.pending ? `, ${uploads.pending} pending` : ''}{uploads.failed
            ? `, ${uploads.failed} failed`
            : ''}
        </p>
      {/if}
    </section>
  {/if}
</main>

<style>
  main {
    max-width: 40rem;
    margin: 0 auto;
    padding: 1rem;
  }
  main.wide {
    max-width: 1280px;
  }
  .card {
    padding: 0.5rem 0 1rem;
  }
  .eyebrow {
    margin: 0;
    font: 600 0.75rem/1.2 var(--font-ui);
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--carmine);
  }
  h1 {
    margin: 0.25rem 0 0.75rem;
    font-size: 1.6rem;
    line-height: 1.2;
  }
  ul {
    padding-left: 1.1rem;
  }
  li {
    margin: 0.4rem 0;
  }
  .mic-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem;
    margin: 1.25rem 0;
    padding: 0.75rem;
    border: 1px solid var(--rule);
    border-radius: var(--radius);
  }
  .mic-note {
    flex: 1 1 14rem;
    margin: 0;
    font-size: 0.9rem;
    color: var(--ink-soft);
  }
  .switch {
    display: inline-flex;
    align-items: center;
    gap: 0.6rem;
  }
  .knob {
    width: 2.2rem;
    height: 1.25rem;
    border-radius: 999px;
    background: var(--rule);
    position: relative;
    transition: background 0.15s;
  }
  .knob::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: calc(1.25rem - 4px);
    height: calc(1.25rem - 4px);
    border-radius: 50%;
    background: var(--paper);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.3);
    transition: transform 0.15s;
  }
  .switch.on .knob {
    background: var(--carmine);
  }
  .switch.on .knob::after {
    transform: translateX(0.95rem);
  }
  .start {
    width: 100%;
  }
  .error {
    color: var(--carmine);
    background: var(--carmine-soft);
    padding: 0.6rem 0.75rem;
    border-radius: var(--radius);
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
    margin-bottom: 0.5rem;
    font-family: var(--font-ui);
  }
  .label {
    font-weight: 700;
    padding: 0.2rem 0.5rem;
    border-radius: var(--radius);
    background: var(--prussian-soft);
    color: var(--prussian);
  }
  .rec {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    font-weight: 700;
    color: var(--paper);
    background: var(--carmine);
    padding: 0.2rem 0.6rem;
    border-radius: 999px;
  }
  .dot {
    width: 0.55rem;
    height: 0.55rem;
    border-radius: 50%;
    background: var(--paper);
    animation: pulse 1.2s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      opacity: 0.35;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .dot {
      animation: none;
    }
  }
  .paused {
    color: var(--ink-soft);
    font-size: 0.9rem;
  }
  .spacer {
    flex: 1;
  }
  button.small {
    min-height: 36px;
    padding: 0.4rem 0.75rem;
  }
  .game {
    background: var(--game-bg);
    border-radius: var(--radius);
    overflow: hidden;
    aspect-ratio: 16 / 9;
    width: 100%;
  }
  iframe {
    display: block;
    width: 100%;
    height: 100%;
    border: 0;
  }
  .hint,
  .meta {
    font-size: 0.85rem;
    color: var(--ink-soft);
  }
</style>
