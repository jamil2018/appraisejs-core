const EXCLUDED_DIRS = new Set([
  'node_modules',
  '.next',
  '.git',
  'dist',
  'graphify-out',
  '.appraisejs-chatgpt',
  '.appraise-claude-code',
  '.appraise-cursor',
  '.appraisejs-local-analysis',
])
const EXCLUDED_EXTENSIONS = new Set(['.db', '.sqlite', '.sqlite3', '.tsbuildinfo'])
const EXCLUDED_PATH_PREFIXES = ['automation/reports/']
const REPOSITORY_ONLY_TEMPLATE_PREFIXES = [
  'test/m10-',
  'src/test/m10-',
  'services/coordinator/quality-journey-m10-',
  'src/services/coordinator/quality-journey-m10-',
  'lib/managed-journey-',
  'qualify-managed-journey-',
  'scripts/lib/managed-journey-',
  'scripts/qualify-managed-journey-',
  'scripts/tests/managed-journey-',
  'tests/managed-journey-',
]
const REPOSITORY_ONLY_TEMPLATE_PATHS = new Set([
  'src/lib/native-compiler/read-only-search-capsule.integration.test.ts',
  'src/lib/native-compiler/read-only-search.integration.test.ts',
  'src/services/coordinator/read-only-search-product-custody.sqlite.integration.test.ts',
  'src/services/coordinator/read-only-search-product-restart.integration.test.ts',
  'src/services/coordinator/quality-journey-outcome-source.sqlite.integration.test.ts.orig',
  'src/lib/repository-collaboration/land-review.test.ts',
  'src/services/coordinator/ci-setup-pr.test.ts',
  'src/services/github-setup/github-setup.test.ts',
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
  'scripts/tests/m12-packed-install.test.mjs',
  'src/app/api/internal/coordinator/[...operation]/repository-collaboration-public.integration.test.ts',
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
