import type { Prisma } from '@prisma/client'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import {
  parseNativeApiClientConfiguration,
  applyNativeApiClientConfiguration,
} from '@/lib/engine-native/native-api-client-authoring'
import { stepInvocationSchema } from '../../../packages/cucumber-runtime/src/step-definitions/invocation-contracts'
import {
  isIndependentNativePreview,
  prepareSharedResourceMutationInTransaction,
} from '@/services/coordinator/quality-journey-shared-resource-guard-service'

export async function saveNativeApiClientConfiguration(
  tx: Prisma.TransactionClient,
  input: { projectId: string; caseId: string; expectedUpdatedAt: Date; configuration: string | null },
) {
  if (!(await isIndependentNativePreview(tx, input.projectId, input.caseId)))
    throw Error('Only a verified independent editable scenario can configure native API clients.')
  const current = await tx.testCase.findFirst({
    where: { id: input.caseId, targetProjectId: input.projectId, archivedAt: null, updatedAt: input.expectedUpdatedAt },
    select: {
      id: true,
      updatedAt: true,
      collaborationManaged: true,
      nativeSessionResourceJson: true,
      nativeFlowJson: true,
      steps: { select: { id: true, invocationJson: true, order: true }, orderBy: { order: 'asc' } },
      flowBlocks: { select: { id: true }, take: 1 },
    },
  })
  if (!current || current.collaborationManaged) throw Error('This scenario changed or is not independently editable.')
  const config = parseNativeApiClientConfiguration(input.configuration)
  if (config) {
    if (current.flowBlocks.length || current.nativeSessionResourceJson || current.nativeFlowJson) throw Error('Credential-bound API clients require a flat API-only scenario.')
    const steps = current.steps.map(s => {
      const invocation = stepInvocationSchema.parse(JSON.parse(s.invocationJson))
      return { stepId: s.id, operationId: invocation.step.id, inputs: invocation.inputs }
    })
    applyNativeApiClientConfiguration({ caseId: current.id, apiClients: config, steps })
  }
  await prepareSharedResourceMutationInTransaction(tx, input.projectId, {
    existing: [{ kind: 'TEST_CASE', resourceId: current.id }],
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
    data: { nativeApiClientResourceJson: config ? canonicalContractJson(config) : null, updatedAt },
  })
  if (updated.count !== 1) throw Error('The scenario changed; reopen before saving API-client resources.')
}
