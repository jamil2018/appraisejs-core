import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'

import { compilePortablePlaywrightPlan, nativeOperation, type NativePlan } from '@/lib/native-compiler/compiler'
import { playwrightManifestPath, playwrightProjectFiles } from '@/lib/project-export/playwright-project'
import type { ReviewSnapshot } from '@/lib/repository-collaboration/review-text'
import { previewPlaywrightProject } from '@/services/coordinator/playwright-project-export'

import { readLocalReviewWithExport } from './local-code-review'
import { previewLocalScenarioProposal } from './scenario-proposal-preview'
import { bindScenarioReview } from './scenario-review'

vi.mock('./local-code-review', () => ({ readLocalReviewWithExport: vi.fn() }))
vi.mock('@/services/coordinator/playwright-project-export', () => ({ previewPlaywrightProject: vi.fn() }))

const project = { id: 'fixture-project' } as Parameters<typeof previewLocalScenarioProposal>[0]
const scenarioRevisionId = 'fixture-scenario'
const path = 'appraise-playwright/scenarios/001.cjs'
const steps: NativePlan['steps'] = [
  { stepId: 'open', operationId: nativeOperation.navigate, version: '1', inputs: {} },
  { stepId: 'title', operationId: nativeOperation.title, version: '1', inputs: { expected: 'Receipt' } },
]
const compiled = compilePortablePlaywrightPlan(steps)
const files = playwrightProjectFiles(project.id, [
  {
    ...compiled,
    scenarioRevisionId,
    stableScenarioId: 'test',
    journeyId: 'journey',
    testCaseId: 'case',
    brief: 'Receipt',
    title: 'Receipt',
    gherkinSteps: ['Given the page is open', 'Then the title is shown'],
    approvedStepIds: ['open', 'title'],
  },
])
const exported = {
  leftOut: [],
  files,
  scenarios: [
    {
      scenarioRevisionId,
      journeyId: 'journey',
      testCaseId: 'case',
      changesData: false,
      title: 'Receipt',
      intent: ['Verify the title'],
    },
  ],
  review: new Map([[scenarioRevisionId, compiled.reviewSteps]]),
  plans: new Map([[scenarioRevisionId, steps]]),
  approvedContentHashes: new Map([[scenarioRevisionId, 'sha256:' + '7'.repeat(64)]]),
}

function blob(name: string) {
  const value = files.get(name)!
  return createHash('sha1')
    .update('blob ' + Buffer.byteLength(value) + '\0')
    .update(value)
    .digest('hex')
}

const line = compiled.reviewSteps[1].firstLine + 1
const snapshot: ReviewSnapshot = {
  revision: 'a'.repeat(64),
  base: 'base',
  head: 'head',
  branch: 'main',
  omitted: 0,
  files: [{ path, state: 'Added', hunks: [`@@ -0,0 +${line},1 @@\n+${compiled.source.split('\n')[line - 1]}`] }],
}
const observation = {
  manifest: [undefined, blob(playwrightManifestPath)] as [undefined, string],
  sources: [[undefined, blob(path)] as [undefined, string]],
  objects: new Map([[path, [undefined, blob(path)] as [undefined, string]]]),
}
const observed = { snapshot, observation }
const bound = bindScenarioReview(snapshot, observation, exported)!

it('checks the checkout again after compilation and discards a result when the snapshot changed', async () => {
  const read = vi.mocked(readLocalReviewWithExport)
  vi.mocked(previewPlaywrightProject).mockResolvedValue(exported)
  read.mockResolvedValueOnce(observed)
  const request = {
    scope: { projectId: project.id, scenarioId: scenarioRevisionId, revision: bound.revision, view: 'staged' as const },
    references: [{ path, file: 0, hunk: 0, anchor: { side: 'new' as const, line } }],
  }
  const verified = await previewLocalScenarioProposal(project, request)
  if (verified.status !== 'verified') throw new Error('The test fixture must verify.')
  const edit = { ...request, edit: { step: verified.targets[0].step, expected: 'Order Receipt' } }
  read.mockClear()
  read.mockResolvedValueOnce(observed).mockResolvedValueOnce({
    ...observed,
    snapshot: { ...snapshot, revision: 'b'.repeat(64) },
  })
  await expect(previewLocalScenarioProposal(project, edit)).resolves.toEqual({ status: 'stale' })
  expect(read).toHaveBeenCalledTimes(2)
  read.mockResolvedValue(observed)
  const compiledPreview = await previewLocalScenarioProposal(project, edit)
  expect(compiledPreview).toEqual({ status: 'compiled', proposal: expect.any(Object) })
  vi.mocked(previewPlaywrightProject).mockResolvedValueOnce({ ...exported, approvedContentHashes: new Map() })
  await expect(previewLocalScenarioProposal(project, edit)).resolves.toEqual({ status: 'stale' })
})
