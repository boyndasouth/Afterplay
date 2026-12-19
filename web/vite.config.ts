import adapter from '@sveltejs/adapter-cloudflare';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    sveltekit({
      // adapter-cloudflare 10 builds a Worker with static assets (Pages is no longer a target).
      adapter: adapter(),
      compilerOptions: { runes: true },
    }),
  ],
  // Must match an entry in api/wrangler.toml WEB_ORIGINS (CORS + postMessage allowlist).
  server: { port: 5173, strictPort: true },
});
