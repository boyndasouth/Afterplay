<script lang="ts">
  import type { Decision, Finding, MapZone, TimelineResponse } from '@afterplay/shared';
  import { citedEvents, citedQuotes } from './feed.ts';
  import { clock, plural, seconds, zoneName } from './format.ts';

  let {
    finding,
    zones,
    timeline,
    maxSecondsLost,
    selected,
    saving,
    error,
    onselect,
    ondecide,
  }: {
    finding: Finding;
    zones: MapZone[];
    timeline: TimelineResponse | null;
    maxSecondsLost: number;
    selected: boolean;
    saving: boolean;
    error: string;
    onselect: () => void;
    ondecide: (d: Decision) => void;
  } = $props();

  const c = $derived(finding.cluster);
  const quotes = $derived(citedQuotes(finding, timeline));
  const events = $derived(citedEvents(finding, timeline, zones));
  const where = $derived(c.zoneId ? zoneName(c.zoneId, zones) : 'Unlabeled spot');
  const barPct = $derived(maxSecondsLost > 0 ? Math.max(2, (c.secondsLost / maxSecondsLost) * 100) : 0);
  const quoteCount = $derived(finding.citations.filter((id) => id.startsWith('utt_')).length);
  const eventCount = $derived(finding.citations.length - quoteCount);

  const BUTTONS: { value: Decision; label: string }[] = [
    { value: 'accepted', label: 'Accept' },
    { value: 'rejected', label: 'Reject' },
    { value: 'by_design', label: 'By design' },
  ];
  const DECIDED: Record<Decision, string> = { accepted: 'Accepted', rejected: 'Rejected', by_design: 'By design' };
</script>

<article class="card" class:selected aria-labelledby="t-{finding.id}">
  <button class="select" type="button" aria-pressed={selected} onclick={onselect}>
    <span class="meta">
      <span class="sev sev-{finding.severity}">{finding.severity}</span>
      <span>{c.testersAffected} of {c.sessionsTotal} {plural(c.sessionsTotal, 'tester', 'testers')}</span>
      <span>· {where}</span>
    </span>
    <span class="title" id="t-{finding.id}">{finding.title}</span>
    <span class="hint">{selected ? 'Showing its zone in the feed and map. Click to clear.' : 'Click to show in the feed and map'}</span>
  </button>

  <div class="bar" title="{seconds(c.secondsLost)} lost">
    <span class="track"><span class="fill" style="width: {barPct}%"></span></span>
    <span class="bar-label">{seconds(c.secondsLost)} lost</span>
  </div>

  <p class="summary">{finding.summary}</p>

  {#if quotes[0]}
    <blockquote>
      <p>“{quotes[0].text}”</p>
      <footer>{quotes[0].label} at {clock(quotes[0].t)}</footer>
    </blockquote>
  {/if}

  <dl>
    <dt>Possible cause</dt>
    <dd>{finding.possibleCause}</dd>
    <dt>Ask next time</dt>
    <dd>{finding.askNext}</dd>
    {#if c.sceneNode}
      <dt>Scene node</dt>
      <dd><code>{c.sceneNode}</code></dd>
    {/if}
  </dl>

  <details>
    <summary>
      Evidence: {eventCount} {plural(eventCount, 'event', 'events')}{quoteCount ? `, ${quoteCount} ${plural(quoteCount, 'quote', 'quotes')}` : ''}
    </summary>
    <ul class="evidence">
      {#each events as e (e.id)}
        <li><span class="who">{e.label} {clock(e.t)}</span> {e.text}{e.zone ? ` · ${e.zone}` : ''}</li>
      {/each}
      {#each quotes as q, i (i)}
        <li><span class="who">{q.label} {clock(q.t)}</span> “{q.text}”</li>
      {/each}
    </ul>
    <p class="provenance">
      {finding.usedTemplate ? 'Stats template (the model text failed validation)' : finding.model.replace(/^@cf\//, '')} · {finding.promptVersion}
    </p>
  </details>

  <div class="decide" role="group" aria-label="Decision on this finding">
    {#each BUTTONS as b (b.value)}
      <button
        type="button"
        class="decision"
        class:on={finding.decision?.decision === b.value}
        aria-pressed={finding.decision?.decision === b.value}
        disabled={saving}
        onclick={() => ondecide(b.value)}>{b.label}</button
      >
    {/each}
  </div>
  {#if finding.decision}
    <p class="decided">
      {DECIDED[finding.decision.decision]} on {new Date(finding.decision.decidedAt).toLocaleDateString()}
      {#if finding.decision.stale}
        <span class="stale">Evidence changed since this decision: {c.testersAffected} {plural(c.testersAffected, 'tester', 'testers')} affected now.</span>
      {/if}
    </p>
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
</article>

<style>
  .card {
    border-top: 1px solid var(--rule);
    padding: 1rem 0 1.25rem;
  }
  .card.selected {
    box-shadow: inset 3px 0 0 var(--prussian);
    padding-left: 0.85rem;
    background: linear-gradient(to right, var(--prussian-soft), transparent 40%);
  }
  .select {
    display: block;
    width: 100%;
    text-align: left;
    border: 0;
    padding: 0;
    background: none;
    font: inherit;
    min-height: 0;
    cursor: pointer;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
    align-items: center;
    font: 0.8rem/1.3 var(--font-ui);
    color: var(--ink-soft);
  }
  .sev {
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    font-size: 0.7rem;
    padding: 0.15rem 0.4rem;
    border-radius: 3px;
    border: 1px solid currentColor;
  }
  .sev-high {
    background: var(--carmine);
    border-color: var(--carmine);
    color: var(--paper);
  }
  .sev-medium {
    color: var(--carmine);
  }
  .sev-low {
    color: var(--ink-soft);
  }
  .title {
    display: block;
    font-size: 1.2rem;
    font-weight: 600;
    line-height: 1.25;
    margin: 0.35rem 0 0.15rem;
  }
  .hint {
    font: 0.75rem/1.2 var(--font-ui);
    color: var(--ink-soft);
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    margin: 0.7rem 0 0.2rem;
  }
  .track {
    flex: 1;
    height: 8px;
    background: var(--rule);
    border-radius: 4px;
  }
  .fill {
    display: block;
    height: 100%;
    background: var(--carmine);
    border-radius: 4px;
  }
  .bar-label {
    font: 600 0.8rem/1 var(--font-ui);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .summary {
    margin: 0.6rem 0;
  }
  blockquote {
    margin: 0.75rem 0;
    padding: 0.1rem 0 0.1rem 0.9rem;
    border-left: 2px solid var(--carmine);
    font-style: italic;
  }
  blockquote p {
    margin: 0;
  }
  blockquote footer {
    font: normal 0.8rem/1.3 var(--font-ui);
    color: var(--ink-soft);
    margin-top: 0.2rem;
  }
  dl {
    margin: 0.6rem 0;
  }
  dt {
    font: 700 0.7rem/1.2 var(--font-ui);
    text-transform: uppercase;
    letter-spacing: 0.07em;
    color: var(--ink-soft);
    margin-top: 0.6rem;
  }
  dd {
    margin: 0.15rem 0 0;
  }
  code {
    font: 0.85rem/1.3 ui-monospace, Consolas, monospace;
    background: #f4f2ee;
    padding: 0.1rem 0.3rem;
    border-radius: 3px;
    overflow-wrap: anywhere;
  }
  details {
    margin: 0.6rem 0;
    font-family: var(--font-ui);
    font-size: 0.85rem;
  }
  summary {
    cursor: pointer;
    color: var(--prussian);
    font-weight: 600;
  }
  .evidence {
    list-style: none;
    padding: 0;
    margin: 0.5rem 0;
  }
  .evidence li {
    padding: 0.2rem 0;
    border-bottom: 1px dotted var(--rule);
  }
  .who {
    font-variant-numeric: tabular-nums;
    color: var(--ink-soft);
    margin-right: 0.3rem;
  }
  .provenance {
    color: var(--ink-soft);
    font-size: 0.75rem;
  }
  .decide {
    display: flex;
    gap: 0.4rem;
    flex-wrap: wrap;
    margin-top: 0.8rem;
  }
  .decision {
    flex: 1 1 6rem;
  }
  .decision.on {
    background: var(--ink);
    color: var(--paper);
  }
  .decided {
    font: 0.8rem/1.4 var(--font-ui);
    color: var(--ink-soft);
    margin: 0.5rem 0 0;
  }
  .stale {
    display: block;
    color: var(--carmine);
    font-weight: 600;
  }
  .error {
    color: var(--carmine);
    font: 0.85rem/1.3 var(--font-ui);
  }
</style>
