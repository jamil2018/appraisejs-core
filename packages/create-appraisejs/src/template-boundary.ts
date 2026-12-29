const REPO_ONLY_TEMPLATE_PATHS = new Set([
  'config/operation-architecture-certification.json',
  'config/release-readiness.json',
  'scripts/certify-operation-architecture.ts',
  'scripts/check-environment-secrets.ts',
  'scripts/check-package-contents.mjs',
  'scripts/lib/environment-secret-policy.ts',
  'scripts/lib/validation-reporter.mjs',
  'scripts/run-vitest.ts',
  'scripts/fixtures/ci-missing-harness.yml',
  'scripts/check-documentation-links.mjs',
  'scripts/generate-coordinator-reference.ts',
  'scripts/lib/swarm-ledger-lock.mjs',
  'scripts/lib/toml-validator.mjs',
])

const REPO_ONLY_TEMPLATE_PREFIXES = [
  '.agents/',
  '.codex/',
  'config/development-harness/',
  'docs/development-harness/',
  'scripts/fixtures/qualification-targets/',
  'scripts/release/',
] as const

export const REPO_ONLY_TEMPLATE_SCRIPT_NAMES = new Set([
  'docs:check-links',
  'generate:coordinator-reference',
  'quality-journey:qualify-provider',
  'validate:harness:plan',
  'validate:harness',
  'validate:harness:ci',
  'check:development-harness',
  'harness:learn',
  'harness:select',
  'harness:replay-selection',
  'harness:diagnostic',
  'harness:validate',
  'harness:benchmark',
  'harness:review',
  'harness:graph-status',
  'check:swarm-harness',
  'swarm:record',
  'swarm:route',
  'swarm:evolve',
  'swarm:ledger',
  'test:swarm-harness',
  'operation:certify',
  'step-definition:certify',
  'validate',
  'validate:unit',
  'validate:e2e',
  'validate:e2e:smoke',
])

/** Packages that only the repository's own test suites import. */
export const REPO_ONLY_TEMPLATE_DEV_DEPENDENCIES = [
  '@modelcontextprotocol/sdk',
  '@testing-library/dom',
  '@testing-library/jest-dom',
  '@testing-library/react',
  '@testing-library/user-event',
  '@types/better-sqlite3',
  '@vitest/expect',
  'jsdom',
  'vitest',
] as const

function toPosixPath(value: string): string {
  return value.replace(/\\/g, '/')
}

export function isRepoOnlyTemplatePath(relativePath: string): boolean {
  const normalizedPath = toPosixPath(relativePath)
  const isRepoOnlySwarmScript =
    normalizedPath.startsWith('scripts/') &&
    (normalizedPath.includes('swarm') ||
      normalizedPath.includes('harness-') ||
      normalizedPath.startsWith('scripts/tests/'))
  return (
    REPO_ONLY_TEMPLATE_PATHS.has(normalizedPath) ||
    isRepoOnlySwarmScript ||
    REPO_ONLY_TEMPLATE_PREFIXES.some(
      prefix => normalizedPath === prefix.slice(0, -1) || normalizedPath.startsWith(prefix),
    )
  )
}
