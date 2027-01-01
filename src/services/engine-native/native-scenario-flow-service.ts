import type { Prisma } from '@prisma/client'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { nativeScenarioFlowSchema, prepareNativeFlow } from '@/lib/engine-native/native-scenario-flow'
import {
  isIndependentNativePreview,
  prepareSharedResourceMutationInTransaction,
} from '@/services/coordinator/quality-journey-shared-resource-guard-service'
import { readSavedNativeScenarioPlan } from './saved-scenario-source'

/** Explicit independent case authoring only, no execution or source generation.
 * CAS binds the flow to the exact saved Action templates. */
export async function saveIndependentNativeFlow(
  tx: Prisma.TransactionClient,
  input: { projectId: string; caseId: string; expectedUpdatedAt: Date; flowText: string | null },
) {
  if (!(await isIndependentNativePreview(tx, input.projectId, input.caseId)))
    throw Error('Native flow authoring requires an independent editable scenario.')
  const current = await tx.testCase.findFirst({
    where: { id: input.caseId, targetProjectId: input.projectId, archivedAt: null },
    select: { updatedAt: true, collaborationManaged: true },
  })
  if (!current || current.updatedAt.getTime() !== input.expectedUpdatedAt.getTime())
    throw Error('The saved scenario changed; reopen it before authoring native flow.')
  if (current.collaborationManaged)
    throw Error('Executable native flow is not yet qualified for collaborative scenario exchange.')
  let flow = null
  if (input.flowText !== null) {
    if (Buffer.byteLength(input.flowText) > 64 * 1024) throw Error('Native flow authoring exceeds its 64 KiB limit.')
    flow = nativeScenarioFlowSchema.parse(JSON.parse(input.flowText))
    const { plan } = await readSavedNativeScenarioPlan(tx, { ...input, flowOverride: flow })
    prepareNativeFlow(plan.cases[0])
  }
  await prepareSharedResourceMutationInTransaction(tx, input.projectId, {
    existing: [{ kind: 'TEST_CASE', resourceId: input.caseId }],
    newRoots: [],
    deleted: [],
  })
  const updatedAt = new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1))
  const update = await tx.testCase.updateMany({
    where: {
      id: input.caseId,
      targetProjectId: input.projectId,
      archivedAt: null,
      updatedAt: input.expectedUpdatedAt,
      collaborationManaged: false,
    },
    data: { nativeFlowJson: flow ? canonicalContractJson(flow) : null, updatedAt },
  })
  if (update.count !== 1) throw Error('The saved scenario changed during authoring.')
  return { updatedAt: updatedAt.toISOString() }
}
