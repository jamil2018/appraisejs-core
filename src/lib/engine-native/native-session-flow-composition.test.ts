import { describe, expect, it } from 'vitest'
import { preparePlaywrightArtifact } from './playwright'
import { prepareSeleniumArtifact } from './selenium'
import { sealNativeArtifact } from './artifact'
import { prepareNativeFlow } from './native-scenario-flow'
import { validateNativeSessionCases } from './native-session-contract'
import { nativeSessionFlowTestPlan } from './native-session-test-plans'

describe('Named browser sessions use the same reviewed occurrence program as ordinary native flow', () => {
  it.each(['playwright', 'selenium'] as const)('seals exact %s session-plus-flow source and evidence', engine => {
    const plan = nativeSessionFlowTestPlan()
    expect(validateNativeSessionCases(plan.cases)).toBe(true)
    const prepared = prepareNativeFlow(plan.cases[0])
    const artifact = sealNativeArtifact({
      projectId: 'owned-session-flow',
      engine,
      plan,
      generated: engine === 'playwright' ? preparePlaywrightArtifact(plan) : prepareSeleniumArtifact(plan),
    })
    expect(artifact.artifact.cases[0].flow).toEqual(prepared.evidence)
    const source = artifact.artifact.files.find(f => f.path.startsWith('tests/'))!.source
    expect(source).toContain('exact bounded authored occurrence program')
    expect(source).toContain('sessions.authenticate(')
    expect(source).toContain('flowDecision(')
    expect(source).toContain('sessions.close(')
    expect(prepared.evidence?.branches).toHaveLength(2)
    expect(prepared.evidence?.steps.filter(s => s.templateStepId === 'check-bob-repeat')).toHaveLength(2)
    expect(artifact.artifact.stepMappings.filter(s => s.caseId === plan.cases[0].caseId).map(s => s.stepId)).toEqual(
      prepared.steps.map(s => s.stepId),
    )
  })
  it('refuses conditional, repeated, dynamic or misplaced resource operations and missing cleanup', () => {
    const conditional = nativeSessionFlowTestPlan()
    const flow = conditional.cases[0].flow!
    const auth = flow.setup.splice(1, 1)[0]!
    flow.setup.splice(1, 0, {
      kind: 'if',
      id: 'unsafe',
      condition: { kind: 'literal', value: true },
      then: [auth],
      else: [],
    })
    expect(() => validateNativeSessionCases(conditional.cases)).toThrow(/once outside/)
    const repeated = nativeSessionFlowTestPlan()
    const repeatFlow = repeated.cases[0].flow!
    repeatFlow.body[1] = { kind: 'repeat', id: 'bad-repeat', count: 2, children: [repeatFlow.body[1]] }
    expect(() => validateNativeSessionCases(repeated.cases)).toThrow(/once outside/)
    const misplaced = nativeSessionFlowTestPlan()
    const misplacedFlow = misplaced.cases[0].flow!
    misplacedFlow.body.unshift(misplacedFlow.setup.splice(1, 1)[0])
    expect(() => validateNativeSessionCases(misplaced.cases)).toThrow(/during setup/)
    const unsafe = nativeSessionFlowTestPlan()
    const node = unsafe.cases[0].flow!.setup[0]
    if (node.kind !== 'action') throw Error('fixture mismatch')
    node.inputs = { session: { kind: 'literal', value: 'bob' } }
    expect(() => validateNativeSessionCases(unsafe.cases)).toThrow(/not qualified/)
    const noClose = nativeSessionFlowTestPlan()
    noClose.cases[0].flow!.teardown.pop()
    noClose.cases[0].steps.pop()
    expect(() => validateNativeSessionCases(noClose.cases)).toThrow(/close every resource/)
  })
})
