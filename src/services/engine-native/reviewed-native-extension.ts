import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import {
  stepDefinitionContentHash,
  type StepInvocation,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts'
import type { SealedRuntimeStepDefinition } from '@/lib/runtime-capsule/step-definition-closure'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { reviewableText } from '@/lib/repository-collaboration/review-text'
import type { NativeEngine, ReviewedNativeExtension } from '@/lib/engine-native/artifact'

const byteHash = (text: string) => 'sha256:' + createHash('sha256').update(text).digest('hex')
const matches = (text: string, hash: string) => hash === byteHash(text) || hash === stepDefinitionContentHash(text)
const canonical = (value: unknown) => byteHash(canonicalContractJson(value))
const sensitiveName =
  /pass(?:word|code|phrase)|passwd|\bpwd\b|secret|token|api[-_ ]?key|credential|\botp\b|\bpin\b|\bcvv\b|\bcvc\b|card[-_ ]?number|session[-_ ]?id/i

/** Exact selected-engine reviewed extension source. This does not compile, execute,
 * create an Action or grant review/publishing authority. */
export async function readReviewedNativeExtension(
  tx: Prisma.TransactionClient,
  input: {
    engine: NativeEngine
    sealed: SealedRuntimeStepDefinition
    invocations: StepInvocation[]
    locators: { id: string; value: string; name: string }[]
  },
): Promise<ReviewedNativeExtension> {
  const { engine, sealed, invocations, locators } = input
  const definition = sealed.definition
  const binding = definition.execution
  if (binding.kind !== 'reviewed-extension' || binding.runtime !== 'browser')
    throw Error('Only reviewed browser extensions use this native engine path.')
  if (definition.outputs.length || invocations.some(i => i.store))
    throw Error('Custom Action outputs and stored values are not yet qualified for native execution.')
  const [row, publication] = await Promise.all([
    tx.stepReviewedExtension.findUnique({
      where: { id_version: { id: binding.extensionId, version: binding.extensionVersion } },
    }),
    tx.stepPublicationReceipt.findUnique({
      where: { stepId_stepVersion: { stepId: sealed.step.id, stepVersion: sealed.step.version } },
    }),
  ])
  if (
    !row ||
    row.revokedAt ||
    row.runtime !== 'browser' ||
    row.automationFramework !== engine.toUpperCase() ||
    row.exportName !== binding.exportName ||
    row.sourceHash !== binding.sourceHash ||
    row.compiledHash !== binding.compiledHash ||
    !matches(row.source, row.sourceHash) ||
    !matches(row.compiledSource, row.compiledHash) ||
    !publication ||
    publication.receiptHash !== sealed.hashes.publicationReceipt ||
    publication.conformanceRunId !== row.conformanceHash
  )
    throw Error('The Action no longer has an exact active reviewed extension binding.')
  const conformance = JSON.parse(row.conformanceJson)
  if (
    conformance.passed !== true ||
    (engine === 'selenium' &&
      (conformance.automationFramework !== 'SELENIUM' || conformance.trial !== 'native-webdriver-isolated-v1')) ||
    (engine === 'playwright' && conformance.automationFramework === 'SELENIUM') ||
    (row.conformanceHash !== stepDefinitionContentHash(conformance) && row.conformanceHash !== canonical(conformance))
  )
    throw Error('The native Action does not have matching passed conformance evidence.')
  if (!reviewableText(row.source, 2 * 1024 * 1024) || !reviewableText(row.compiledSource, 2 * 1024 * 1024))
    throw Error('Reviewed Action source contains text that is not eligible for portable native code review.')
  const bindings: Record<string, string> = Object.create(null)
  for (const invocation of invocations) {
    if (canonicalContractJson(invocation.step) !== canonicalContractJson(sealed.step))
      throw Error('Reviewed custom Action reference changed.')
    for (const [key, value] of Object.entries(invocation.inputs)) {
      if (!reviewableText(JSON.stringify(value), 20000) || sensitiveName.test(key))
        throw Error('A custom Action input is not eligible for portable native source.')
    }
    for (const field of definition.inputs.filter(i => i.type === 'locator')) {
      const value = invocation.inputs[field.name]
      const locator = locators.find(l => l.id === value)
      if (!locator || sensitiveName.test(locator.name) || !reviewableText(locator.value, 2000))
        throw Error('Custom Action locator is missing or not portable.')
      bindings[locator.id] = locator.value
    }
  }
  return {
    engine,
    action: sealed.step,
    definition,
    source: row.source,
    compiledSource: row.compiledSource,
    sourceHash: row.sourceHash,
    compiledHash: row.compiledHash,
    artifactHash: row.artifactHash,
    exportName: row.exportName,
    locatorBindings: bindings,
  }
}
