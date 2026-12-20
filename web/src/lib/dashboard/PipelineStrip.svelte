<script lang="ts">
  import type { Stage } from './pipeline.ts';

  let { stages, note }: { stages: Stage[]; note: string | null } = $props();

  const ICON: Record<Stage['state'], string> = {
    done: '✓',
    running: '●',
    pending: '○',
    waiting: '◷',
    failed: '!',
    idle: '–',
  };
  const STATE: Record<Stage['state'], string> = {
    done: 'done',
    running: 'running',
    pending: 'queued',
    waiting: 'waiting',
    failed: 'failed',
    idle: 'not started',
  };
</script>

<section aria-label="Pipeline status">
  <ol class="strip">
    {#each stages as s (s.key)}
      <li class="s-{s.state}">
        <span class="icon" aria-hidden="true">{ICON[s.state]}</span>
        <span class="label">{s.label} <span class="sr">({STATE[s.state]})</span></span>
        <span class="detail">{s.detail}</span>
      </li>
    {/each}
  </ol>
  {#if note}<p class="note">{note}</p>{/if}
</section>

<style>
  .strip {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    border: 1px solid var(--rule);
    border-radius: var(--radius);
    font: 0.8rem/1.3 var(--font-ui);
  }
  li {
    display: grid;
    grid-template-columns: 1.3rem 1fr;
    column-gap: 0.3rem;
    padding: 0.5rem 0.6rem;
    border-left: 1px solid var(--rule);
  }
  li:first-child {
    border-left: 0;
  }
  .icon {
    grid-row: span 2;
    font-weight: 700;
    text-align: center;
  }
  .label {
    font-weight: 700;
  }
  .detail {
    color: var(--ink-soft);
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
  .s-done .icon {
    color: var(--prussian);
  }
  .s-running .icon {
    color: var(--prussian);
    animation: pulse 1.4s ease-in-out infinite;
  }
  .s-waiting {
    background: #fbf6e9;
  }
  .s-waiting .icon {
    color: #8a5a00;
  }
  .s-failed {
    background: var(--carmine-soft);
  }
  .s-failed .icon,
  .s-failed .detail {
    color: var(--carmine);
  }
  .s-idle .icon,
  .s-idle .label {
    color: var(--ink-soft);
  }
  .note {
    font: 0.8rem/1.3 var(--font-ui);
    color: var(--ink-soft);
    margin: 0.4rem 0 0;
  }
  @keyframes pulse {
    50% {
      opacity: 0.35;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .s-running .icon {
      animation: none;
    }
  }
  @media (max-width: 720px) {
    .strip {
      grid-template-columns: 1fr;
    }
    li {
      border-left: 0;
      border-top: 1px solid var(--rule);
      grid-template-columns: 1.3rem 9rem 1fr;
    }
    li:first-child {
      border-top: 0;
    }
    .icon {
      grid-row: auto;
    }
  }
</style>
