import { expect, it } from 'vitest'
import { shouldExcludeTemplatePath } from './template-path-exclusions'

it('keeps native qualification-only command entrypoints outside the scaffold', () => {
  expect(shouldExcludeTemplatePath('tasks/internal/qualification/native-engine-artifacts/verify.cjs')).toBe(true)
  expect(
    shouldExcludeTemplatePath('tasks/internal/qualification/native-engine-artifacts/playwright/checkout.spec.cjs'),
  ).toBe(true)
  expect(
    shouldExcludeTemplatePath('tasks/internal/qualification/native-engine-artifacts/selenium/checkout.test.cjs'),
  ).toBe(true)
  expect(shouldExcludeTemplatePath('src/app/not-found.tsx')).toBe(false)
})
