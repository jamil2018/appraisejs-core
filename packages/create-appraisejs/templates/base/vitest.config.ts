import path from 'path'
import { configDefaults, defineConfig } from 'vitest/config'

import suites from './scripts/lib/validation-suites.json'

const { sourceCustodySuites } = suites
const runPinnedSourceCustody = process.env.APPRAISE_PINNED_SOURCE_CUSTODY === '1'

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@locator-picker-companion': path.resolve(__dirname, './packages/locator-picker-companion/src'),
    },
  },
  test: {
    // Leave CPU for the real browser, supervisor and SQLite work started by integration tests.
    maxWorkers: process.env.GITHUB_ACTIONS === 'true' ? 2 : undefined,
    // Concurrent tests in one file each start Git processes. More than one per core only makes them all time out.
    maxConcurrency: process.env.GITHUB_ACTIONS === 'true' ? 2 : undefined,
    // Real browser and SQLite tests take 3 to 5 seconds on CI runners, so the default 5 second limit fails at random.
    testTimeout: process.env.GITHUB_ACTIONS === 'true' ? 15_000 : undefined,
    environment: 'node',
    reporters: ['default', './scripts/lib/validation-reporter.mjs'],
    setupFiles: ['./vitest.setup.ts'],
    exclude: [
      ...configDefaults.exclude,
      ...(runPinnedSourceCustody ? [] : sourceCustodySuites),
      // These suites require a fresh owned case and run through the M06 harness configs.
      ...suites.ownedSuites,
    ],
    include: runPinnedSourceCustody
      ? sourceCustodySuites
      : [
          'packages/cucumber-runtime/src/**/*.test.ts',
          'scripts/lib/**/*.test.ts',
          'src/services/**/*.test.ts',
          'src/app/**/*.test.ts',
          'src/app/**/*.test.tsx',
          'src/actions/**/*.test.ts',
          'src/lib/**/*.test.ts',
          'src/components/**/*.test.ts',
          'src/components/**/*.test.tsx',
        ],
  },
})
