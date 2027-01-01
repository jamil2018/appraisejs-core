import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import {
  nativeSessionConfigurationSchema,
  parseNativeSessionConfiguration,
  sessionEventOperation,
  type NativeSessionConfiguration,
} from '@/lib/engine-native/native-session-authoring'
import { validateNativeSessionCases, nativeSessionOperationIds } from '@/lib/engine-native/native-session-contract'
import { stepInvocationSchema } from '../../../packages/cucumber-runtime/src/step-definitions/invocation-contracts'
import {
  isIndependentNativePreview,
  prepareSharedResourceMutationInTransaction,
} from '@/services/coordinator/quality-journey-shared-resource-guard-service'
import type { EngineNativePlan } from '@/lib/engine-native/artifact'

type Step = EngineNativePlan['cases'][number]['steps'][number]
const definitionHash = (id: string) =>
  'sha256:' +
  createHash('sha256')
    .update(
      canonicalContractJson({
        version: 1,
        id,
        inputs: { session: 'reviewed-resource-name' },
        runtime: 'native-session-resource-action-v1',
      }),
    )
    .digest('hex')

/** Native-only action references remain explicit independent of legacy catalogue
 * handler identity. No runtime dispatch table or synthetic Cucumber step. */
export function applyNativeSessionConfiguration(
  caseId: string,
  configuration: NativeSessionConfiguration,
  steps: Step[],
) {
  const config = nativeSessionConfigurationSchema.parse(configuration)
  const known = new Set(steps.map(s => s.stepId))
  if (config.events.some(e => e.beforeStepId !== null && !known.has(e.beforeStepId)))
    throw Error('A native session event references a changed or missing saved Action.')
  const events = (before: string | null) =>
    config.events
      .filter(e => e.beforeStepId === before)
      .map(e => {
        const id = sessionEventOperation(e.operation)
        return {
          stepId: 'session:' + e.id,
          operationId: id,
          version: '1' as const,
          inputs: { session: e.session },
          action: { id, version: '1', definitionHash: definitionHash(id) },
        }
      })
  const ordered = [...steps.flatMap(step => [...events(step.stepId), step]), ...events(null)]
  if (ordered.length > 128 || new Set(ordered.map(s => s.stepId)).size !== ordered.length)
    throw Error('Native session Actions exceed the bounded case size or duplicate a step identity.')
  validateNativeSessionCases([{ caseId, sessions: config.resources, steps: ordered }])
  return { steps: ordered, sessions: config.resources }
}

export async function saveNativeSessionConfiguration(
  tx: Prisma.TransactionClient,
  input: { projectId: string; caseId: string; expectedUpdatedAt: Date; configuration: string | null },
) {
  if (!(await isIndependentNativePreview(tx, input.projectId, input.caseId)))
    throw Error('Only a verified independent editable scenario can configure native session resources.')
  const current = await tx.testCase.findFirst({
    where: { id: input.caseId, targetProjectId: input.projectId, archivedAt: null, updatedAt: input.expectedUpdatedAt },
    select: {
      id: true,
      updatedAt: true,
      collaborationManaged: true,
      nativeApiClientResourceJson: true,
      nativeFlowJson: true,
      steps: { select: { id: true, invocationJson: true, order: true }, orderBy: { order: 'asc' } },
      flowBlocks: { select: { id: true }, take: 1 },
    },
  })
  if (!current) throw Error('The scenario changed; reopen it before editing session resources.')
  if (current.collaborationManaged)
    throw Error('Native session resources are not yet qualified for collaborative scenario exchange.')
  if (current.nativeFlowJson)
    throw Error('Remove the reviewed executable flow before changing its session resource events.')
  const config = parseNativeSessionConfiguration(input.configuration)
  if (config) {
    if (current.flowBlocks.length || current.nativeApiClientResourceJson || current.nativeFlowJson)
      throw Error('Native session resources are not yet admitted with authored grouped flow blocks.')
    const steps = current.steps.map(s => {
      const invocation = stepInvocationSchema.parse(JSON.parse(s.invocationJson))
      return {
        stepId: s.id,
        operationId: invocation.step.id,
        version: '1' as const,
        inputs: invocation.inputs as Step['inputs'],
        action: invocation.step,
      }
    })
    if (steps.some(s => nativeSessionOperationIds.some(id => id === s.operationId)))
      throw Error('Nested native session event configuration is not qualified.')
    applyNativeSessionConfiguration(current.id, config, steps)
  }
  await prepareSharedResourceMutationInTransaction(tx, input.projectId, {
    existing: [{ kind: 'TEST_CASE', resourceId: input.caseId }],
    newRoots: [],
    deleted: [],
  })
  const updatedAt = new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1))
  const updated = await tx.testCase.updateMany({
    where: {
      id: current.id,
      targetProjectId: input.projectId,
      archivedAt: null,
      updatedAt: input.expectedUpdatedAt,
      collaborationManaged: false,
    },
    data: { nativeSessionResourceJson: config ? canonicalContractJson(config) : null, updatedAt },
  })
  if (updated.count !== 1) throw Error('The scenario changed; reopen it before editing session resources.')
}
