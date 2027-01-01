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
// Callers pass paths relative to the repository or to the copied directory (`src/`, `scripts/`), so each entry
// covers both forms.
const REPOSITORY_ONLY_TEMPLATE_PREFIXES = [
  'e2e/',
  'test/',
  'src/test/',
  'tests/',
  'scripts/tests/',
  'tasks/internal/qualification/',
  'lib/runtime-capsule/fixtures/',
  'src/lib/runtime-capsule/fixtures/',
  'lib/managed-journey-',
  'scripts/lib/managed-journey-',
  'qualify-managed-journey-',
  'scripts/qualify-managed-journey-',
]
// `foo.test.ts`, `foo.spec.tsx`, `foo.test.mjs`, `foo.test-fixture.ts`, `foo.test.d.ts`, and local `.orig` copies of them.
const TEST_FILE = /\.(?:test|spec|test-fixture)\.(?:d\.)?[cm]?[jt]sx?(?:\.orig)?$/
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
  if (TEST_FILE.test(normalizedPath)) return true
  if (
    [...EXCLUDED_PATH_PREFIXES, ...REPOSITORY_ONLY_TEMPLATE_PREFIXES].some(
      prefix => normalizedPath.startsWith(prefix) || (prefix.endsWith('/') && normalizedPath === prefix.slice(0, -1)),
    )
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
