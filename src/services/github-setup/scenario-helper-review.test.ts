import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { compilePortablePlaywrightPlan, nativeOperation, type NativePlan } from '@/lib/native-compiler/compiler'
import {
  playwrightManifestPath,
  playwrightProjectFiles,
  playwrightRunnerPath,
} from '@/lib/project-export/playwright-project'

import { deriveHelperReview, keepHelperRequest } from './scenario-helper-review'

function gitBlob(source: string) {
  return createHash('sha1')
    .update('blob ' + Buffer.byteLength(source) + '\0')
    .update(source)
    .digest('hex')
}

function fixture() {
  const scenarios = ['Receipt', 'Guest receipt', 'Other receipt'].map((title, index) => ({
    title,
    testCaseId: 'case-' + index,
    changesData: false,
    journeyId: 'fixture-journey',
    scenarioRevisionId: 'scenario-' + index,
    intent: [title],
  }))
  const plans = new Map<string, NativePlan['steps']>()
  const approvedContentHashes = new Map<string, string>()
  const review = new Map()
  const compiled = scenarios.map(({ title, scenarioRevisionId, journeyId }, index) => {
    const steps: NativePlan['steps'] = [
      { stepId: 'open', operationId: nativeOperation.navigate, version: '1', inputs: {} },
      { stepId: 'route', operationId: nativeOperation.urlContains, version: '1', inputs: { expected: '/receipt' } },
      { stepId: 'title', operationId: nativeOperation.title, version: '1', inputs: { expected: title } },
    ]
    if (index === 2) steps.splice(1, 1)
    plans.set(scenarioRevisionId, steps)
    approvedContentHashes.set(scenarioRevisionId, 'approved-' + scenarioRevisionId)
    return {
      ...compilePortablePlaywrightPlan(steps),
      scenarioRevisionId,
      journeyId,
      stableScenarioId: 'test-' + index,
      testCaseId: 'case-' + index,
      brief: 'Receipts',
      title,
      gherkinSteps: steps.map(step => 'Then ' + step.stepId),
      approvedStepIds: steps.map(step => step.stepId),
    }
  })
  const files = playwrightProjectFiles('fixture-project', compiled)
  const objects = new Map([...files].map(([path, text]) => [path, [undefined, gitBlob(text)]]))
  const observation = { objects, sources: [], manifest: objects.get(playwrightManifestPath) ?? [] }
  return { observation, exported: { scenarios, plans, approvedContentHashes, review, files } }
}

describe('exact portable helper review', () => {
  it('pins one draft to all matching callers while leaving other approved code untouched', () => {
    const { exported, observation } = fixture()
    const helper = deriveHelperReview('fixture-project', 'fixture-snapshot', exported, observation)
    expect(helper?.consumers.map(item => item.title)).toEqual(['Receipt', 'Guest receipt'])
    expect(helper?.consumers[0].diff.edits.map(item => item.text)).toEqual([
      '  { // Scenario-local helper: Verify route and title',
      '  } // End scenario-local helper',
    ])
    expect(helper?.consumers[1].diff.context.some(line => line.includes('Guest receipt'))).toBe(true)
    expect(helper?.consumers.every(item => item.before !== item.after)).toBe(true)
    expect(deriveHelperReview('other-project', 'fixture-snapshot', exported, observation)?.revision).not.toEqual(
      helper?.revision,
    )
    expect(deriveHelperReview('fixture-project', 'changed-snapshot', exported, observation)?.revision).not.toEqual(
      helper?.revision,
    )
    expect(deriveHelperReview('fixture-project', 'fixture-snapshot', exported, observation)).toEqual(helper)
  })

  it('fails closed if even one export member or approved identity cannot be verified', () => {
    const { exported, observation } = fixture()
    observation.objects.delete('appraise-playwright/scenarios/003.cjs')
    expect(deriveHelperReview('fixture-project', 'fixture-snapshot', exported, observation)).toBeNull()
    observation.manifest[1] = undefined
    expect(deriveHelperReview('fixture-project', 'fixture-snapshot', exported, observation)).toBeNull()
  })

  it('rejects a noncanonical runner even when every scenario file matches', () => {
    const { exported, observation } = fixture()
    observation.objects.set(playwrightRunnerPath, [undefined, gitBlob('replaced source')])
    expect(deriveHelperReview('fixture-project', 'fixture-snapshot', exported, observation)).toBeNull()
  })

  it('admits only an exact local preview confirmation body', () => {
    const exact = { view: 'staged', revision: 'a'.repeat(64), previewHash: 'b'.repeat(64) }
    expect(keepHelperRequest.safeParse(exact).success).toBe(true)
    expect(keepHelperRequest.safeParse({ ...exact, action: 'promote' }).success).toBe(false)
    expect(keepHelperRequest.safeParse({ ...exact, previewHash: 'changed' }).success).toBe(false)
  })
})
