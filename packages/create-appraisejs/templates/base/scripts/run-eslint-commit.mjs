import { execFileSync } from 'node:child_process'
import { ESLint } from 'eslint'

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

// Read blob IDs from the active index, including Git's temporary index for partial commits.
// With rename detection off, each destination is an addition with exactly one NUL-delimited path.
const entries = git('diff', '--cached', '--raw', '-z', '--no-abbrev', '--no-renames', '--diff-filter=AMT').split('\0')
const eslint = new ESLint()
const findings = []
for (let i = 0; i < entries.length - 1; i += 2) {
  const [, mode, , blob] = entries[i].split(' ')
  const filePath = entries[i + 1]
  // Skip symlinks, submodules and paths outside the project's ESLint configuration.
  if (!mode.startsWith('100') || (await eslint.isPathIgnored(filePath))) continue
  const results = await eslint.lintText(git('cat-file', 'blob', blob), { filePath })
  findings.push(...results.filter(result => result.errorCount || result.warningCount))
}

if (findings.length) {
  const formatter = await eslint.loadFormatter('stylish')
  console.error(await formatter.format(findings))
  console.error('Fix all ESLint errors and warnings, then stage the corrected files.')
  process.exitCode = 1
}
