import { createHash } from 'node:crypto'
import { ServiceError } from '@/services/shared/errors'
import { playwrightExportDirectory, playwrightWorkflowPath } from '@/lib/project-export/playwright-project'
import { reviewableText } from '@/lib/repository-collaboration/review-text'
import type { Destination, ReviewFile, RepositorySnapshot } from './types'

export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function gitBlob(text: string) {
  return createHash('sha1')
    .update('blob ' + Buffer.byteLength(text) + '\0')
    .update(text)
    .digest('hex')
}

export function validateDirectory(path: string) {
  if (path === '') return
  if (
    path.length > 120 ||
    path
      .split('/')
      .some(
        part =>
          !/^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/.test(part) ||
          part.endsWith('.') ||
          /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part) ||
          /^(?:node_modules|appraise)$/i.test(part),
      )
  )
    throw new ServiceError(
      'Use a relative folder such as automation or packages/e2e, without dots, spaces or reserved names.',
      'VALIDATION',
    )
}

const definitionPath =
  /^appraise\/(?:understandings\/understanding-[a-f0-9]{32}|definitions\/(?:[a-z-]+\/)?[\w.-]+)\.json$/

export function packageFiles(
  directory: string,
  definitions: Map<string, string>,
  tests?: Map<string, string>,
  workflow = false,
) {
  validateDirectory(directory)
  const prefix = directory ? directory + '/' : ''
  const result = new Map<string, string>()
  for (const [file, text] of definitions) {
    if (!definitionPath.test(file)) throw new ServiceError('Unexpected definition path.', 'CONFLICT')
    result.set(prefix + file, text)
  }
  if (tests)
    for (const [file, text] of tests) {
      if (file === playwrightWorkflowPath) {
        if (workflow)
          result.set(
            file,
            text
              .replaceAll(playwrightExportDirectory + '/', prefix)
              .replace(
                'working-directory: ' + playwrightExportDirectory + '\n',
                'working-directory: ./' + prefix + '\n',
              ),
          )
        continue
      }
      if (!file.startsWith(playwrightExportDirectory + '/') || file.includes('..') || file.includes('\\'))
        throw new ServiceError('Unexpected Playwright export path.', 'CONFLICT')
      const name = file.slice(playwrightExportDirectory.length + 1)
      result.set(
        prefix + (name === 'README.md' ? 'APPRAISE.md' : name),
        !workflow && name === 'README.md'
          ? text.replace(
              /The GitHub Actions workflow runs[\s\S]*?No credentials are required\./,
              'To run these tests in CI, use the commands above in the automation directory.',
            )
          : text,
      )
    }
  let total = 0
  for (const text of result.values()) {
    total += Buffer.byteLength(text)
    if (!reviewableText(text, 1_000_000))
      throw new ServiceError(
        'A generated file is too large or contains potentially sensitive text. Check the saved tests before sharing.',
        'CONFLICT',
      )
  }
  if (total > 6_000_000 || result.size > 1000)
    throw new ServiceError('This publication exceeds the review limit of 1,000 files or 6 MB.', 'CONFLICT')
  return result
}

export type Baseline = Record<string, string>

// Only hashes recorded after our own successful publication confer ownership.
// Repository files, including a copied manifest, cannot grant permission to overwrite.
export function planPublication(
  destination: Destination,
  snapshot: RepositorySnapshot,
  generated: Map<string, string>,
  previous: Baseline,
  includeTests: boolean,
  workflow: boolean,
) {
  const prefix = destination.directory ? destination.directory + '/' : ''
  const changes: ReviewFile[] = []
  const baseline: Baseline = { ...previous }
  const tree = new Map<string, string>()
  const dirs = new Map<string, string>()
  for (const file of Object.keys(snapshot.entries)) {
    const key = file.toLowerCase()
    tree.set(key, tree.has(key) ? '' : file)
    for (let i = key.indexOf('/'); i >= 0; i = key.indexOf('/', i + 1)) {
      const dir = key.slice(0, i)
      const actual = file.slice(0, i)
      dirs.set(dir, dirs.has(dir) && dirs.get(dir) !== actual ? '' : actual)
    }
  }
  for (const path of [...new Set([...generated.keys(), ...Object.keys(previous)])].sort()) {
    if (
      path === playwrightWorkflowPath
        ? !workflow
        : !includeTests &&
          !path.startsWith(prefix + 'appraise/definitions/') &&
          !path.startsWith(prefix + 'appraise/understandings/')
    )
      continue
    if (
      path !== playwrightWorkflowPath &&
      (!path.startsWith(prefix) ||
        (!definitionPath.test(path.slice(prefix.length)) &&
          !/^(?:scenarios\/\d+\.cjs|tests\/project\.spec\.cjs|package(?:-lock)?\.json|APPRAISE\.md|\.gitignore|appraise-project\.json|playwright\.config\.cjs|cucumber-reporter\.cjs)$/.test(
            path.slice(prefix.length),
          )))
    )
      throw new ServiceError('Unexpected repository path.', 'CONFLICT')
    const key = path.toLowerCase()
    const parts = key.split('/')
    const blocked =
      dirs.has(key) ||
      (tree.has(key) && tree.get(key) !== path) ||
      parts.some((_, i) => {
        if (!i) return false
        const parent = parts.slice(0, i).join('/')
        return tree.has(parent) || (dirs.has(parent) && dirs.get(parent) !== path.slice(0, parent.length))
      })
    const current = Object.hasOwn(snapshot.entries, path) ? snapshot.entries[path] : undefined
    const content = generated.get(path) ?? null
    const next = content === null ? undefined : gitBlob(content)
    if (blocked || current === 'unsafe' || (current !== previous[path] && !(current === next && previous[path]))) {
      throw new ServiceError(
        'Cannot replace ' +
          path +
          '. It already exists or changed outside AppraiseJS. Restore the previous version or choose another folder.',
        'CONFLICT',
      )
    }
    if (next) baseline[path] = next
    else delete baseline[path]
    if (next !== current) changes.push({ path, operation: !next ? 'remove' : current ? 'update' : 'add', content })
  }
  return { changes, baseline }
}
