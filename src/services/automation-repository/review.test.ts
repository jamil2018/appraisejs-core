import { expect, it, vi } from 'vitest'
import { stablePortableId } from '@/services/repository-collaboration/projection-helpers'
import { gitBlob } from './layout'
import { comparisonFiles, describePublication } from './review'
import type { ReviewFile } from './types'

const update = (path: string, before: unknown, after: unknown): ReviewFile => ({
  operation: 'update',
  path: 'qa/' + path,
  before: JSON.stringify(before),
  content: JSON.stringify(after),
})
const definition = (kind: string, portableId: string, payload: Record<string, unknown>) => ({
  kind,
  portableId,
  payload,
})
const scenario = (testCaseId: string, source: string, sourceHash: string) => ({
  testCaseId,
  title: 'Sign in',
  source,
  sourceHash,
})
it('compares only changed fields and resolves suite membership against the corresponding version', () => {
  const locator = (value: string) => definition('locator', 'button', { name: 'Submit', value })
  const suite = (id: string) => definition('test-suite', 'suite', { name: 'Smoke', testCasePortableIds: [id] })
  const files = [
    update('appraise/definitions/locators/button.json', locator('#login'), locator('#submit')),
    update('appraise/definitions/test-suites/suite.json', suite('a'), suite('b')),
  ]
  const generated = new Map(
    ['a', 'b'].map(key => [
      'qa/appraise/definitions/test-cases/' + key + '.json',
      JSON.stringify(definition('test-case', key, { title: key === 'a' ? 'Old test' : 'New test' })),
    ]),
  )
  const items = describePublication('project', 'qa', files, generated)
  expect(items.map(item => item.fields)).toEqual([
    [{ label: 'Value', before: '#login', after: '#submit' }],
    [{ label: 'Test 1', before: 'Old test', after: 'New test' }],
  ])
})
it('joins saved steps and runnable source using identity, ignoring file renumbering and duplicate titles', () => {
  const id = stablePortableId('p', 'test-case', 'first')
  const record = (gherkinStep: string) => definition('test-case', id, { title: 'Sign in', steps: [{ gherkinStep }] })
  const files = [
    update('appraise/definitions/test-cases/a.json', record('Open A'), record('Open B')),
    update(
      'appraise-project.json',
      { scenarios: [scenario('first', '001', 'v1'), scenario('other', '002', 'v1')] },
      { scenarios: [scenario('first', '002', 'v2'), scenario('other', '001', 'v1')] },
    ),
    update('002', 'a', 'b'),
  ]
  const items = describePublication('p', 'qa', files, new Map())
  expect(items).toHaveLength(1)
  expect(items[0]).toMatchObject({
    title: 'Sign in',
    operation: 'update',
    paths: ['qa/002', files[0].path],
    fields: [{ label: 'Step 1', before: 'Open A', after: 'Open B' }],
  })
})
it('keeps synced reviews empty and only uses verified previous content for removals', async () => {
  const read = vi.fn(async () => JSON.stringify(definition('module', 'old', { name: 'Login' })))
  expect(await comparisonFiles([], {}, read)).toEqual([])
  expect(read).not.toHaveBeenCalled()
  const path = 'qa/appraise/definitions/modules/old.json'
  const files: ReviewFile[] = [{ path, operation: 'remove', content: null }]
  const verified = await comparisonFiles(files, { [path]: gitBlob(await read()) }, read)
  expect(describePublication('p', 'qa', verified, new Map())[0]).toMatchObject({
    operation: 'remove',
    title: 'Login',
    fields: [{ label: 'Name', before: 'Login', after: '' }],
  })
  expect((await comparisonFiles(files, { [path]: gitBlob('different') }, read))[0].before).toBeUndefined()
})
