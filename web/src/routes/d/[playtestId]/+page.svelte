<script lang="ts">
  // Designer dashboard (SPEC §11). Reads findings, sessions, figures, map and timeline from the API;
  // the only write is a decision on a finding. It never generates or suggests anything itself.
  import { onDestroy, onMount } from 'svelte';
  import type { DashboardResponse, Decision, Finding, FindingsResponse, TimelineResponse } from '@afterplay/shared';
  import { DashboardApiError, getDashboard, getFindings, getMapImageUrl, getTimeline, putDecision } from '#lib/dashboard/client.ts';
  import { buildFeed, filterFor, type FeedTab } from '#lib/dashboard/feed.ts';
  import { clock, plural, seconds, zoneName } from '#lib/dashboard/format.ts';
  import { buildMap } from '#lib/dashboard/map.ts';
  import { pipelineStrip } from '#lib/dashboard/pipeline.ts';
  import { linesBy, positionAt, respawnTimes, sessionLength } from '#lib/dashboard/replay.ts';
  import { decisionTally, headline } from '#lib/dashboard/summary.ts';
  import { forgetToken, readToken, saveToken, sessionStore } from '#lib/dashboard/token.ts';
  import Feed from '#lib/dashboard/Feed.svelte';
  import FindingCard from '#lib/dashboard/FindingCard.svelte';
  import LevelMap from '#lib/dashboard/LevelMap.svelte';
  import PipelineStrip from '#lib/dashboard/PipelineStrip.svelte';
  import TokenGate from '#lib/dashboard/TokenGate.svelte';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  const playtestId = $derived(data.playtestId);
  const store = sessionStore();

  let token = $state<string | null>(null);
  let ready = $state(false);
  let gateMessage = $state('');
  let loading = $state(false);
  let loadError = $state('');
  let findings = $state<FindingsResponse | null>(null);
  let dash = $state<DashboardResponse | null>(null);
  let timeline = $state<TimelineResponse | null>(null);
  let imageUrl = $state<string | null>(null);
  let selectedId = $state<string | null>(null);
  let feedTab = $state<FeedTab>('telemetry');
  let savingId = $state<string | null>(null);
  let decisionErrors = $state<Record<string, string>>({});

  // Replay scrubber
  let replayLabel = $state('');
  let replayT = $state(0);
  let playing = $state(false);
  let timer: ReturnType<typeof setInterval> | null = null;

  const zones = $derived(dash?.map.zones ?? []);
  const list = $derived(findings?.findings ?? []);
  const selected = $derived(list.find((f) => f.id === selectedId) ?? null);
  const tally = $derived(decisionTally(list));
  const head = $derived(headline(list, (id) => zoneName(id, zones) ?? id, timeline));
  const strip = $derived(dash && findings ? pipelineStrip(dash.sessions, findings) : null);
  const maxLost = $derived(list.reduce((m, f) => Math.max(m, f.cluster.secondsLost), 0));
  const filter = $derived(filterFor(selected));
  const feedItems = $derived(buildFeed(timeline, feedTab, filter, zones));
  const feedCounts = $derived({
    telemetry: buildFeed(timeline, 'telemetry', filter, zones).length,
    thinkaloud: buildFeed(timeline, 'thinkaloud', filter, zones).length,
  });
  const filterLabel = $derived(
    selected ? (selected.cluster.zoneId ? (zoneName(selected.cluster.zoneId, zones) ?? '') : 'the unlabeled spot’s evidence') : null,
  );
  const mapModel = $derived(dash ? buildMap(dash.map, timeline, selected?.cluster.zoneId ?? null) : null);
  const replaySessions = $derived(timeline?.sessions.filter((s) => s.positions.length > 0 || s.utterances.length > 0) ?? []);
  const replaySession = $derived(replaySessions.find((s) => s.label === replayLabel) ?? null);
  const replayMax = $derived(replaySession ? Math.ceil(sessionLength(replaySession)) : 0);
  const replayDot = $derived(replaySession ? positionAt(replaySession.positions, replayT, respawnTimes(replaySession)) : null);
  const replayLines = $derived(replaySession ? linesBy(replaySession, replayT) : []);
  const fig = $derived(dash?.figures ?? null);

  onMount(() => {
    token = readToken(store, playtestId);
    ready = true;
    if (token) void load(token);
  });

  onDestroy(() => {
    stopReplay();
    if (imageUrl) URL.revokeObjectURL(imageUrl);
  });

  function onToken(input: string): boolean {
    const t = saveToken(store, playtestId, input);
    if (!t) return false;
    gateMessage = '';
    token = t;
    void load(t);
    return true;
  }

  function signOut(message = ''): void {
    forgetToken(store, playtestId);
    token = null;
    gateMessage = message;
    findings = null;
    dash = null;
    timeline = null;
    stopReplay();
  }

  async function load(tok: string): Promise<void> {
    loading = true;
    loadError = '';
    try {
      const [f, d, tl] = await Promise.all([getFindings(playtestId, tok), getDashboard(playtestId, tok), getTimeline(playtestId, tok)]);
      findings = f;
      dash = d;
      timeline = tl;
      if (!tl.sessions.some((s) => s.label === replayLabel)) {
        replayLabel = tl.sessions.find((s) => s.positions.length > 0)?.label ?? '';
        replayT = 0;
      }
      if (selectedId && !f.findings.some((x) => x.id === selectedId)) selectedId = null;
      const url = d.map.image ? await getMapImageUrl(playtestId, tok) : null;
      if (imageUrl) URL.revokeObjectURL(imageUrl);
      imageUrl = url;
    } catch (err) {
      if (err instanceof DashboardApiError && err.status === 401) {
        signOut("That token doesn't open this playtest. Check you copied the whole owner token.");
      } else {
        loadError = err instanceof Error ? err.message : 'Could not load the dashboard.';
      }
    } finally {
      loading = false;
    }
  }

  async function decide(f: Finding, decision: Decision): Promise<void> {
    if (!token || !findings) return;
    savingId = f.id;
    decisionErrors = { ...decisionErrors, [f.id]: '' };
    try {
      const res = await putDecision(f.id, token, { decision });
      if (findings) {
        findings = { ...findings, findings: findings.findings.map((x) => (x.id === f.id ? { ...x, decision: res.decision } : x)) };
      }
    } catch (err) {
      if (err instanceof DashboardApiError && err.status === 401) signOut('Your token was not accepted. Enter it again.');
      else decisionErrors = { ...decisionErrors, [f.id]: 'The decision was not saved. Try again.' };
    } finally {
      savingId = null;
    }
  }

  function toggleSelect(f: Finding): void {
    selectedId = selectedId === f.id ? null : f.id;
  }

  function stopReplay(): void {
    playing = false;
    if (timer) clearInterval(timer);
    timer = null;
  }

  function togglePlay(): void {
    if (playing) return stopReplay();
    if (replayT >= replayMax) replayT = 0;
    playing = true;
    // 4x speed, 10 updates a second.
    timer = setInterval(() => {
      replayT = Math.min(replayMax, replayT + 0.4);
      if (replayT >= replayMax) stopReplay();
    }, 100);
  }
</script>

<svelte:head>
  <title>{dash?.playtest.game ?? 'Playtest'} · Afterplay dashboard</title>
</svelte:head>

{#if !ready}
  <main class="dash"><p class="muted">Loading…</p></main>
{:else if !token}
  <TokenGate message={gateMessage} onsubmit={onToken} />
{:else}
  <main class="dash">
    <header class="top">
      <div>
        <p class="eyebrow">Afterplay · playtest dashboard</p>
        <h1>{dash?.playtest.game ?? 'Playtest'}{#if dash?.playtest.build}{" "}<span class="build">build {dash.playtest.build}</span>{/if}</h1>
        <p class="ids">
          <code>{playtestId}</code>
          {#if dash}· {dash.sessions.length} {plural(dash.sessions.length, 'session', 'sessions')}{/if}
        </p>
      </div>
      <div class="side">
        <ul class="tally" aria-label="Decisions">
          <li><b>{tally.accepted}</b> accepted</li>
          <li><b>{tally.rejected}</b> rejected</li>
          <li><b>{tally.by_design}</b> by design</li>
          <li class:open={tally.open > 0}><b>{tally.open}</b> open</li>
        </ul>
        <div class="actions">
          <button type="button" onclick={() => token && load(token)} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
          <button type="button" onclick={() => signOut()}>Forget token</button>
        </div>
      </div>
    </header>

    {#if loadError}<p class="error" role="alert">{loadError}</p>{/if}

    {#if findings && dash}
      <section class="headline" aria-label="Headline">
        <p class="eyebrow">Top finding</p>
        <p class="big">{head}</p>
      </section>

      {#if strip}<PipelineStrip stages={strip.stages} note={strip.note} />{/if}

      <div class="grid">
        <div class="col-main">
          <section aria-labelledby="h-map">
            <h2 id="h-map">Map</h2>
            {#if mapModel}
              <LevelMap model={mapModel} image={dash.map.image} {imageUrl} focusLabel={replayDot ? replayLabel : null} dot={replayDot} />
            {:else}
              <p class="muted">No positions recorded yet.</p>
            {/if}
          </section>

          {#if replaySessions.length > 0}
            <section class="replay" aria-labelledby="h-replay">
              <h2 id="h-replay">Replay</h2>
              <div class="replay-row">
                <label>
                  <span class="sr">Tester</span>
                  <select
                    bind:value={replayLabel}
                    onchange={() => {
                      stopReplay();
                      replayT = 0;
                    }}
                  >
                    {#each replaySessions as s (s.label)}<option value={s.label}>{s.label}</option>{/each}
                  </select>
                </label>
                <button type="button" class="play" onclick={togglePlay} aria-label={playing ? 'Pause' : 'Play'}>{playing ? '❚❚' : '▶'}</button>
                <input
                  type="range"
                  min="0"
                  max={replayMax}
                  step="0.1"
                  bind:value={replayT}
                  oninput={stopReplay}
                  aria-label="Session time"
                  aria-valuetext={clock(replayT)}
                />
                <span class="time">{clock(replayT)} / {clock(replayMax)}</span>
              </div>
              <ol class="lines" aria-live="polite">
                {#each replayLines as l (l.id)}
                  <li class:current={l.current}><span class="time">{clock(l.t)}</span> “{l.text}”</li>
                {:else}
                  <li class="muted">{replaySession?.utterances.length ? 'Nothing said yet at this point.' : 'No think-aloud for this tester.'}</li>
                {/each}
              </ol>
            </section>
          {/if}

          <section aria-labelledby="h-feed">
            <h2 id="h-feed">Feed</h2>
            <Feed bind:tab={feedTab} items={feedItems} counts={feedCounts} {filterLabel} onclear={() => (selectedId = null)} />
          </section>
        </div>

        <div class="col-side">
          {#if fig}
            <section aria-labelledby="h-fig">
              <h2 id="h-fig">Key figures</h2>
              <dl class="figures">
                <div><dt>Finished</dt><dd>{fig.finished}{" "}<small>of {fig.sessions}</small></dd></div>
                <div><dt>Quit</dt><dd>{fig.quit}</dd></div>
                <div><dt>Deaths</dt><dd>{fig.deaths}</dd></div>
                <div>
                  <dt>Median finish</dt>
                  <dd>{fig.medianFinishSec === null ? '–' : clock(fig.medianFinishSec)}</dd>
                </div>
                <div><dt>Seconds stuck</dt><dd>{seconds(fig.secondsStuck)}</dd></div>
              </dl>
            </section>
          {/if}

          <section aria-labelledby="h-findings">
            <h2 id="h-findings">Findings <span class="muted">({list.length})</span></h2>
            {#each list as f (f.id)}
              <FindingCard
                finding={f}
                {zones}
                {timeline}
                maxSecondsLost={maxLost}
                selected={selectedId === f.id}
                saving={savingId === f.id}
                error={decisionErrors[f.id] ?? ''}
                onselect={() => toggleSelect(f)}
                ondecide={(d) => decide(f, d)}
              />
            {:else}
              <p class="muted">No findings yet. They appear here after a synthesis run finishes.</p>
            {/each}
          </section>
        </div>
      </div>
    {:else if loading}
      <p class="muted">Loading playtest…</p>
    {/if}
  </main>
{/if}

<style>
  .dash {
    max-width: 1320px;
    margin: 0 auto;
    padding: 1.25rem 1.25rem 3rem;
  }
  .eyebrow {
    margin: 0;
    font: 600 0.72rem/1.2 var(--font-ui);
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--carmine);
  }
  .top {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 1rem;
    flex-wrap: wrap;
    border-bottom: 2px solid var(--ink);
    padding-bottom: 0.75rem;
  }
  h1 {
    margin: 0.2rem 0 0.1rem;
    font-size: 1.9rem;
    line-height: 1.15;
  }
  .build {
    font-weight: 400;
    color: var(--ink-soft);
    font-size: 1.1rem;
  }
  .ids {
    margin: 0;
    font: 0.8rem/1.3 var(--font-ui);
    color: var(--ink-soft);
  }
  .ids code {
    font-family: ui-monospace, Consolas, monospace;
    overflow-wrap: anywhere;
  }
  .side {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 0.5rem;
  }
  .tally {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 0.9rem;
    list-style: none;
    margin: 0;
    padding: 0;
    font: 0.85rem/1.2 var(--font-ui);
  }
  .tally b {
    font-size: 1.05rem;
    font-variant-numeric: tabular-nums;
  }
  .tally .open b {
    color: var(--carmine);
  }
  .actions {
    display: flex;
    gap: 0.4rem;
  }
  .actions button {
    min-height: 36px;
    padding: 0.4rem 0.75rem;
    font-size: 0.8rem;
  }
  .headline {
    margin: 1.25rem 0 1rem;
  }
  .big {
    margin: 0.2rem 0 0;
    font-size: clamp(1.5rem, 3.2vw, 2.3rem);
    line-height: 1.15;
    font-weight: 600;
  }
  .grid {
    display: grid;
    grid-template-columns: minmax(0, 1.7fr) minmax(0, 1fr);
    gap: 2rem;
    margin-top: 1.25rem;
  }
  h2 {
    font-size: 1rem;
    font-family: var(--font-ui);
    text-transform: uppercase;
    letter-spacing: 0.06em;
    margin: 1.25rem 0 0.5rem;
  }
  .col-main > section:first-child h2,
  .col-side > section:first-child h2 {
    margin-top: 0;
  }
  .figures {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(7.5rem, 1fr));
    gap: 0.5rem;
    margin: 0;
  }
  .figures div {
    border: 1px solid var(--rule);
    border-radius: var(--radius);
    padding: 0.55rem 0.7rem;
  }
  .figures dt {
    font: 600 0.72rem/1.2 var(--font-ui);
    color: var(--ink-soft);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  .figures dd {
    margin: 0.2rem 0 0;
    font-size: 1.6rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    line-height: 1.1;
  }
  .figures small {
    font-size: 0.9rem;
    font-weight: 400;
    color: var(--ink-soft);
  }
  .replay-row {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    flex-wrap: wrap;
  }
  .replay-row select {
    font: 600 0.9rem/1 var(--font-ui);
    padding: 0.5rem;
    min-height: 40px;
    border: 1px solid var(--ink);
    border-radius: var(--radius);
    background: var(--paper);
  }
  .play {
    min-height: 40px;
    width: 44px;
    padding: 0;
  }
  .replay-row input[type='range'] {
    flex: 1 1 12rem;
    accent-color: var(--prussian);
  }
  .time {
    font: 0.8rem/1.2 var(--font-ui);
    font-variant-numeric: tabular-nums;
    color: var(--ink-soft);
  }
  .lines {
    list-style: none;
    padding: 0;
    margin: 0.5rem 0 0;
    min-height: 2rem;
  }
  .lines li {
    padding: 0.2rem 0;
    color: var(--ink-soft);
    font-style: italic;
  }
  .lines li.current {
    color: var(--ink);
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
  .muted {
    color: var(--ink-soft);
    font-weight: 400;
  }
  .error {
    color: var(--carmine);
    font-family: var(--font-ui);
  }
  @media (max-width: 960px) {
    .grid {
      grid-template-columns: minmax(0, 1fr);
    }
    .col-side {
      order: -1;
    }
  }
  @media (max-width: 560px) {
    .dash {
      padding: 0.9rem 0.75rem 2rem;
    }
    .side {
      align-items: flex-start;
    }
    h1 {
      font-size: 1.5rem;
    }
  }
</style>
