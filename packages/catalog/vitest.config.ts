import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    testTimeout: 20_000,
    hookTimeout: 20_000,
    include: ['src/**/*.{test,spec}.ts', 'test/**/*.{test,integration.test}.ts'],
    // Integration test files share the catalog test tenants and clean them
    // up in beforeEach; running files in parallel would let one file wipe
    // rows another is asserting on. Same reason as packages/financial.
    fileParallelism: false,
  },
});
