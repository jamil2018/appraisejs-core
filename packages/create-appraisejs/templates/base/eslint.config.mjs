import nextCoreWebVitals from 'eslint-config-next/core-web-vitals'
import nextTypescript from 'eslint-config-next/typescript'

const eslintConfig = [
  ...nextCoreWebVitals,
  ...nextTypescript,
  {
    ignores: [
      'packages/cucumber-runtime/dist/**/*',
      'packages/locator-picker-companion/dist/**/*',
      'packages/appraisejs/dist/**/*',
      'packages/appraisejs/registry/**/*',
      'templates/**/*',
      'packages/create-appraisejs/templates/**/*',
    ],
  },
  {
    // Immutable retained native execution qualification artifacts and CommonJS verifier.
    // Keep all other rules enabled; these files must execute in their original format.
    files: [
      'tasks/internal/qualification/native-engine-artifacts/playwright/actions.cjs',
      'tasks/internal/qualification/native-engine-artifacts/playwright/checkout.spec.cjs',
      'tasks/internal/qualification/native-engine-artifacts/playwright/playwright.config.cjs',
      'tasks/internal/qualification/native-engine-artifacts/selenium/actions.cjs',
      'tasks/internal/qualification/native-engine-artifacts/selenium/checkout.test.cjs',
      'tasks/internal/qualification/native-engine-artifacts/verify.cjs',
    ],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['automation/steps/**/*.step.ts'],
    rules: {
      'no-duplicate-imports': 'error',
      'no-redeclare': 'error',
    },
  },
]

export default eslintConfig
