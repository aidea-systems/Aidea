import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    testTimeout: 20_000,
    hookTimeout: 20_000,
    include: ['src/**/*.{test,spec}.ts', 'test/**/*.{test,integration.test}.ts'],
    // Integration tests share fixtures (test tenants, cleanup of legal_entities
    // and parties). Running test files in parallel causes one file's beforeEach
    // to wipe rows another file is in the middle of asserting on, and in the
    // bootstrap path that materializes as unique-constraint violations on
    // shared OIBs. Serialize files; tests within a file remain ordered.
    fileParallelism: false,
  },
});
