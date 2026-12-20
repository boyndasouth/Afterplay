<script lang="ts">
  // Asks for the owner token once. method="post" + preventDefault: the token can never end up in
  // the URL, even if the script fails. The parent stores it in sessionStorage only.
  let { message = '', onsubmit }: { message?: string; onsubmit: (token: string) => boolean } = $props();

  let value = $state('');
  let invalid = $state(false);

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    invalid = !onsubmit(value);
    value = '';
  }
</script>

<form class="gate" method="post" autocomplete="off" onsubmit={submit}>
  <p class="eyebrow">Afterplay dashboard</p>
  <h1>Owner token</h1>
  <p>
    Paste the owner token you got when this playtest was created. It stays in this browser tab only (session storage)
    and is cleared when you close the tab.
  </p>
  {#if message}<p class="warn" role="alert">{message}</p>{/if}
  {#if invalid}<p class="warn" role="alert">That doesn't look like an owner token.</p>{/if}
  <label for="owner-token">Token</label>
  <!-- svelte-ignore a11y_autofocus -->
  <input
    id="owner-token"
    name="owner-token"
    type="password"
    autocomplete="off"
    spellcheck="false"
    autocapitalize="off"
    required
    autofocus
    bind:value
  />
  <button class="primary" type="submit">Open dashboard</button>
</form>

<style>
  .gate {
    max-width: 30rem;
    margin: 12vh auto 0;
    padding: 1rem;
  }
  h1 {
    margin: 0.25rem 0 0.5rem;
    font-size: 1.6rem;
  }
  label {
    display: block;
    font: 600 0.8rem/1.2 var(--font-ui);
    margin: 1rem 0 0.35rem;
  }
  input {
    width: 100%;
    font: 1rem/1.2 ui-monospace, Consolas, monospace;
    padding: 0.6rem 0.7rem;
    border: 1px solid var(--ink);
    border-radius: var(--radius);
    margin-bottom: 0.9rem;
  }
  .warn {
    color: var(--carmine);
    font-family: var(--font-ui);
    font-size: 0.9rem;
  }
</style>
