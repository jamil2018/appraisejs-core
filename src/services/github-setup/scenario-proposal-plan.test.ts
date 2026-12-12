import { createHash } from 'node:crypto'

import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { compilePortablePlaywrightPlan, nativeOperation, type NativePlan } from '@/lib/native-compiler/compiler'
import {
  scenarioExpectedEdit,
  scenarioPreviewRequest,
  type ScenarioProposalScope,
} from '@/lib/repository-collaboration/scenario-proposal'
import type { ScenarioNote, ScenarioReference } from '@/lib/repository-collaboration/scenario-thread'
import { playwrightRunnerPath } from '@/lib/project-export/playwright-project'

import { compileScenarioProposal, scenarioProposalIntent, verifiedScenarioAssertions } from './scenario-proposal-plan'
import type { ScenarioReview } from './scenario-review'

const path = 'appraise-playwright/scenarios/001.cjs'
const scope: ScenarioProposalScope = {
  projectId: 'fixture-project',
  view: 'staged',
  revision: 'a'.repeat(64),
  scenarioId: 'fixture-scenario',
}
const plan: NativePlan['steps'] = [
  { stepId: 'open', operationId: nativeOperation.navigate, version: '1', inputs: {} },
  { stepId: 'route', operationId: nativeOperation.urlContains, version: '1', inputs: { expected: '/receipt' } },
  { stepId: 'title', operationId: nativeOperation.title, version: '1', inputs: { expected: 'Receipt' } },
]
const approved = compilePortablePlaywrightPlan(plan)
const source = approved.source.split('\n')
const scenario: ScenarioReview['scenarios'][number] = {
  id: scope.scenarioId,
  path,
  title: 'Fixture receipt',
  intent: ['Approved fixture intent'],
  steps: approved.reviewSteps.map(({ stepId, operationId, firstLine, lastLine }) => ({
    id: stepId,
    operationId,
    title: stepId,
    explanation: 'Fixture',
    code: source.slice(firstLine - 1, lastLine).map((text, offset) => ({
      text,
      side: 'new',
      line: firstLine + offset,
      file: 1,
      hunk: 0,
    })),
  })),
}
const review: ScenarioReview = { revision: scope.revision, runner: null, other: [], scenarios: [scenario], omitted: 0 }
const references: ScenarioReference[] = approved.reviewSteps.slice(1).map(step => ({
  path,
  file: 1,
  hunk: 0,
  anchor: { side: 'new', line: step.firstLine + 1 },
}))
const input = { plan, review, scenario, scope, references }
const notes: ScenarioNote[] = [
  { id: '2f538165-92c9-4e24-8aaa-27d2926aacc1', text: 'Expect the route /orders.', source: references[0] },
  { id: '2f538165-92c9-4e24-8aaa-27d2926aacc2', text: 'Use Order Receipt as the title.', source: references[1] },
]

function verified(value = input) {
  const result = verifiedScenarioAssertions(value)
  if (result.status !== 'verified') throw new Error('Fixture did not select verified assertions.')
  return result.targets
}

describe('Scenario Review local compiler', () => {
  it('derives a file-free ordered intent and compiles only the two synthetic expected-value changes', async () => {
    const intent = scenarioProposalIntent(input, notes)!
    const [route, title] = verified()
    expect(intent).toEqual({
      revision: expect.stringMatching(/^[a-f0-9]{64}$/),
      notes: [
        { text: notes[0].text, step: route.step },
        { text: notes[1].text, step: title.step },
      ],
      operations: [
        {
          step: route.step,
          operation: 'route',
          current: { expected: '/receipt' },
          inputs: { expected: expect.objectContaining({ type: 'string', maxLength: 160 }) },
        },
        {
          step: title.step,
          operation: 'title',
          current: { expected: 'Receipt' },
          inputs: { expected: expect.objectContaining({ type: 'string', maxLength: 160 }) },
        },
      ],
    })
    const serialized = JSON.stringify(intent)
    for (const restricted of [
      path,
      scope.projectId,
      scope.scenarioId,
      scope.revision,
      'const expected',
      'file',
      'locator',
    ])
      expect(serialized).not.toContain(restricted)
    const synthetic = vi.fn(async (payload: typeof intent) =>
      [...payload.operations].reverse().map(({ step, operation }) => ({
        step,
        expected: operation === 'title' ? 'Order Receipt' : '/orders',
      })),
    )
    const edits = z
      .array(scenarioExpectedEdit)
      .max(2)
      .parse(await synthetic(intent))
    const result = compileScenarioProposal(plan, approved.source, [route, title], edits)
    expect(result.status).toBe('compiled')
    if (result.status !== 'compiled') throw new Error('Proposal did not compile.')
    expect(result.proposal.changes.filter(change => change.kind === 'assertion')).toEqual([
      {
        kind: 'assertion',
        line: route.line,
        before: '    const expected = "/receipt"',
        after: '    const expected = "/orders"',
      },
      {
        kind: 'assertion',
        line: title.line,
        before: '    const expected = "Receipt"',
        after: '    const expected = "Order Receipt"',
      },
    ])
    const candidate = [...source]
    for (const change of result.proposal.changes) {
      expect(source[change.line - 1]).toBe(change.before)
      candidate[change.line - 1] = change.after
    }
    const independentlyCompiled = compilePortablePlaywrightPlan([
      plan[0],
      { ...plan[1], inputs: { expected: '/orders' } },
      { ...plan[2], inputs: { expected: 'Order Receipt' } },
    ])
    expect(candidate.join('\n')).toBe(independentlyCompiled.source)
    expect(result.scripts).toEqual({
      approved: {
        compilerVersion: approved.compiler.version,
        planHash: approved.planHash,
        sourceHash: 'sha256:' + createHash('sha256').update(approved.source).digest('hex'),
      },
      proposal: {
        compilerVersion: independentlyCompiled.compiler.version,
        planHash: independentlyCompiled.planHash,
        sourceHash: 'sha256:' + createHash('sha256').update(independentlyCompiled.source).digest('hex'),
      },
    })
    expect(compilePortablePlaywrightPlan(plan).source).toBe(approved.source)
    const open = approved.reviewSteps[0]
    expect(candidate.slice(open.firstLine - 1, open.lastLine)).toEqual(source.slice(open.firstLine - 1, open.lastLine))
    expect(candidate.join('\n')).toContain('actual.includes(expected)')
    expect(candidate.join('\n')).toContain('actual === expected')
    expect(synthetic).toHaveBeenCalledExactlyOnceWith(intent)
  })

  it('refuses an ambiguous range that spans two editable assertions', () => {
    const sharedRange = { ...references[0], end: references[1].anchor.line }
    expect(verifiedScenarioAssertions({ ...input, references: [sharedRange] })).toMatchObject({
      status: 'verified',
      targets: [{ operation: 'route' }, { operation: 'title' }],
    })
    expect(scenarioProposalIntent(input, [{ ...notes[0], source: sharedRange }])).toBeNull()
  })

  it('changes opaque step references across projects, views and revisions and refuses a foreign token', () => {
    const [route] = verified()
    const [other] = verified({ ...input, scope: { ...scope, projectId: 'different-project' } })
    const [working] = verified({ ...input, scope: { ...scope, view: 'working' } })
    const revision = 'b'.repeat(64)
    const [later] = verified({ ...input, scope: { ...scope, revision }, review: { ...review, revision } })
    expect(new Set([route.step, other.step, working.step, later.step]).size).toBe(4)
    expect(
      compileScenarioProposal(plan, approved.source, [route], [{ step: other.step, expected: '/orders' }]),
    ).toEqual({ status: 'unsupported', reason: 'edit' })
  })

  it('refuses stale input, wrong side, changed source and unqualified or unchanged values', () => {
    expect(verifiedScenarioAssertions({ ...input, scope: { ...scope, revision: 'f'.repeat(64) } })).toEqual({
      status: 'stale',
    })
    expect(
      verifiedScenarioAssertions({
        ...input,
        references: [{ ...references[0], anchor: { ...references[0].anchor, side: 'old' } }],
      }),
    ).toEqual({ status: 'invalid' })
    const [route] = verified()
    const compile = (value: string, approvedSource = approved.source) =>
      compileScenarioProposal(plan, approvedSource, [route], [{ step: route.step, expected: value }])
    expect(compile('/orders', approved.source + '\n')).toEqual({ status: 'stale' })
    expect(compile('https://example.invalid')).toEqual({ status: 'unsupported', reason: 'edit' })
    expect(compile('/receipt')).toEqual({ status: 'unsupported', reason: 'unchanged' })
  })

  it('refuses a new text assertion without an approved locator and keeps a verified shared helper out of the editor', () => {
    const locatorFree = { ...input, edit: { operation: 'add-text-assertion', expected: 'Receipt' } }
    expect(scenarioPreviewRequest.safeParse({ scope, references, edit: locatorFree.edit }).success).toBe(false)
    const shared = { ...references[0], path: playwrightRunnerPath, file: 4 }
    const runner = {
      path: playwrightRunnerPath,
      code: [{ ...shared.anchor, text: 'fixture helper', file: shared.file, hunk: shared.hunk }],
      dependents: [{ id: scenario.id, title: scenario.title, path, verified: true }],
      registration: [],
    }
    const selected = { ...input, review: { ...review, runner }, references: [references[0], shared] }
    expect(verifiedScenarioAssertions(selected)).toEqual({ status: 'unsupported', reason: 'shared' })
    expect(scenarioProposalIntent(selected, [{ ...notes[0], source: shared }])).toBeNull()
  })
})
