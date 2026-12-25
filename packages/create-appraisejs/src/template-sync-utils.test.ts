import { extractModulePathFromAutomationFile, shouldExcludeTemplatePath } from '../../../src/lib/template-sync-utils.js'
import { describe, expect, it } from 'vitest'

describe('shouldExcludeTemplatePath', () => {
  it.each([
    'services/coordinator/quality-journey-service.test.ts',
    'services/coordinator/quality-journey-service.sqlite.integration.test.ts',
    'services/coordinator/quality-journey-outcome-source.sqlite.integration.test.ts.orig',
    'components/diagram/flow-diagram.test.tsx',
    'lib/native-compiler/checkout-click-v1.test-fixture.ts',
    'lib/runtime-capsule/fixtures/native-v4-playwright.json.gz',
    'test/m10-journey-fixture.ts',
  ])('keeps the repository test file %s out of generated apps', file => {
    expect(shouldExcludeTemplatePath(file)).toBe(true)
    expect(shouldExcludeTemplatePath(`src/${file}`)).toBe(true)
  })

  it('excludes script tests, browser suites and compiled test output', () => {
    for (const file of [
      'tests',
      'scripts/tests/m12-packed-install.test.mjs',
      'lib/dev-startup.test.ts',
      'e2e',
      'e2e/helpers/historical-checkout.ts',
      'selector-observation.test.js',
      'selector-observation.test.d.ts',
    ])
      expect(shouldExcludeTemplatePath(file)).toBe(true)
  })

  it.each([
    'services/coordinator/quality-journey-internal-worker-authority.ts',
    'services/test-run/test-run-service.ts',
    'app/(base)/test-suites/page.tsx',
    'actions/test-case/test-case-actions.ts',
    'lib/quality-journey/golden-fixtures.ts',
  ])('ships the application file %s', file => {
    expect(shouldExcludeTemplatePath(file)).toBe(false)
    expect(shouldExcludeTemplatePath(`src/${file}`)).toBe(false)
  })

  it('excludes report artifacts, plan artifacts, Graphify output, database files, and OS artifacts', () => {
    expect(shouldExcludeTemplatePath('automation/reports/logs/run.log')).toBe(true)
    expect(shouldExcludeTemplatePath('src/graphify-out/graph.json')).toBe(true)
    expect(shouldExcludeTemplatePath('prisma/graphify-out/GRAPH_REPORT.md')).toBe(true)
    expect(shouldExcludeTemplatePath('scripts/graphify-out/graph.html')).toBe(true)
    expect(shouldExcludeTemplatePath('prisma/dev.db')).toBe(true)
    expect(shouldExcludeTemplatePath('tsconfig.tsbuildinfo')).toBe(true)
    expect(shouldExcludeTemplatePath('automation/steps/.DS_Store')).toBe(true)
    expect(shouldExcludeTemplatePath('scripts/lib/managed-journey-isolated-launch.mjs')).toBe(true)
    expect(shouldExcludeTemplatePath('qualify-managed-journey-provider.mjs')).toBe(true)
    expect(shouldExcludeTemplatePath('src/lib/quality-journey/managed-worker-gateway.ts')).toBe(false)
    expect(
      shouldExcludeTemplatePath('src/services/coordinator/quality-journey-internal-scenario-automation-gateway.ts'),
    ).toBe(false)
    expect(shouldExcludeTemplatePath('src/services/coordinator/quality-journey-internal-discovery-gateway.ts')).toBe(
      false,
    )
  })

  it('keeps normal source files and config files', () => {
    expect(shouldExcludeTemplatePath('automation/features/base/login.feature')).toBe(false)
    expect(shouldExcludeTemplatePath('prisma/schema.prisma')).toBe(false)
    expect(shouldExcludeTemplatePath('package.json')).toBe(false)
  })
})

describe('extractModulePathFromAutomationFile', () => {
  it('derives locator module paths from automation locators', () => {
    expect(extractModulePathFromAutomationFile('/repo/automation/locators/base/login.json', '/repo', 'locators')).toBe(
      '/base',
    )
  })

  it('derives nested feature module paths from automation features', () => {
    expect(
      extractModulePathFromAutomationFile(
        '/repo/automation/features/users/admins/directors/login.feature',
        '/repo',
        'features',
      ),
    ).toBe('/users/admins/directors')
  })

  it('handles windows-style paths', () => {
    expect(
      extractModulePathFromAutomationFile(
        'C:\\repo\\automation\\locators\\users\\admins\\dashboard.json',
        'C:\\repo',
        'locators',
      ),
    ).toBe('/users/admins')
  })

  it('returns the root module for top-level feature files', () => {
    expect(extractModulePathFromAutomationFile('/repo/automation/features/login.feature', '/repo', 'features')).toBe(
      '/',
    )
  })
})
