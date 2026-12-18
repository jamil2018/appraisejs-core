import { extractModulePathFromAutomationFile, shouldExcludeTemplatePath } from '../../../src/lib/template-sync-utils.js'
import { describe, expect, it } from 'vitest'

describe('shouldExcludeTemplatePath', () => {
  it('keeps the offline Claude worker experiment out of generated apps', () => {
    for (const prefix of ['', 'src/']) {
      expect(shouldExcludeTemplatePath(prefix + 'services/provider-connection/claude-worker-prototype.test.ts')).toBe(
        true,
      )
      expect(shouldExcludeTemplatePath(prefix + 'services/provider-connection/claude-executable-digest.ts')).toBe(false)
    }
  })
  it.each([
    'src/lib/native-compiler/read-only-search-capsule.integration.test.ts',
    'src/lib/native-compiler/read-only-search.integration.test.ts',
    'src/services/coordinator/read-only-search-product-custody.sqlite.integration.test.ts',
    'src/services/coordinator/read-only-search-product-restart.integration.test.ts',
  ])('excludes repository search research case %s from the scaffold', file => {
    expect(shouldExcludeTemplatePath(file)).toBe(true)
    expect(shouldExcludeTemplatePath(file.slice('src/'.length))).toBe(true)
  })

  it('keeps offline composition dependencies portable while retaining cross-package harness exclusions', () => {
    for (const prefix of ['', 'src/']) {
      for (const name of [
        'services/coordinator/quality-journey-internal-worker-authority.ts',
        'services/coordinator/quality-journey-internal-triage-gateway.ts',
        'services/coordinator/quality-journey-offline-provider-composition.ts',
        'services/coordinator/quality-journey-assignment-custody-service.ts',
      ])
        expect(shouldExcludeTemplatePath(prefix + name)).toBe(false)
      for (const name of [
        'lib/quality-journey/managed-worker-gateway.test.ts',
        'test/m10-journey-fixture.ts',
        'services/coordinator/quality-journey-offline-role-lifecycle.sqlite.integration.test.ts',
      ])
        expect(shouldExcludeTemplatePath(prefix + name)).toBe(true)
    }
  })

  it('excludes the producer-only M12 packed-install proof from generated apps', () => {
    expect(shouldExcludeTemplatePath('scripts/tests/m12-packed-install.test.mjs')).toBe(true)
  })

  it('excludes the checkout pilot that imports producer-only M10 fixtures', () => {
    for (const prefix of ['', 'e2e/']) {
      expect(shouldExcludeTemplatePath(prefix + 'chat-first-checkout-pilot.spec.ts')).toBe(true)
      expect(shouldExcludeTemplatePath(prefix + 'helpers/chat-first-checkout-pilot-fixture.ts')).toBe(true)
      expect(shouldExcludeTemplatePath(prefix + 'helpers/packaged-receipt-server.ts')).toBe(true)
      expect(shouldExcludeTemplatePath(prefix + 'helpers/packaged-receipt-recovery.ts')).toBe(true)
      expect(shouldExcludeTemplatePath(prefix + 'chat-first-reports-collaboration.spec.ts')).toBe(true)
      expect(shouldExcludeTemplatePath(prefix + 'quality-journey-chat-execution.spec.ts')).toBe(false)
    }
  })

  it.each([
    'scripts/m06-native-patch-10.mjs',
    'm06-native-patch-10.mjs',
    'scripts/tests/m06-native-patch-10.test.mjs',
    'tests/m06-native-patch-10.test.mjs',
    'src/lib/quality-journey/codex-app-server/native-owned-session.test.ts',
    'src/lib/quality-journey/codex-app-server/native-mcp-session-bridge.test.ts',
    'scripts/m06-native-patch-11.mjs',
    'm06-native-patch-11.mjs',
    'scripts/tests/m06-native-patch-11.test.mjs',
    'tests/m06-native-patch-11.test.mjs',
  ])('keeps the source-bound native patch preparer out of scaffolds: %s', file => {
    expect(shouldExcludeTemplatePath(file)).toBe(true)
  })

  it('retains ordinary scripts beside the repository-only preparer', () => {
    expect(shouldExcludeTemplatePath('scripts/migrate-compatible.mjs')).toBe(false)
    expect(shouldExcludeTemplatePath('migrate-compatible.mjs')).toBe(false)
  })

  it('excludes report artifacts, plan artifacts, Graphify output, database files, and OS artifacts', () => {
    expect(shouldExcludeTemplatePath('automation/reports/logs/run.log')).toBe(true)
    expect(shouldExcludeTemplatePath('src/graphify-out/graph.json')).toBe(true)
    expect(shouldExcludeTemplatePath('prisma/graphify-out/GRAPH_REPORT.md')).toBe(true)
    expect(shouldExcludeTemplatePath('scripts/graphify-out/graph.html')).toBe(true)
    expect(shouldExcludeTemplatePath('prisma/dev.db')).toBe(true)
    expect(shouldExcludeTemplatePath('tsconfig.tsbuildinfo')).toBe(true)
    expect(shouldExcludeTemplatePath('automation/steps/.DS_Store')).toBe(true)
    expect(shouldExcludeTemplatePath('scripts/qualify-p0-r2f-auth.mjs')).toBe(true)
    expect(shouldExcludeTemplatePath('scripts/lib/managed-journey-isolated-launch.mjs')).toBe(true)
    expect(shouldExcludeTemplatePath('scripts/fixtures/p0-r2f-serializer/input.json')).toBe(true)
    expect(shouldExcludeTemplatePath('lib/p0-r2d-canonical-bridge.ts')).toBe(true)
    expect(shouldExcludeTemplatePath('qualify-managed-journey-provider.mjs')).toBe(true)
    expect(shouldExcludeTemplatePath('src/lib/quality-journey/managed-worker-gateway.ts')).toBe(false)
    expect(
      shouldExcludeTemplatePath('src/services/coordinator/quality-journey-internal-scenario-automation-gateway.ts'),
    ).toBe(false)
    expect(shouldExcludeTemplatePath('src/services/coordinator/quality-journey-internal-discovery-gateway.ts')).toBe(
      false,
    )
    expect(
      shouldExcludeTemplatePath(
        'services/coordinator/quality-journey-internal-discovery-gateway.sqlite.integration.test.ts',
      ),
    ).toBe(true)
  })

  it.each([
    'lib/repository-collaboration/land-review.test.ts',
    'services/coordinator/ci-setup-pr.test.ts',
    'services/github-setup/github-setup.test.ts',
  ])('excludes %s because it depends on repository-only fixtures', file => {
    expect(shouldExcludeTemplatePath(file)).toBe(true)
    expect(shouldExcludeTemplatePath(`src/${file}`)).toBe(true)
    expect(shouldExcludeTemplatePath(file.replace('.test.ts', '.ts'))).toBe(false)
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
