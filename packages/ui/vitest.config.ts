import { configDefaults, defineConfig } from 'vitest/config';

/* The axe scans in tests/ take seconds each when every workspace runs at once;
   the 5 s default times out under a full `npm test`, not on a slow component.
   scripts/checks/ holds the checks every app runs; their tests are node:test files the root
   `npm test` runs, not vitest suites. */
export default defineConfig({
  test: {
    testTimeout: 30_000,
    setupFiles: ['./tests/setup.ts'],
    exclude: [...configDefaults.exclude, 'scripts/checks/**'],
  },
});
