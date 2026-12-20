<script lang="ts">
  import type { DashboardResponse } from '@afterplay/shared';
  import { clock, seconds } from './format.ts';
  import type { MapModel } from './map.ts';

  let {
    model,
    image,
    imageUrl,
    focusLabel = null,
    dot = null,
  }: {
    model: MapModel;
    image: DashboardResponse['map']['image'];
    imageUrl: string | null;
    /** The replay tester: their path is drawn bright, the others recede. */
    focusLabel?: string | null;
    dot?: { x: number; y: number } | null;
  } = $props();

  let show = $state({ paths: true, heat: true, deaths: true, zones: true });
  const w = $derived(model.world);
  const u = $derived(model.unit);
  const estimated = $derived(model.zones.some((z) => z.estimated));
</script>

<div class="map-block">
  <fieldset class="layers">
    <legend class="sr-only">Map layers</legend>
    <label><input type="checkbox" bind:checked={show.paths} /><i class="sw sw-path"></i>Paths</label>
    <label><input type="checkbox" bind:checked={show.heat} /><i class="sw sw-heat"></i>Confusion heat (idle)</label>
    <label><input type="checkbox" bind:checked={show.deaths} /><i class="sw sw-death">✕</i>Deaths</label>
    <label><input type="checkbox" bind:checked={show.zones} /><i class="sw sw-zone"></i>Zones</label>
  </fieldset>

  <div class="scroller">
    <svg
      viewBox="{w.x} {w.y} {w.w} {w.h}"
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label="Level map: {model.paths.length} tester paths, {model.heat.length} idle spots, {model.deaths.length} deaths"
      style="aspect-ratio: {w.w} / {w.h}"
    >
      <defs>
        <radialGradient id="heat-glow">
          <stop offset="0%" stop-color="#f6b44c" stop-opacity="0.85" />
          <stop offset="55%" stop-color="#e2733a" stop-opacity="0.35" />
          <stop offset="100%" stop-color="#e2733a" stop-opacity="0" />
        </radialGradient>
      </defs>
      <rect x={w.x} y={w.y} width={w.w} height={w.h} fill="var(--game-bg)" />
      {#if imageUrl && image}
        <image href={imageUrl} x={w.x} y={w.y} width={w.w} height={w.h} preserveAspectRatio="none" opacity="0.9" />
      {/if}

      {#if show.zones}
        {#each model.zones as z (z.zoneId)}
          <g class="zone" class:hl={z.highlighted}>
            <rect
              x={z.rect.x}
              y={z.rect.y}
              width={z.rect.w}
              height={z.rect.h}
              stroke-width={(z.highlighted ? 3 : 1.25) * u}
              stroke-dasharray={z.estimated ? `${6 * u} ${5 * u}` : `${10 * u} ${4 * u}`}
            >
              <title>{z.name}{z.estimated ? ' (outline estimated from tester positions)' : ''}</title>
            </rect>
            <text x={z.rect.x + 6 * u} y={z.rect.y + 15 * u} font-size={12 * u}>{z.label}</text>
          </g>
        {/each}
      {/if}

      {#if show.heat}
        {#each model.heat as h, i (i)}
          <circle cx={h.x} cy={h.y} r={h.r} fill="url(#heat-glow)" class="heat">
            <title>{h.label} idle {seconds(h.sec)} at {clock(h.t)}</title>
          </circle>
        {/each}
      {/if}

      {#if show.paths}
        {#each model.paths as p (p.label)}
          <path
            d={p.d}
            class="path"
            class:focus={focusLabel === p.label}
            class:dim={focusLabel !== null && focusLabel !== p.label}
            stroke-width={(focusLabel === p.label ? 2.5 : 1.5) * u}
          >
            <title>{p.label} path</title>
          </path>
        {/each}
      {/if}

      {#if show.deaths}
        {#each model.deaths as d, i (i)}
          {@const s = 6 * u}
          <g class="death" transform="translate({d.x} {d.y})">
            <circle r={9 * u} class="hit" />
            <path d="M{-s} {-s} L{s} {s} M{s} {-s} L{-s} {s}" stroke-width={4.5 * u} class="ring" />
            <path d="M{-s} {-s} L{s} {s} M{s} {-s} L{-s} {s}" stroke-width={2 * u} class="x" />
            <title>{d.label} died{d.cause ? ` (${d.cause})` : ''} at {clock(d.t)}</title>
          </g>
        {/each}
      {/if}

      {#if dot}
        <circle cx={dot.x} cy={dot.y} r={7 * u} class="dot" stroke-width={2.5 * u} />
      {/if}
    </svg>
  </div>
  <p class="map-note">
    {#if !imageUrl}No level screenshot uploaded; plain map.{/if}
    {#if estimated}Dashed outlines are estimated from where testers walked.{/if}
    Hover a mark for details.
    <span class="swipe">Swipe the map sideways to see the whole level.</span>
  </p>
</div>

<style>
  .layers {
    display: flex;
    flex-wrap: wrap;
    gap: 0.3rem 1rem;
    border: 0;
    padding: 0;
    margin: 0 0 0.5rem;
    font: 0.85rem/1.2 var(--font-ui);
  }
  .layers label {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    min-height: 32px;
    cursor: pointer;
  }
  .layers input {
    accent-color: var(--prussian);
    margin: 0;
  }
  .sw {
    display: inline-grid;
    place-items: center;
    width: 18px;
    height: 12px;
    font-style: normal;
    font-size: 11px;
    font-weight: 700;
    border-radius: 2px;
    background: var(--game-bg);
  }
  .sw-path {
    background: linear-gradient(var(--game-bg) 45%, #e9e4d8 45% 60%, var(--game-bg) 60%);
  }
  .sw-heat {
    background: radial-gradient(circle, #f6b44c 0 35%, var(--game-bg) 75%);
  }
  .sw-death {
    color: #ff6b7d;
  }
  .sw-zone {
    border: 1px dashed #c9d3dc;
  }
  .scroller {
    overflow-x: auto;
    border-radius: var(--radius);
    background: var(--game-bg);
  }
  svg {
    display: block;
    width: 100%;
    min-width: 640px;
    height: auto;
  }
  .zone rect {
    fill: none;
    stroke: #c9d3dc;
    stroke-opacity: 0.55;
  }
  .zone text {
    fill: #dfe6ec;
    fill-opacity: 0.85;
    font-family: var(--font-ui);
    letter-spacing: 0.02em;
  }
  .zone.hl rect {
    stroke: #8fc1ea;
    stroke-opacity: 1;
    fill: #8fc1ea;
    fill-opacity: 0.08;
  }
  .zone.hl text {
    fill: #bfe0fa;
    font-weight: 700;
  }
  .heat {
    mix-blend-mode: screen;
  }
  .path {
    fill: none;
    stroke: #e9e4d8;
    stroke-opacity: 0.5;
    stroke-linejoin: round;
    stroke-linecap: round;
  }
  .path.focus {
    stroke: #ffffff;
    stroke-opacity: 1;
  }
  .path.dim {
    stroke-opacity: 0.18;
  }
  .death .hit {
    fill: transparent;
  }
  .death .ring {
    stroke: var(--game-bg);
    stroke-linecap: round;
  }
  .death .x {
    stroke: #ff6b7d;
    stroke-linecap: round;
  }
  .dot {
    fill: #ffffff;
    stroke: #8fc1ea;
  }
  .map-note {
    font: 0.75rem/1.4 var(--font-ui);
    color: var(--ink-soft);
    margin: 0.4rem 0 0;
  }
  .swipe {
    display: none;
  }
  @media (max-width: 700px) {
    .swipe {
      display: inline;
    }
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
</style>
