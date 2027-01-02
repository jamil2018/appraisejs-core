import { expect, it } from 'vitest'
import { playwrightProjectFiles, playwrightWorkflowPath } from '@/lib/project-export/playwright-project'
import { packageFiles, planPublication, validateDirectory, gitBlob } from './layout'

const definitions = new Map([
  ['appraise/definitions/manifest.json', '{}'],
  ['appraise/understandings/understanding-' + 'a'.repeat(32) + '.json', '{}'],
])
const target = { kind: 'github' as const, repository: 'owner/repo', branch: 'main', directory: '' }
const snapshot = { head: 'a'.repeat(40), branch: 'main', entries: { 'README.md': 'untouched' } }
const tests = playwrightProjectFiles('p', [
  {
    suiteId: 's',
    stableScenarioId: 'stable',
    scenarioRevisionId: 'r',
    brief: 'Example',
    title: 'Title',
    gherkinSteps: ['Open'],
    reviewSteps: [{ firstLine: 1 }],
    testCaseId: 'c',
    approvedStepIds: ['a'],
    planHash: 'b',
    sourceHash: 'f',
    source: '// compiled test',
  },
])

it.each(['', 'packages/e2e'])('lays out a runnable project in "%s" with opt-in CI', directory => {
  const dest = { ...target, directory }
  const prefix = directory ? directory + '/' : ''
  const files = packageFiles(directory, definitions, tests, true)
  expect(files.get(playwrightWorkflowPath)).toContain('working-directory: ./' + prefix + '\n')
  expect(files.get(playwrightWorkflowPath)).toContain('cache-dependency-path: ' + prefix + 'package-lock.json')
  expect(files.get(playwrightWorkflowPath)).toContain('path: ' + prefix + 'test-results')
  expect(files.has(prefix + 'appraise/definitions/manifest.json')).toBe(true)
  expect(files.has(prefix + 'tests/project.spec.cjs')).toBe(true)
  expect(files.has('README.md')).toBe(false)
  const first = planPublication(dest, snapshot, files, {}, true, true)
  expect(first.changes.length).toBe(files.size)
  const next = { ...snapshot, entries: { ...snapshot.entries, ...first.baseline } }
  expect(planPublication(dest, next, files, first.baseline, true, true).changes).toEqual([])
  const partial = packageFiles(directory, definitions)
  expect(planPublication(dest, next, partial, first.baseline, false, false).changes).toEqual([])
  expect(packageFiles(directory, definitions, tests).has(playwrightWorkflowPath)).toBe(false)
})

it('never claims existing files or deletes manual edits and rejects aliases', () => {
  const file = 'appraise/definitions/manifest.json'
  const files = packageFiles('', definitions)
  for (const path of [file, 'appraise', 'APPRAISE/other.json', file + '/a']) {
    expect(() =>
      planPublication(target, { ...snapshot, entries: { [path]: gitBlob('{}') } }, files, {}, false, false),
    ).toThrow('Cannot replace')
  }
  const previous = { 'scenarios/001.cjs': gitBlob('owned') }
  expect(() =>
    planPublication(
      target,
      { ...snapshot, entries: { 'scenarios/001.cjs': gitBlob('manual') } },
      files,
      previous,
      true,
      false,
    ),
  ).toThrow('Cannot replace')
  expect(
    planPublication(target, { ...snapshot, entries: previous }, files, previous, true, false).changes,
  ).toContainEqual({ path: 'scenarios/001.cjs', operation: 'remove', content: null })
})
it.each(['../a', 'a/..', './x', 'C:\\a', '/tmp', 'a//x', 'a/.git', 'a/NUL', 'a/node_modules', 'a/$HOME'])(
  'blocks unsafe folder %s',
  name => expect(() => validateDirectory(name)).toThrow(),
)
