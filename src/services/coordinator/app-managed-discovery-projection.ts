import { featurePathSchema, featureRelationSchema } from '@/lib/quality-journey/discovery-contracts'
import { z } from 'zod'
import {
  qualityJourneyContractVersion,
  resourceResolutionBundleSchema,
  targetObservationBundleSchema,
} from '@/lib/quality-journey'
import type { prepareAppManagedDiscoveryTask } from './app-managed-discovery-task'
import type { ManagedDiscoveryRole } from './app-managed-discovery-contract'
import type { readInternalScoutEvidence } from './quality-journey-discovery-browser-service'
import { builtInStepDefinitions } from '../../../packages/cucumber-runtime/src/step-definitions'
import { computeStepDefinitionHashes } from '../../../packages/cucumber-runtime/src/step-definitions/contracts'
import { defaultOperationDefinitions } from '@/lib/operation-catalog'
import { hashAutomationMaterialization } from '@/lib/quality-journey/automation-contracts'
import { reviewedScoutSnapshot } from '@/lib/quality-journey/managed-scout-snapshot'

type DiscoveryTask = Awaited<ReturnType<typeof prepareAppManagedDiscoveryTask>>
type ScoutData = {
  evidence: Awaited<ReturnType<typeof readInternalScoutEvidence>>
  reviewedPageSet: boolean
}

/** Fact indices stay stable across prompting, validation and restart. */
export function indexAppManagedScoutFacts(data: ScoutData) {
  let nextIndex = 0
  return (data.reviewedPageSet ? data.evidence : data.evidence.slice(0, 1)).map(page => ({
    page,
    facts: page.facts.map(fact => ({ factIndex: nextIndex++, fact })),
  }))
}

/** Freeze the executable dependency of a selected built-in before any Automator work is issued. */
export function pinnedDiscoveryOperation(resourceId: string, resources: Array<{ id: string; contentHash: string }>) {
  const definition = builtInStepDefinitions.find(
    row => resourceId === `step:${row.identity.id}:${row.identity.version}`,
  )
  if (!definition || definition.identity.status !== 'ready' || definition.execution.kind !== 'operation') return null
  if (
    resources.find(row => row.id === resourceId)?.contentHash !== computeStepDefinitionHashes(definition).definitionHash
  )
    throw new Error('Selected Step Definition differs from the frozen READY source.')
  const execution = definition.execution
  const operation = defaultOperationDefinitions.find(
    row =>
      row.id === definition.identity.id &&
      row.version === definition.identity.version &&
      row.handler.id === execution.handlerId &&
      row.handler.version === execution.handlerVersion,
  )
  if (!operation) throw new Error('Selected Step Definition has no exact pinned canonical operation.')
  const id = `operation:${operation.id}:${operation.version}`
  if (resources.find(row => row.id === id)?.contentHash !== hashAutomationMaterialization(operation))
    throw new Error('Pinned canonical operation differs from the frozen Discovery resource.')
  return id
}

// Only server-authored rules and numeric positions may enter feedback or diagnostics.
export class ResourceSelectionError extends Error {
  constructor(
    readonly issueCode:
      | 'RESOURCE_INDEX'
      | 'REQUIREMENT_INDEX'
      | 'DUPLICATE_PAIR'
      | 'DESTINATION'
      | 'OWNERSHIP'
      | 'PINNED_OPERATION'
      | 'COVERAGE'
      | 'INVALID_SHAPE',
    message: string,
  ) {
    super(message)
  }
}

const index = z.number().int().nonnegative()
const rationale = z.string().trim().min(1).max(8000)
const scoutSelection = z
  .object({
    equivalentBehaviors: z
      .array(z.strictObject({ requirementIndex: index, knowledgeIndex: index }))
      .max(24)
      .optional(),
    reviewIndexes: z.array(index).max(24).optional(),
    featureMap: z
      .array(
        z.strictObject({
          path: featurePathSchema,
          factIndexes: z.array(index).min(1).max(64),
          requirementIndexes: z.array(index).max(64),
          relationships: z.array(z.strictObject({ kind: featureRelationSchema, target: index })).max(12),
        }),
      )
      .max(48)
      .optional(),
    factIndexes: z.array(index).min(1).max(512),
  })
  .strict()
const resourceSelection = z
  .object({
    destinationResourceIndex: index,
    classifications: z
      .array(
        z
          .object({
            resourceIndex: index,
            requirementIndex: index,
            classification: z.enum(['COMPATIBLE', 'INCOMPATIBLE', 'STALE', 'CROSS_TARGET']),
            rationale,
          })
          .strict(),
      )
      .max(512),
    missing: z.array(z.object({ requirementIndex: index, rationale }).strict()).max(512),
  })
  .strict()

/** Keep the prior choices useful across isolated workers without copying free text. */
export function resourceChoiceSummary(value: unknown) {
  const parsed = resourceSelection.safeParse(value)
  if (!parsed.success) return undefined
  const { destinationResourceIndex, classifications, missing } = parsed.data
  return {
    destinationResourceIndex,
    pairs: classifications.map(c => [c.resourceIndex, c.requirementIndex, c.classification]),
    missingRequirementIndices: missing.map(c => c.requirementIndex),
  }
}

export function projectFeatureMap(
  features: NonNullable<z.infer<typeof scoutSelection>['featureMap']>,
  selected: number[],
  observations: { observationId: string }[],
  requirements: { requirementId: string }[],
) {
  const ids = requirements.map(r => r.requirementId).sort()
  function resolve(indexes: number[], lookup: (index: number) => string | undefined) {
    return [...new Set(indexes)]
      .map(index => {
        const value = lookup(index)
        if (!value) throw new Error('Feature reference outside selected evidence or approved requirements.')
        return value
      })
      .sort()
  }
  return features.map(({ path, relationships, factIndexes, requirementIndexes }) => ({
    path,
    relationships,
    observationIds: resolve(factIndexes, i => observations[selected.indexOf(i)]?.observationId),
    requirementIds: resolve(requirementIndexes, i => ids[i]),
  }))
}

/** Simple closed JSON schema for native structured output: no references or principal fields. */
export function managedDiscoveryNativeOutputSchema(role: ManagedDiscoveryRole) {
  const integer = { type: 'integer' }
  const string = { type: 'string' }
  const object = (properties: Record<string, unknown>) => ({
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  })
  return role === 'SCOUT'
    ? object({
        factIndexes: { type: 'array', items: integer },
        equivalentBehaviors: { type: 'array', items: object({ requirementIndex: integer, knowledgeIndex: integer }) },
        reviewIndexes: { type: 'array', items: integer },
        featureMap: {
          type: 'array',
          items: object({
            path: { type: 'array', items: string },
            factIndexes: { type: 'array', items: integer },
            requirementIndexes: { type: 'array', items: integer },
            relationships: {
              type: 'array',
              items: object({ kind: { type: 'string', enum: featureRelationSchema.options }, target: integer }),
            },
          }),
        },
      })
    : object({
        destinationResourceIndex: integer,
        classifications: {
          type: 'array',
          items: object({
            resourceIndex: integer,
            requirementIndex: integer,
            classification: { type: 'string', enum: ['COMPATIBLE', 'INCOMPATIBLE', 'STALE', 'CROSS_TARGET'] },
            rationale: string,
          }),
        },
        missing: { type: 'array', items: object({ requirementIndex: integer, rationale: string }) },
      })
}

/** Model chooses only bounded public indices; Appraise supplies every canonical identity, fact and evidence reference. */
export function projectAppManagedDiscoverySelection(task: DiscoveryTask, value: unknown) {
  const data = task.data
  const common = {
    cycleId: data.cycleId,
    analysisRevision: data.analysisRevision,
    analysisApproval: data.analysisApproval,
    approvedRequirementSetHash: data.approvedRequirementSetHash,
    inputArtifacts: data.inputArtifacts,
  }
  const args = { discoveryRevisionId: task.discoveryRevisionId, idempotencyKey: task.submissionIdempotencyKey }
  let bundle: Record<string, unknown>
  if (task.binding.role === 'SCOUT') {
    const selection = scoutSelection.parse(value)
    if (!('evidence' in data) || !data.evidence[0]) throw new Error('No selected captured snapshot.')
    const pages = indexAppManagedScoutFacts(data)
    const facts = pages.flatMap(({ page, facts }) => facts.map(({ fact }) => ({ page, fact })))
    if (data.designerResources) selection.factIndexes = facts.map((_, i) => i)
    const targetSnapshot = reviewedScoutSnapshot(pages.map(({ page }) => page))
    if (new Set(selection.factIndexes).size !== selection.factIndexes.length)
      throw new Error('Duplicate captured fact selection.')
    const selected = [...selection.factIndexes].sort((a, b) => a - b)
    const observations = selected.map((factIndex, ordinal) => {
      const captured = facts[factIndex]
      if (!captured) throw new Error('Captured fact index is outside the selected snapshot.')
      const { page, fact } = captured
      return {
        observationId: `app-scout-${ordinal.toString().padStart(4, '0')}`,
        snapshotId: page.snapshotId,
        routeId: page.routeId,
        environmentId: page.environmentId,
        fact,
        evidenceReceiptIds: [page.artifactId],
        confidence: 'HIGH',
        confidenceRationale: 'Exact fact captured by the scoped Appraise Discovery browser.',
        stability: 'CONDITIONAL',
        stabilityRationale: 'This fact describes the captured target snapshot and may change with the target.',
        revalidationPolicy: { triggers: ['target_changed'] },
      }
    })
    if (new Set(observations.flatMap(observation => observation.evidenceReceiptIds)).size !== pages.length)
      throw new Error('Select at least one captured fact from every reviewed page.')
    bundle = {
      ...common,
      bundleId: `app-scout:${task.binding.attemptId}`,
      observedAt: targetSnapshot.capturedAt,
      targetSnapshot,
      evidenceReceipts: pages.map(({ page: { artifactId, contentHash } }) => ({ artifactId, contentHash })),
      observations,
      ...(selection.equivalentBehaviors?.length && {
        equivalentBehaviors: selection.equivalentBehaviors.map(({ requirementIndex, knowledgeIndex }) => {
          const requirementId = (data.analysisCharter.requirements as { requirementId: string }[])
            .map(r => r.requirementId)
            .sort()[requirementIndex]
          const knowledgeId = task.knowledgeIds[knowledgeIndex]
          if (!requirementId || !knowledgeId) throw new Error('Unknown behavior reference.')
          return { requirementId, knowledgeId }
        }),
      }),
      ...(selection.reviewIndexes?.length && {
        reviewKnowledgeIds: [...new Set(selection.reviewIndexes)]
          .map(i => {
            const id = task.knowledgeIds[i]
            if (!id) throw new Error('Unknown project knowledge reference.')
            return id
          })
          .sort(),
      }),
      ...(selection.featureMap?.length && {
        featureMap: projectFeatureMap(
          selection.featureMap,
          selected,
          observations,
          data.analysisCharter.requirements as { requirementId: string }[],
        ),
      }),
    }
  } else {
    const parsed = resourceSelection.safeParse(value)
    if (!parsed.success) {
      const issues = parsed.error.issues.slice(0, 8).map(issue => {
        const path = issue.path.join('.') || 'selection'
        const rule =
          issue.code === 'unrecognized_keys'
            ? 'remove extra fields'
            : path.endsWith('rationale')
              ? 'expected 1–8000 nonblank characters'
              : path.endsWith('Index')
                ? 'expected a nonnegative integer'
                : path.endsWith('classification')
                  ? 'expected COMPATIBLE, INCOMPATIBLE, STALE or CROSS_TARGET'
                  : path === 'missing' || path === 'classifications'
                    ? 'expected an array of up to 512 entries'
                    : 'expected an object matching outputSchema'
        return `${path} (${issue.code}): ${rule}`
      })
      throw new ResourceSelectionError('INVALID_SHAPE', issues.join('; '))
    }
    const selection = parsed.data
    if (!('resources' in data.scope)) throw new Error('No frozen resource inventory.')
    const resources = data.scope.resources
    const requirements = [...(data.analysisCharter.requirements as Array<{ requirementId: string }>)].sort((a, b) =>
      a.requirementId < b.requirementId ? -1 : a.requirementId > b.requirementId ? 1 : 0,
    )
    const destination = resources[selection.destinationResourceIndex]
    if (
      !destination ||
      destination.kind !== 'MODULE' ||
      destination.sourceTargetProjectId !== task.binding.targetProjectId
    )
      throw new ResourceSelectionError(
        'DESTINATION',
        `destinationResourceIndex=${selection.destinationResourceIndex} is not a target MODULE. Choose one of these resource indices: ${resources
          .flatMap((r, i) =>
            r.kind === 'MODULE' && r.sourceTargetProjectId === task.binding.targetProjectId ? [i] : [],
          )
          .slice(0, 20)
          .join(', ')}.`,
      )
    const evidenceReceipts = data.inputArtifacts
      .map(ref => ({ artifactId: ref.artifactId, contentHash: ref.contentHash }))
      .sort((a, b) => (a.artifactId < b.artifactId ? -1 : a.artifactId > b.artifactId ? 1 : 0))
    const evidenceReceiptIds = evidenceReceipts.map(ref => ref.artifactId)
    const seen = new Map<string, number>()
    const ranks = new Map<string, number>()
    const categories: Record<string, Array<Record<string, unknown>>> = {
      reusable: [],
      incompatible: [],
      stale: [],
      crossTarget: [],
    }
    const categoryNames = {
      COMPATIBLE: 'reusable',
      INCOMPATIBLE: 'incompatible',
      STALE: 'stale',
      CROSS_TARGET: 'crossTarget',
    }
    for (const [i, choice] of selection.classifications.entries()) {
      const resource = resources[choice.resourceIndex],
        requirement = requirements[choice.requirementIndex]
      if (!resource)
        throw new ResourceSelectionError(
          'RESOURCE_INDEX',
          `classifications[${i}].resourceIndex=${choice.resourceIndex} is outside 0..${resources.length - 1}.`,
        )
      if (!requirement)
        throw new ResourceSelectionError(
          'REQUIREMENT_INDEX',
          `classifications[${i}].requirementIndex=${choice.requirementIndex} is outside 0..${requirements.length - 1}.`,
        )
      const identity = `${requirement.requirementId}:${resource.id}`
      if (seen.has(identity))
        throw new ResourceSelectionError(
          'DUPLICATE_PAIR',
          `classifications[${i}] duplicates classifications[${seen.get(identity)}] for resourceIndex=${choice.resourceIndex}, requirementIndex=${choice.requirementIndex}. Keep one classification for this pair.`,
        )
      seen.set(identity, i)
      const rank = (ranks.get(requirement.requirementId) ?? 0) + 1
      ranks.set(requirement.requirementId, rank)
      if (
        choice.classification === 'CROSS_TARGET' &&
        (!resource.sourceTargetProjectId || resource.sourceTargetProjectId === task.binding.targetProjectId)
      )
        throw new ResourceSelectionError(
          'OWNERSHIP',
          `classifications[${i}].classification cannot be CROSS_TARGET for resourceIndex=${choice.resourceIndex} because it has no external owner.`,
        )
      categories[categoryNames[choice.classification]].push({
        resourceId: resource.id,
        resourceKind: resource.kind,
        requirementId: requirement.requirementId,
        rank,
        explanation: choice.rationale,
        reasonCode: choice.classification,
        evidenceReceiptIds,
        ...(choice.classification === 'CROSS_TARGET' ? { sourceTargetProjectId: resource.sourceTargetProjectId } : {}),
      })
    }
    for (const id of data.designerResources ?? []) {
      if (id.startsWith('step:') && !categories.reusable.some(row => row.resourceId === id))
        throw new ResourceSelectionError(
          'PINNED_OPERATION',
          'classifications lacks required COMPATIBLE step at resourceIndex=' +
            resources.findIndex(resource => resource.id === id) +
            '.',
        )
    }
    for (const selected of [...categories.reusable]) {
      if (selected.resourceKind !== 'STEP_DEFINITION') continue
      const operationId = pinnedDiscoveryOperation(String(selected.resourceId), resources)
      if (!operationId) continue
      const classified = Object.entries(categories).flatMap(([category, rows]) =>
        rows
          .filter(row => row.resourceId === operationId && row.requirementId === selected.requirementId)
          .map(row => ({ category, row })),
      )
      if (classified.some(row => row.category !== 'reusable'))
        throw new ResourceSelectionError(
          'PINNED_OPERATION',
          `classifications[${seen.get(`${selected.requirementId}:${selected.resourceId}`)}] conflicts with its pinned operation at classifications[${seen.get(`${selected.requirementId}:${operationId}`)}]. Remove the conflicting operation entry or reconsider the step.`,
        )
      if (classified.length) continue
      const requirementId = String(selected.requirementId)
      const rank = (ranks.get(requirementId) ?? 0) + 1
      ranks.set(requirementId, rank)
      categories.reusable.push({
        resourceId: operationId,
        resourceKind: 'OPERATION',
        requirementId,
        rank,
        explanation: `Canonical executable dependency pinned by selected READY ${String(selected.resourceId)}; exact definition and operation hashes match the frozen Discovery inventory.`,
        reasonCode: 'COMPATIBLE',
        evidenceReceiptIds,
      })
    }
    for (const entries of Object.values(categories))
      entries.sort((a, b) =>
        String(a.requirementId) < String(b.requirementId)
          ? -1
          : String(a.requirementId) > String(b.requirementId)
            ? 1
            : Number(a.rank) - Number(b.rank),
      )
    const missing = selection.missing
      .map((choice, ordinal) => {
        const requirement = requirements[choice.requirementIndex]
        if (!requirement)
          throw new ResourceSelectionError(
            'REQUIREMENT_INDEX',
            `missing[${ordinal}].requirementIndex=${choice.requirementIndex} is outside 0..${requirements.length - 1}.`,
          )
        return {
          requirementId: requirement.requirementId,
          capabilityId: `missing-${ordinal.toString().padStart(4, '0')}`,
          reasonCode: 'CAPABILITY_GAP',
          explanation: choice.rationale,
          evidenceReceiptIds,
        }
      })
      .sort((a, b) =>
        a.requirementId < b.requirementId
          ? -1
          : a.requirementId > b.requirementId
            ? 1
            : a.capabilityId < b.capabilityId
              ? -1
              : 1,
      )
    if (!categories.reusable.some(entry => entry.resourceId === destination.id))
      throw new ResourceSelectionError(
        'DESTINATION',
        `Classify destination resourceIndex=${selection.destinationResourceIndex} as COMPATIBLE for at least one requirement.`,
      )
    const uncovered = requirements.findIndex(
      r => !ranks.has(r.requirementId) && !missing.some(m => m.requirementId === r.requirementId),
    )
    if (uncovered >= 0)
      throw new ResourceSelectionError(
        'COVERAGE',
        `requirementIndex=${uncovered} has no classification or missing capability. Supply one.`,
      )
    const overLimit = requirements.findIndex(r => (ranks.get(r.requirementId) ?? 0) > 512)
    if (overLimit >= 0)
      throw new ResourceSelectionError(
        'INVALID_SHAPE',
        `requirementIndex=${overLimit} exceeds 512 ranked resources including pinned operations. Reduce the selection.`,
      )
    if (categories.reusable.length > 512)
      throw new ResourceSelectionError(
        'INVALID_SHAPE',
        `Selected ${categories.reusable.length} compatible entries including pinned operations. Reduce to 512 or fewer.`,
      )
    bundle = {
      ...common,
      bundleId: `app-resources:${task.binding.attemptId}`,
      resolvedAt: new Date().toISOString(),
      destinationModuleId: destination.id.slice('module:'.length),
      approvedRequirementIds: requirements.map(requirement => requirement.requirementId),
      evidenceReceipts,
      ...categories,
      missing,
    }
  }
  const trusted = {
    ...bundle,
    schemaVersion: qualityJourneyContractVersion,
    journeyId: task.binding.journeyId,
    targetProjectId: task.binding.targetProjectId,
    workItemId: task.binding.workItemId,
    attemptId: task.binding.attemptId,
    ...task.authority,
  }
  if (task.binding.role === 'SCOUT') targetObservationBundleSchema.parse(trusted)
  else resourceResolutionBundleSchema.parse(trusted)
  return { toolName: task.submitTool, arguments: { ...args, bundle }, callId: task.submissionIdempotencyKey }
}
