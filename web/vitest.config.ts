// Unit tests for the dashboard's pure modules (src/lib/**). Plain Node: no SvelteKit plugin needed.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
});
