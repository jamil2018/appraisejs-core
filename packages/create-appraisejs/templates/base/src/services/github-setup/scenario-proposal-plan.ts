import { createHash } from 'node:crypto'

import { compilePortablePlaywrightPlan, nativeOperation, type NativePlan } from '@/lib/native-compiler/compiler'
import {
  exactScenarioReference,
  scenarioNoteSchema,
  type ScenarioNote,
  type ScenarioReference,
} from '@/lib/repository-collaboration/scenario-thread'
import {
  eligibleExpectedValue as eligible,
  expectedPatterns,
} from '@/lib/repository-collaboration/scenario-proposal-expected'
import {
  scenarioProposalResult,
  type ScenarioExpectedEdit,
  type ScenarioProposalScope,
  type ScenarioProposalResult,
  type ScenarioProposalTarget,
} from '@/lib/repository-collaboration/scenario-proposal'

import { scenarioReferences, scenarioRunner, type ScenarioChangedLine, type ScenarioReview } from './scenario-review'

type ReviewScenario = ScenarioReview['scenarios'][number]
type ProposedOperation = ScenarioProposalTarget['operation']
type VerifiedAssertion = ScenarioProposalTarget & { id: string; before: string }
const allowedOperations = new Map<string, ProposedOperation>([
  [nativeOperation.title, 'title'],
  [nativeOperation.urlContains, 'route'],
])

function selected(references: ScenarioReference[], line: ScenarioChangedLine) {
  return references.some(
    ({ file, hunk, anchor, end }) =>
      file === line.file &&
      hunk === line.hunk &&
      anchor.side === line.side &&
      line.line >= anchor.line &&
      line.line <= (end ?? anchor.line),
  )
}

function stepToken(scope: ScenarioProposalScope, stepId: string) {
  return createHash('sha256')
    .update(
      JSON.stringify(['scenario-assertion/v1', scope.projectId, scope.view, scope.revision, scope.scenarioId, stepId]),
    )
    .digest('hex')
}

type Selection = {
  review: ScenarioReview
  scenario: ReviewScenario
  scope: ScenarioProposalScope
  references: ScenarioReference[]
  plan: NativePlan['steps']
}

function assertionTarget(input: Selection, step: ReviewScenario['steps'][number]): VerifiedAssertion[] {
  const operation = allowedOperations.get(step.operationId)
  const prepared = input.plan.find(item => item.stepId === step.id && item.operationId === step.operationId)
  const expected = prepared?.inputs.expected
  if (!operation || typeof expected !== 'string' || !eligible(operation, expected)) return []
  const declaration = '    const expected = ' + JSON.stringify(expected)
  return step.code
    .filter(line => line.side === 'new' && line.text === declaration && selected(input.references, line))
    .map(line => ({
      id: step.id,
      step: stepToken(input.scope, step.id),
      path: input.scenario.path,
      line: line.line,
      before: line.text,
      operation,
      expected,
    }))
}

export function verifiedScenarioAssertions(input: Selection) {
  const { review, scenario, scope, references } = input
  if (review.revision !== scope.revision || scenario.id !== scope.scenarioId) return { status: 'stale' } as const
  const known = scenarioReferences(review, scenario)
  if (references.some(source => !exactScenarioReference(source, known))) return { status: 'invalid' } as const
  const shared = scenarioRunner(review, scenario.id)?.path
  if (references.some(source => source.path === shared)) return { status: 'unsupported', reason: 'shared' } as const
  const targets = scenario.steps.flatMap(step => assertionTarget(input, step))
  if (!targets.length || new Set(targets.map(({ step }) => step)).size !== targets.length)
    return { status: 'unsupported', reason: 'selection' } as const
  return { status: 'verified', targets } as const
}

/**
 * Test-only intent contract. User notes are untrusted text and may contain pasted material.
 * No external transport may consume this object.
 */
export function scenarioProposalIntent(input: Selection, notes: ScenarioNote[]) {
  if (
    !notes.length ||
    notes.length > 8 ||
    notes.some(note => note.text.length > 500 || !scenarioNoteSchema.safeParse(note).success)
  )
    return null
  const references = notes.flatMap(({ source }) => (source ? [source] : []))
  const selection = verifiedScenarioAssertions({ ...input, references })
  if (selection.status !== 'verified') return null
  const ordered = notes.map(({ text, source }) => {
    const matches = selection.targets.filter(
      target =>
        source &&
        source.path === target.path &&
        source.anchor.side === 'new' &&
        target.line >= source.anchor.line &&
        target.line <= (source.end ?? source.anchor.line),
    )
    return { text, step: matches.length === 1 ? matches[0].step : undefined }
  })
  if (notes.some(({ source }, index) => source && !ordered[index].step)) return null
  return {
    revision: stepToken(input.scope, ''),
    notes: ordered,
    operations: selection.targets.map(({ step, operation, expected }) => ({
      step,
      operation,
      current: { expected },
      inputs: {
        expected: {
          type: 'string',
          maxLength: 160,
          pattern: expectedPatterns[operation].source,
          flags: expectedPatterns[operation].flags,
        },
      },
    })),
  }
}

function replaceExpected(plan: NativePlan['steps'], targets: VerifiedAssertion[], edits: ScenarioExpectedEdit[]) {
  const expectedById = new Map(targets.map((target, index) => [target.id, edits[index].expected]))
  return plan.map(step =>
    expectedById.has(step.stepId)
      ? { ...step, inputs: { ...step.inputs, expected: expectedById.get(step.stepId)! } }
      : step,
  )
}

type Compilation = ReturnType<typeof compilePortablePlaywrightPlan>
function sourceChanges(base: Compilation, candidate: Compilation, targets: VerifiedAssertion[]) {
  const original = base.source.split('\n')
  const changed = candidate.source.split('\n')
  if (original.length !== changed.length) throw new Error('Unexpected generated line changes.')
  const lines = new Map(targets.map(target => [target.line, target.before]))
  return original.flatMap<ScenarioProposalResult['changes'][number]>((before, index) => {
    const after = changed[index]
    const line = index + 1
    if (before === after) return []
    if (lines.get(line) === before) return [{ kind: 'assertion' as const, line, before, after }]
    if (before.startsWith('const report = ') && before.replace(base.planHash, candidate.planHash) === after)
      return [{ kind: 'metadata' as const, line, before, after }]
    throw new Error('Proposal changed generated code outside the selected assertions.')
  })
}

/** Compile a derived copy of the approved plan. Neither source file is used as editable input. */
function scriptIdentity({ compiler, planHash, sourceHash }: Compilation) {
  return { compilerVersion: compiler.version, planHash, sourceHash }
}

export function compileScenarioProposal(
  plan: NativePlan['steps'],
  approvedSource: string | undefined,
  targets: VerifiedAssertion[],
  edits: ScenarioExpectedEdit[],
) {
  const chosen = edits.map(edit => targets.find(target => target.step === edit.step))
  if (!chosen.every(target => target !== undefined) || !edits.length || new Set(chosen).size !== edits.length)
    return { status: 'unsupported', reason: 'edit' } as const
  if (chosen.some((target, index) => !eligible(target.operation, edits[index].expected)))
    return { status: 'unsupported', reason: 'edit' } as const
  if (chosen.some((target, index) => target.expected === edits[index].expected))
    return { status: 'unsupported', reason: 'unchanged' } as const
  const base = compilePortablePlaywrightPlan(plan)
  if (base.source !== approvedSource) return { status: 'stale' } as const
  const candidate = compilePortablePlaywrightPlan(replaceExpected(plan, chosen, edits))
  const changes = sourceChanges(base, candidate, chosen)
  if (changes.length !== chosen.length + 1) throw new Error('Incomplete generated proposal.')
  return {
    status: 'compiled',
    proposal: scenarioProposalResult.parse({ path: chosen[0].path, changes }),
    scripts: { approved: scriptIdentity(base), proposal: scriptIdentity(candidate) },
  } as const
}
