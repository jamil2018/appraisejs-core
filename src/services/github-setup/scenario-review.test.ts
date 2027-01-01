import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'

import { compilePortablePlaywrightPlan, nativeOperation } from '@/lib/native-compiler/compiler'
import {
  playwrightManifestPath,
  playwrightProjectFiles,
  playwrightRegistrationLine,
  playwrightRunnerPath,
} from '@/lib/project-export/playwright-project'
import type { ReviewSnapshot } from '@/lib/repository-collaboration/review-text'

import { bindScenarioReview } from './scenario-review'

const project = 'fixture-project'
const scenarioRevisionId = 'fixture-receipt-v1'
const sourcePath = 'appraise-playwright/scenarios/001.cjs'
const planned: Parameters<typeof compilePortablePlaywrightPlan>[0] = [
  { stepId: 'open', operationId: nativeOperation.navigate, version: '1' as const, inputs: {} },
  { stepId: 'title', operationId: nativeOperation.title, version: '1' as const, inputs: { expected: 'Receipt' } },
]
const compile = compilePortablePlaywrightPlan(planned)
const files = playwrightProjectFiles(project, [
  {
    ...compile,
    scenarioRevisionId,
    stableScenarioId: 'test',
    journeyId: 'journey',
    testCaseId: 'case',
    brief: 'Receipt',
    title: 'Verify receipt',
    gherkinSteps: ['Given the page is open', 'Then the title is shown'],
    approvedStepIds: ['open', 'title'],
  },
])
const exported = {
  files,
  scenarios: [
    {
      scenarioRevisionId,
      journeyId: 'journey',
      testCaseId: 'case',
      changesData: false,
      title: 'Verify receipt',
      intent: ['Receipt is shown'],
    },
  ],
  review: new Map([[scenarioRevisionId, compile.reviewSteps]]),
}
const blob = (path: string) => {
  const bytes = Buffer.from(files.get(path)!)
  return createHash('sha1')
    .update('blob ' + bytes.length + '\0')
    .update(bytes)
    .digest('hex')
}

function added(path: string, line: number, text: string) {
  return { path, state: 'Added', hunks: [`@@ -0,0 +${line},1 @@\n+${text}`] }
}

function sourceSnapshot(): ReviewSnapshot {
  const line = compile.reviewSteps[1].firstLine + 1
  return {
    revision: 'a'.repeat(64),
    base: 'base',
    head: 'head',
    branch: 'main',
    omitted: 0,
    files: [
      added(sourcePath, line, compile.source.split('\n')[line - 1]),
      added('notes.ts', 1, 'const fixture = true'),
    ],
  }
}

it('projects the exact emitted step on the verified side and leaves unrelated lines in By file', () => {
  const report = bindScenarioReview(
    sourceSnapshot(),
    {
      objects: new Map([[sourcePath, [undefined, blob(sourcePath)]]]),
      manifest: [undefined, blob(playwrightManifestPath)],
      sources: [[undefined, blob(sourcePath)], []],
    },
    exported,
  )
  expect(report?.scenarios[0].steps[0].code).toEqual([])
  expect(report?.scenarios[0].steps[1].code).toEqual([
    expect.objectContaining({ side: 'new', text: '    const expected = "Receipt"', file: 0, hunk: 0 }),
  ])
  expect(report?.other).toEqual([{ path: 'notes.ts', count: 1 }])
})

it('rejects a wrong Git side, mismatched manifest, mismatched source blob and an altered line', () => {
  const snapshot = sourceSnapshot()
  const manifest = blob(playwrightManifestPath)
  const source = blob(sourcePath)
  expect(
    bindScenarioReview(
      snapshot,
      {
        objects: new Map([[sourcePath, [undefined, blob(sourcePath)]]]),
        manifest: [manifest],
        sources: [[undefined, source]],
      },
      exported,
    ),
  ).toBeNull()
  expect(
    bindScenarioReview(
      snapshot,
      {
        objects: new Map([[sourcePath, [undefined, blob(sourcePath)]]]),
        manifest: ['wrong'],
        sources: [[undefined, source]],
      },
      exported,
    ),
  ).toBeNull()
  expect(
    bindScenarioReview(
      snapshot,
      {
        objects: new Map([[sourcePath, [undefined, blob(sourcePath)]]]),
        manifest: [undefined, manifest],
        sources: [[undefined, 'wrong']],
      },
      exported,
    ),
  ).toBeNull()
  snapshot.files[0].hunks[0] = snapshot.files[0].hunks[0].replace('Receipt', 'Altered')
  expect(
    bindScenarioReview(
      snapshot,
      {
        objects: new Map([[sourcePath, [undefined, blob(sourcePath)]]]),
        manifest: [undefined, manifest],
        sources: [[undefined, source]],
      },
      exported,
    ),
  ).toBeNull()
})

it('labels shared registration only from the exact canonical runner and manifest', () => {
  const snapshot = sourceSnapshot()
  const line = files.get(playwrightRunnerPath)!.split('\n').indexOf(playwrightRegistrationLine) + 1
  snapshot.files = [added(playwrightRunnerPath, line, playwrightRegistrationLine)]
  const report = bindScenarioReview(
    snapshot,
    {
      objects: new Map([[sourcePath, [undefined, blob(sourcePath)]]]),
      manifest: [undefined, blob(playwrightManifestPath)],
      sources: [[undefined, blob(playwrightRunnerPath)]],
    },
    exported,
  )
  expect(report?.runner?.registration[0].line).toBe(line)
  expect(report?.scenarios).toHaveLength(1)
  expect(report?.scenarios[0].steps.every(step => !step.code.length)).toBe(true)
  expect(
    bindScenarioReview(
      snapshot,
      {
        manifest: [undefined, blob(playwrightManifestPath)],
        sources: [[undefined, blob(playwrightRunnerPath)]],
        objects: new Map([[sourcePath, [undefined, 'a-changed-retained-file']]]),
      },
      exported,
    ),
  ).toBeNull()
})

it('leaves an unlinked runner visible in raw changes and binds changing retained evidence', () => {
  const snapshot = sourceSnapshot()
  const valid = {
    manifest: [undefined, blob(playwrightManifestPath)],
    sources: [[undefined, blob(sourcePath)], []],
    objects: new Map([[sourcePath, [undefined, blob(sourcePath)]]]),
  }
  const a = bindScenarioReview(snapshot, valid, exported)
  const unverified = { ...valid, objects: new Map([[sourcePath, [undefined, 'other-observed-sha']]]) }
  expect(bindScenarioReview(snapshot, unverified, exported)?.revision).not.toBe(a?.revision)
  const line = files.get(playwrightRunnerPath)!.split('\n').indexOf(playwrightRegistrationLine) + 1
  snapshot.files.push(added(playwrightRunnerPath, line, playwrightRegistrationLine))
  const result = bindScenarioReview(
    snapshot,
    { ...unverified, sources: [...valid.sources, [undefined, blob(playwrightRunnerPath)]] },
    exported,
  )
  expect(result?.runner).toBeNull()
  expect(result?.other).toEqual(expect.arrayContaining([{ path: playwrightRunnerPath, count: 1 }]))
})
