import { expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ServiceError } from '@/services/shared/errors'
import { ReportTraceNotice } from './report-trace-notice'

const readReason = vi.hoisted(() => vi.fn())
vi.mock('@/services/test-run/test-run-artifact-access-service', () => ({
  TestRunArtifactAccessService: class {
    readTraceWithheldReason = readReason
  },
}))

it('explains withholding only for the verified run named on the report', async () => {
  const scope = { runId: 'run', expectedTestRunId: 'row', expectedTargetProjectId: 'project' }
  readReason.mockResolvedValueOnce('sensitive-edit-input')
  expect(renderToStaticMarkup(await ReportTraceNotice(scope))).toContain(
    'Browser trace unavailable for this run because it includes sensitive text edits.',
  )
  expect(readReason).toHaveBeenCalledWith(scope)
  readReason.mockResolvedValueOnce(null)
  expect(await ReportTraceNotice(scope)).toBeNull()
  readReason.mockRejectedValueOnce(new ServiceError('Corrupt capsule', 'CONFLICT'))
  expect(await ReportTraceNotice(scope)).toBeNull()
})
