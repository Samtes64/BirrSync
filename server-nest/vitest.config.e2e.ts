import { defineConfig } from 'vitest/config';

// End-to-end tests need a disposable Postgres: TEST_DATABASE_URL (the suite creates and drops its own schema data).
export default defineConfig({
  test: { globals: true, root: './', include: ['test/**/*.e2e-spec.ts'], fileParallelism: false, testTimeout: 30_000, hookTimeout: 60_000 },
});
