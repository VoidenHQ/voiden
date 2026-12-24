import { defineConfig } from 'vitest/config';

// `yarn test` from the root runs everything. The UI needs its own config (jsdom, the `@/` alias);
// the rest runs in plain Node.
export default defineConfig({
  test: {
    projects: [
      'apps/ui',
      {
        test: {
          name: 'node',
          include: ['apps/electron/src/**/*.test.ts', 'packages/*/src/**/*.test.ts'],
        },
      },
    ],
  },
});
