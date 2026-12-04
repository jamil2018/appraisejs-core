import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { ServiceError } from '@/services/shared/errors'
import { NativeSourcePanel } from './native-source-panel'

const read = vi.hoisted(() => vi.fn())
vi.mock('@/services/test-run/test-run-artifact-access-service', () => ({
  TestRunArtifactAccessService: class {
    readNativeSource = read
  },
}))
const scope = { projectId: 'p1', runId: 'r1', testRunId: 'test-r1' }

it('exposes only verified native code with its frozen mapping and the same scoped download', async () => {
  read.mockResolvedValueOnce({
    target: 'selenium',
    compiler: { version: '1' },
    filename: 'appraise.selenium.cjs',
    source: 'console.log("<script>")',
    sourceHash: 'source-hash',
    planHash: 'plan-hash',
    caseTitle: 'Frozen checkout',
    scenarioRevisionId: 'revision-r1',
    steps: [{ gherkinStep: 'Then verify checkout', id: 'executable-1', approvedStepId: 'approved-1' }],
  })
  const view = renderToStaticMarkup(await NativeSourcePanel(scope))
  for (const value of [
    'Selenium WebDriver',
    'compiler v1',
    'revision-r1',
    'approved-1',
    'executable-1',
    'Preview native code',
    'source-hash',
    'artifact=native-source',
    'targetProjectId=p1',
  ])
    expect(view).toContain(value)
  expect(view).not.toContain('<script>')
  expect(read).toHaveBeenCalledWith({ runId: 'r1', expectedTestRunId: 'test-r1', expectedTargetProjectId: 'p1' })
})
it('keeps legacy views unchanged and withholds source when verification fails', async () => {
  read.mockResolvedValueOnce(null)
  expect(await NativeSourcePanel(scope)).toBeNull()
  read.mockRejectedValueOnce(new ServiceError('Invalid bytes', 'CONFLICT', 409))
  const view = renderToStaticMarkup(await NativeSourcePanel(scope))
  expect(view).toContain('could not be verified')
  expect(view).not.toContain('Download native source')
})
