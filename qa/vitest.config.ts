import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['qa/garden.qa.ts'],
    testTimeout: 180000,
    hookTimeout: 30000,
    fileParallelism: false,
    unstubGlobals: true,
  },
});
