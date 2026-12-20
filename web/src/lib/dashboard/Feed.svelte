<script lang="ts">
  import type { FeedItem, FeedTab } from './feed.ts';
  import { clock } from './format.ts';

  let {
    tab = $bindable(),
    items,
    counts,
    filterLabel,
    onclear,
  }: {
    tab: FeedTab;
    items: FeedItem[];
    counts: { telemetry: number; thinkaloud: number };
    filterLabel: string | null;
    onclear: () => void;
  } = $props();

  const TABS: { value: FeedTab; label: string }[] = [
    { value: 'telemetry', label: 'Telemetry' },
    { value: 'thinkaloud', label: 'Think-aloud' },
  ];
</script>

<section class="feed" aria-label="Feed">
  <div class="tabs" role="tablist">
    {#each TABS as t (t.value)}
      <button
        type="button"
        role="tab"
        id="tab-{t.value}"
        aria-selected={tab === t.value}
        aria-controls="feed-list"
        class:active={tab === t.value}
        onclick={() => (tab = t.value)}>{t.label} <span class="count">{counts[t.value]}</span></button
      >
    {/each}
  </div>
  {#if filterLabel}
    <p class="filter">
      Filtered to {filterLabel}.
      <button type="button" class="link" onclick={onclear}>Show all</button>
    </p>
  {/if}
  <div id="feed-list" role="tabpanel" aria-labelledby="tab-{tab}">
  <ol>
    {#each items as item (item.id)}
      <li class:cited={item.cited} class="k-{item.kind}">
        <span class="who">{item.label}</span>
        <span class="time">{clock(item.t)}</span>
        <span class="text">{tab === 'thinkaloud' ? `“${item.text}”` : item.text}</span>
        {#if item.zone && tab === 'telemetry'}<span class="zone">{item.zone}</span>{/if}
      </li>
    {:else}
      <li class="empty">
        {tab === 'thinkaloud' ? 'No think-aloud lines here. Testers speak only if they turned the mic on.' : 'No events here.'}
      </li>
    {/each}
  </ol>
  </div>
</section>

<style>
  .tabs {
    display: flex;
    gap: 0.25rem;
    border-bottom: 1px solid var(--rule);
  }
  .tabs button {
    border: 0;
    border-bottom: 2px solid transparent;
    border-radius: 0;
    background: none;
    padding: 0.5rem 0.75rem;
  }
  .tabs button.active {
    border-bottom-color: var(--carmine);
  }
  .count {
    font-weight: 400;
    color: var(--ink-soft);
    font-variant-numeric: tabular-nums;
  }
  .filter {
    font: 0.85rem/1.3 var(--font-ui);
    background: var(--prussian-soft);
    color: var(--prussian);
    padding: 0.4rem 0.6rem;
    border-radius: var(--radius);
    margin: 0.5rem 0 0;
  }
  .link {
    border: 0;
    background: none;
    color: var(--prussian);
    text-decoration: underline;
    padding: 0 0.25rem;
    min-height: 0;
    font: inherit;
  }
  ol {
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: 26rem;
    overflow-y: auto;
    font: 0.85rem/1.35 var(--font-ui);
  }
  li {
    display: grid;
    grid-template-columns: 2.2rem 3.2rem 1fr auto;
    gap: 0.4rem;
    padding: 0.35rem 0.2rem;
    border-bottom: 1px solid var(--rule);
  }
  li.cited {
    background: var(--prussian-soft);
  }
  .who {
    font-weight: 700;
  }
  .time {
    color: var(--ink-soft);
    font-variant-numeric: tabular-nums;
  }
  .zone {
    color: var(--ink-soft);
    font-size: 0.75rem;
    text-align: right;
  }
  .k-death .text,
  .k-quit .text {
    color: var(--carmine);
    font-weight: 600;
  }
  .k-utterance .text {
    font-family: var(--font);
    font-style: italic;
  }
  .empty {
    display: block;
    color: var(--ink-soft);
    padding: 0.8rem 0.2rem;
  }
  @media (max-width: 480px) {
    li {
      grid-template-columns: 2rem 2.8rem 1fr;
    }
    .zone {
      grid-column: 3;
      text-align: left;
    }
  }
</style>
