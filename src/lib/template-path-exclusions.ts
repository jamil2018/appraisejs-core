const EXCLUDED_DIRS = new Set([
  'node_modules',
  '.next',
  '.git',
  'dist',
  'graphify-out',
  '.appraisejs-chatgpt',
  '.appraise-claude-code',
  '.appraise-claude-connection',
  '.appraise-cursor',
  '.appraisejs-local-analysis',
])
const EXCLUDED_EXTENSIONS = new Set(['.db', '.sqlite', '.sqlite3', '.tsbuildinfo'])
const EXCLUDED_PATH_PREFIXES = ['automation/reports/']
const REPOSITORY_ONLY_TEMPLATE_PREFIXES = [
  'test/offline-provider-',
  'src/test/offline-provider-',
  'test/m10-',
  'src/test/m10-',
  'scripts/m10-',
  'm10-',
  'services/coordinator/quality-journey-m10-',
  'src/services/coordinator/quality-journey-m10-',
  'scripts/test-harness/m06/',
  'test-harness/m06/',
  'fixtures/p0-',
  'lib/managed-journey-',
  'lib/p0-',
  'qualify-managed-journey-',
  'qualify-p0-',
  'scripts/fixtures/p0-',
  'scripts/lib/managed-journey-',
  'scripts/lib/p0-',
  'scripts/qualify-managed-journey-',
  'scripts/qualify-p0-',
  'scripts/tests/managed-journey-',
  'scripts/tests/p0-',
  'tests/managed-journey-',
  'tests/p0-',
]
const REPOSITORY_ONLY_TEMPLATE_PATHS = new Set([
  'src/lib/repository-collaboration/land-review.test.ts',
  'src/services/coordinator/ci-setup-pr.test.ts',
  'src/services/github-setup/github-setup.test.ts',
  'src/lib/native-compiler/read-only-search-capsule.integration.test.ts',
  'src/lib/native-compiler/read-only-search.integration.test.ts',
  'src/services/coordinator/read-only-search-product-custody.sqlite.integration.test.ts',
  'src/services/coordinator/read-only-search-product-restart.integration.test.ts',
  'chat-first-checkout-pilot.spec.ts',
  'e2e/chat-first-checkout-pilot.spec.ts',
  'helpers/universal-chat-rerun.ts',
  'e2e/helpers/universal-chat-rerun.ts',
  'helpers/historical-checkout.ts',
  'e2e/helpers/historical-checkout.ts',
  'helpers/chat-first-checkout-pilot-fixture.ts',
  'e2e/helpers/chat-first-checkout-pilot-fixture.ts',
  'helpers/packaged-receipt-server.ts',
  'e2e/helpers/packaged-receipt-server.ts',
  'helpers/packaged-receipt-recovery.ts',
  'e2e/helpers/packaged-receipt-recovery.ts',
  'chat-first-reports-collaboration.spec.ts',
  'e2e/chat-first-reports-collaboration.spec.ts',
  'test/chat-first-collaboration-fixture.ts',
  'src/test/chat-first-collaboration-fixture.ts',
  'scripts/lib/agent-setup-capabilities.test.ts',
  'lib/agent-setup-capabilities.test.ts',
  'src/lib/quality-journey/managed-worker-gateway.test.ts',
  'src/services/coordinator/app-managed-analysis-task.sqlite.integration.test.ts',
  'src/services/coordinator/app-managed-triage-service.sqlite.integration.test.ts',
  'src/services/coordinator/quality-journey-discovery-resource-labels.sqlite.integration.test.ts',
  'src/services/coordinator/quality-journey-internal-discovery-gateway.sqlite.integration.test.ts',
  'src/services/coordinator/quality-journey-offline-role-lifecycle.sqlite.integration.test.ts',
  'src/services/coordinator/quality-journey-native-qualification.sqlite.integration.test.ts',
  'src/services/coordinator/quality-journey-c1-task.inert.test.ts',
  'scripts/tests/m12-packed-install.test.mjs',
  'scripts/m06-native-fixture-workspace-13.mjs',
  'm06-native-fixture-workspace-13.mjs',
  'scripts/tests/m06-native-fixture-workspace-13.test.mjs',
  'tests/m06-native-fixture-workspace-13.test.mjs',
  'scripts/m06-native-patch-cli.mjs',
  'm06-native-patch-cli.mjs',
  'scripts/tests/m06-native-patch-cli.test.mjs',
  'tests/m06-native-patch-cli.test.mjs',
  'scripts/m06-native-patch-21.mjs',
  'm06-native-patch-21.mjs',
  'scripts/tests/m06-native-patch-21.test.mjs',
  'tests/m06-native-patch-21.test.mjs',
  'scripts/m06-native-patch-15.mjs',
  'm06-native-patch-15.mjs',
  'scripts/tests/m06-native-patch-15.test.mjs',
  'tests/m06-native-patch-15.test.mjs',
  'scripts/m06-native-patch-13.mjs',
  'm06-native-patch-13.mjs',
  'scripts/tests/m06-native-patch-13.test.mjs',
  'tests/m06-native-patch-13.test.mjs',
  'scripts/m06-native-patch-12.mjs',
  'm06-native-patch-12.mjs',
  'scripts/tests/m06-native-patch-12.test.mjs',
  'tests/m06-native-patch-12.test.mjs',
  'src/lib/quality-journey/codex-app-server/native-owned-session.ts',
  'src/lib/quality-journey/codex-app-server/native-owned-session.test.ts',
  'src/lib/quality-journey/codex-app-server/native-mcp-session-bridge.ts',
  'src/lib/quality-journey/codex-app-server/native-mcp-session-bridge.test.ts',
  'src/services/coordinator/quality-journey-native-mcp-custody.sqlite.integration.test.ts',
  'src/app/api/internal/coordinator/[...operation]/repository-collaboration-public.integration.test.ts',
  'scripts/tests/fixtures/m06-native-source-child.mjs',
  'tests/fixtures/m06-native-source-child.mjs',
  'scripts/m06-native-patch-10.mjs',
  'm06-native-patch-10.mjs',
  'scripts/tests/m06-native-patch-10.test.mjs',
  'tests/m06-native-patch-10.test.mjs',
  'scripts/m06-native-patch-11.mjs',
  'm06-native-patch-11.mjs',
  'scripts/tests/m06-native-patch-11.test.mjs',
  'tests/m06-native-patch-11.test.mjs',
  'scripts/m06-analysis-loop-smoke.ts',
  'm06-analysis-loop-smoke.ts',
  'src/test/quality-journey-physical-source.ts',
  'src/lib/quality-journey/provider-intent-contract.test.ts',
  'src/test/m06-analysis-loop.ts',
  'src/test/m06-analysis-retained-composition.ts',
  'src/test/m06-analysis-retained-composition.test.ts',
  'src/test/m06-analysis-retained-lifetime.ts',
  'src/test/m06-analysis-retained-fixture.ts',
  'src/test/m06-analysis-retained-scenarios.ts',
  'src/test/m06-analysis-retained-canonical.ts',
  'src/test/m06-analysis-retained-controller.ts',
  'src/test/m06-analysis-retained-lifetime.test.ts',
  'src/services/coordinator/quality-journey-analysis-fixture-input.ts',
  'src/services/coordinator/quality-journey-analysis-driver.ts',
  'src/services/coordinator/quality-journey-analysis-driver.sqlite.integration.test.ts',
  'src/services/coordinator/quality-journey-provider-reconciliation.sqlite.integration.test.ts',
  'src/services/coordinator/quality-journey-terminal-outcome-owner.sqlite.integration.test.ts',
  'src/lib/quality-journey/provider-source-database.sqlite.test.ts',
  'src/lib/quality-journey/codex-app-server/outcome-source-sqlite-journal.test.ts',
  'src/lib/quality-journey/codex-app-server/outcome-source.sqlite.test.ts',
  'src/services/coordinator/quality-journey-outcome-source.sqlite.integration.test.ts',
  'src/services/coordinator/quality-journey-outcome-source.sqlite.integration.test.ts.orig',
  'scripts/quality-journey-c33-clean-install.mjs',
  'scripts/m06-analysis-smoke.ts',
  'm06-analysis-smoke.ts',
  'src/services/coordinator/quality-journey-analysis-delivery.ts',
  'src/services/coordinator/quality-journey-analysis-delivery.test.ts',
  'src/services/coordinator/quality-journey-analysis-delivery.sqlite.integration.test.ts',
  'src/services/coordinator/quality-journey-analysis-scheduler.ts',
  'src/services/coordinator/quality-journey-analysis-scheduler.test.ts',
  'src/services/coordinator/quality-journey-analysis-scheduler.sqlite.integration.test.ts',
  'scripts/m05-owned-process-smoke.ts',
  'm05-owned-process-smoke.ts',
  'src/lib/quality-journey/codex-app-server/owned-child.test.ts',
  'src/services/coordinator/quality-journey-process-supervisor.sqlite.integration.test.ts',
  'src/lib/quality-journey/automation-contracts.mcp-parity.test.ts',
  'src/lib/quality-journey/scenario-contracts.mcp-parity.test.ts',
  'src/services/provider-connection/claude-worker-prototype.test.ts',
])
const EXCLUDED_FILENAMES = new Set(['.DS_Store'])

function toPosixPath(value: string): string {
  return value.replace(/\\/g, '/')
}

export function shouldExcludeTemplatePath(relativePath: string): boolean {
  const normalizedPath = toPosixPath(relativePath)
  const parts = normalizedPath.split('/')

  if (parts.some(part => EXCLUDED_DIRS.has(part))) return true
  if (parts.some(part => EXCLUDED_FILENAMES.has(part))) return true
  if (/(^|\/)(?:\.claude\/\.credentials\.json|\.cursor\/auth\.json)$/.test(normalizedPath)) return true
  // Root sync copies `src/` with paths relative to that directory, while other
  // sync callers pass repository-relative paths. Accept both representations.
  if (
    REPOSITORY_ONLY_TEMPLATE_PATHS.has(normalizedPath) ||
    REPOSITORY_ONLY_TEMPLATE_PATHS.has(`src/${normalizedPath}`)
  ) {
    return true
  }
  if (REPOSITORY_ONLY_TEMPLATE_PREFIXES.some(prefix => normalizedPath.startsWith(prefix))) return true
  if (
    EXCLUDED_PATH_PREFIXES.some(prefix => normalizedPath === prefix.slice(0, -1) || normalizedPath.startsWith(prefix))
  ) {
    return true
  }

  const ext = normalizedPath.endsWith('.sqlite3')
    ? '.sqlite3'
    : normalizedPath.endsWith('.sqlite')
      ? '.sqlite'
      : normalizedPath.endsWith('.tsbuildinfo')
        ? '.tsbuildinfo'
        : normalizedPath.slice(normalizedPath.lastIndexOf('.'))

  return EXCLUDED_EXTENSIONS.has(ext)
}

export function shouldBackfillLegacyEnvironmentConfig(
  targetHasEnvironmentsFile: boolean,
  legacyEnvironmentsDirExists: boolean,
): boolean {
  return !targetHasEnvironmentsFile && legacyEnvironmentsDirExists
}
