import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // settledHeapUsed() (tests/unit/settledHeap.ts) forces a GC before heap reads (T9.35).
    execArgv: ['--expose-gc'],
    include: ['tests/unit/**/*.test.ts', 'tests/balance/**/*.test.ts'],
  },
});
