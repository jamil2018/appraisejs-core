import type { Prisma } from '@prisma/client'
import {
  computeStepDefinitionHashes,
  computeStepExecutableReadiness,
  computeStepReferenceHash,
  stepDefinitionSchema,
  stepDefinitionContentHash,
  stepPublicationReceiptSchema,
  stepReferenceSchema,
  validateStepInvocationInputs,
  type StepDefinition,
  type StepInvocation,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts.ts'

type ExactStepReference = StepInvocation['step']

export type RuntimeStepDefinitionRecord = {
  status: string
  definitionJson: string
  definitionHash: string
  humanProjectionHash: string | null
  agentContractHash: string | null
  executionHash: string | null
  publicationReceipt: { receiptHash: string; receiptJson: string } | null
}

export type SealedRuntimeStepDefinition = {
  step: ExactStepReference
  definition: StepDefinition
  hashes: {
    definition: string
    humanProjection: string
    agentContract: string
    execution: string
    publicationReceipt: string
  }
}

function assertPersistedIdentity(step: ExactStepReference, definition: StepDefinition) {
  const identity = definition.identity
  if (identity.id !== step.id || identity.version !== step.version || identity.status !== 'ready')
    throw new Error(`Runtime Step Definition ${step.id}@${step.version} has conflicting persisted identity.`)
}

function assertPersistedHashes(step: ExactStepReference, row: RuntimeStepDefinitionRecord, definition: StepDefinition) {
  if (computeStepReferenceHash(definition) !== step.definitionHash)
    throw new Error(`Runtime Step Definition ${step.id}@${step.version} does not match its exact reference hash.`)
  const expected = computeStepDefinitionHashes(definition)
  const actual = [row.definitionHash, row.humanProjectionHash, row.agentContractHash, row.executionHash]
  const hashes = [
    expected.definitionHash,
    expected.humanProjectionHash,
    expected.agentContractHash,
    expected.executionHash,
  ]
  if (actual.some((value, index) => value !== hashes[index]))
    throw new Error(`Runtime Step Definition ${step.id}@${step.version} has conflicting publication hashes.`)
}

function publicationReceiptFor(step: ExactStepReference, row: RuntimeStepDefinitionRecord, definition: StepDefinition) {
  if (!row.publicationReceipt?.receiptHash)
    throw new Error(`Runtime Step Definition ${step.id}@${step.version} is missing publication evidence.`)
  const receipt = stepPublicationReceiptSchema.parse(JSON.parse(row.publicationReceipt.receiptJson))
  const receiptHash = stepDefinitionContentHash(receipt)
  if (receiptHash !== row.publicationReceipt.receiptHash)
    throw new Error(`Runtime Step Definition ${step.id}@${step.version} has conflicting publication evidence.`)
  const expected = [
    step.id,
    step.version,
    row.definitionHash,
    row.humanProjectionHash,
    row.agentContractHash,
    row.executionHash,
  ]
  const actual = [
    receipt.step.id,
    receipt.step.version,
    receipt.definitionHash,
    receipt.humanProjectionHash,
    receipt.agentContractHash,
    receipt.executionHash,
  ]
  if (actual.some((value, index) => value !== expected[index]))
    throw new Error(
      `Runtime Step Definition ${step.id}@${step.version} has publication evidence for another definition.`,
    )
  const readiness = computeStepExecutableReadiness(definition, receipt.registryManifestHash, receipt.conformanceRunId)
  if (stepDefinitionContentHash(readiness) !== stepDefinitionContentHash(receipt.executableReadiness))
    throw new Error(`Runtime Step Definition ${step.id}@${step.version} has stale executable readiness evidence.`)
  return receiptHash
}

function sealedDefinition(step: ExactStepReference, row: RuntimeStepDefinitionRecord): SealedRuntimeStepDefinition {
  if (row.status !== 'ready' && row.status !== 'deprecated')
    throw new Error(`Runtime Step Definition ${step.id}@${step.version} is not executable.`)
  const definition = stepDefinitionSchema.parse(JSON.parse(row.definitionJson))
  assertPersistedIdentity(step, definition)
  assertPersistedHashes(step, row, definition)
  const publicationReceiptHash = publicationReceiptFor(step, row, definition)
  return {
    step,
    definition,
    hashes: {
      definition: row.definitionHash,
      humanProjection: row.humanProjectionHash!,
      agentContract: row.agentContractHash!,
      execution: row.executionHash!,
      publicationReceipt: publicationReceiptHash,
    },
  }
}

export async function resolveRuntimeStepDefinitionClosure(
  roots: ExactStepReference[],
  read: (step: ExactStepReference) => Promise<RuntimeStepDefinitionRecord | null>,
): Promise<SealedRuntimeStepDefinition[]> {
  const resolved = new Map<string, SealedRuntimeStepDefinition>()
  const visiting = new Set<string>()

  const visit = async (unparsed: ExactStepReference): Promise<void> => {
    const step = stepReferenceSchema.parse(unparsed)
    const key = `${step.id}@${step.version}#${step.definitionHash}`
    if (resolved.has(key)) return
    if (visiting.has(key))
      throw new Error(`Runtime Step Definition closure contains a cycle at ${step.id}@${step.version}.`)
    visiting.add(key)
    try {
      const row = await read(step)
      if (!row) throw new Error(`Runtime Step Definition ${step.id}@${step.version} is not ready.`)
      const sealed = sealedDefinition(step, row)
      const { definition } = sealed
      if (definition.execution.kind === 'composition')
        for (const child of definition.execution.steps) await visit(child.step)
      resolved.set(key, sealed)
    } finally {
      visiting.delete(key)
    }
  }

  for (const root of roots) await visit(root)
  return [...resolved.values()].sort((left, right) => {
    const leftKey = `${left.step.id}@${left.step.version}#${left.step.definitionHash}`
    const rightKey = `${right.step.id}@${right.step.version}#${right.step.definitionHash}`
    return leftKey.localeCompare(rightKey)
  })
}

export async function resolveAuthoredDefinitions(input: {
  invocations: StepInvocation[]
  prisma: Pick<Prisma.TransactionClient, 'stepDefinition'>
}) {
  const sealedDefinitions = await resolveRuntimeStepDefinitionClosure(
    input.invocations.map(invocation => invocation.step),
    async step =>
      input.prisma.stepDefinition.findUnique({
        where: { id_version: { id: step.id, version: step.version } },
        include: { publicationReceipt: true },
      }),
  )
  const definitionByRef = new Map(
    sealedDefinitions.map(definition => [`${definition.step.id}@${definition.step.version}`, definition.definition]),
  )
  const locatorIds = new Set<string>()
  for (const invocation of input.invocations) {
    const definition = definitionByRef.get(`${invocation.step.id}@${invocation.step.version}`)
    if (!definition) throw new Error('Authored Step Invocation is missing its sealed Step Definition.')
    validateStepInvocationInputs(definition, invocation.inputs)
    for (const inputDefinition of definition.inputs.filter(item => item.type === 'locator')) {
      const value = invocation.inputs[inputDefinition.name]
      if (typeof value !== 'string' || !value)
        throw new Error(`Authored locator input ${inputDefinition.name} must reference a target-owned locator ID.`)
      locatorIds.add(value)
    }
  }
  return { sealedDefinitions, definitionByRef, locatorIds }
}
