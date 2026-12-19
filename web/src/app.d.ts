// Ambient types (a script file, not a module). See https://svelte.dev/docs/kit/types#app.d.ts
declare namespace App {}

interface ImportMetaEnv {
  /** Base URL of the API Worker, e.g. http://localhost:8787. */
  readonly VITE_AFTERPLAY_API?: string;
}
