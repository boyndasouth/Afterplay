<script lang="ts">
  import type { Snippet } from 'svelte';
  import styles from '../app.css?url';

  let { children }: { children: Snippet } = $props();
</script>

<svelte:head>
  <link rel="stylesheet" href={styles} />
</svelte:head>

{@render children()}
