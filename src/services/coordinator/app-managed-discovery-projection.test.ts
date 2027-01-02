import { describe, expect, it } from 'vitest'
import { builtInStepDefinitions } from '../../../packages/cucumber-runtime/src/step-definitions'
import { computeStepDefinitionHashes } from '../../../packages/cucumber-runtime/src/step-definitions/contracts'
import { defaultOperationDefinitions } from '@/lib/operation-catalog'
import { hashAutomationMaterialization } from '@/lib/quality-journey/automation-contracts'
import { featureMapSchema } from '@/lib/quality-journey/discovery-contracts'
import {
  projectFeatureMap,
  pinnedDiscoveryOperation,
  projectAppManagedDiscoverySelection,
} from './app-managed-discovery-projection'

const hash = `sha256:${'a'.repeat(64)}`
const definition = builtInStepDefinitions.find(row => row.identity.id === 'browser.navigation.goto')!
const operation = defaultOperationDefinitions.find(row => row.id === 'browser.navigation.goto')!
function fixture() {
  const resources = [
    { id: 'module:checkout', kind: 'MODULE', contentHash: hash, sourceTargetProjectId: 'target' },
    {
      id: 'step:browser.navigation.goto:1',
      kind: 'STEP_DEFINITION',
      contentHash: computeStepDefinitionHashes(definition).definitionHash,
      sourceTargetProjectId: null,
    },
    {
      id: 'operation:browser.navigation.goto:1',
      kind: 'OPERATION',
      contentHash: hashAutomationMaterialization(operation),
      sourceTargetProjectId: null,
    },
  ]
  const task = {
    binding: {
      role: 'RESOURCE_EXPLORER',
      journeyId: 'journey',
      targetProjectId: 'target',
      workItemId: 'work',
      attemptId: 'attempt',
    },
    discoveryRevisionId: 'discovery',
    submissionIdempotencyKey: 'submit',
    submitTool: 'quality_journey_discovery_resources_submit',
    authority: { authorizationId: 'authorization', inputHash: hash, assignmentScopeHash: hash },
    data: {
      cycleId: 'cycle',
      approvedRequirementSetHash: hash,
      analysisRevision: { artifactId: 'charter', revisionId: 'analysis', contentHash: hash },
      analysisApproval: { artifactId: 'approval', contentHash: hash },
      inputArtifacts: [
        { kind: 'ANALYSIS_CHARTER_REVISION', artifactId: 'charter', revisionId: 'analysis', contentHash: hash },
        { kind: 'JOURNEY_APPROVAL', artifactId: 'approval', contentHash: hash },
      ],
      scope: { resources },
      analysisCharter: { requirements: [{ requirementId: 'requirement' }] },
    },
  } as unknown as Parameters<typeof projectAppManagedDiscoverySelection>[0]
  return {
    task,
    resources,
    selection: {
      destinationResourceIndex: 0,
      classifications: [
        { resourceIndex: 0, requirementIndex: 0, classification: 'COMPATIBLE', rationale: 'Target module.' },
        {
          resourceIndex: 1,
          requirementIndex: 0,
          classification: 'COMPATIBLE',
          rationale: 'Use navigation for the approved route.',
        },
      ],
      missing: [],
    },
  }
}

describe('managed Discovery pinned executable resources', () => {
  it('reports exact bad fields and allowed choices without reflecting untrusted text', () => {
    const { task, selection } = fixture()
    const project = (overrides: Record<string, unknown>) => () =>
      projectAppManagedDiscoverySelection(task, { ...selection, ...overrides })
    expect(project({ destinationResourceIndex: 2 })).toThrow('destinationResourceIndex=2 is not a target MODULE')
    expect(project({ classifications: selection.classifications.slice(1) })).toThrow(
      'Classify destination resourceIndex=0 as COMPATIBLE',
    )
    expect(project({ missing: [{ requirementIndex: 8, rationale: 'gap' }] })).toThrow(
      'missing[0].requirementIndex=8 is outside 0..0',
    )
    expect(project({ classifications: [{ ...selection.classifications[0], classification: 'CROSS_TARGET' }] })).toThrow(
      'classifications[0].classification cannot be CROSS_TARGET',
    )
    expect(project({ classifications: [{ ...selection.classifications[0], classification: 'private text' }] })).toThrow(
      /^classifications.0.classification .*expected COMPATIBLE, INCOMPATIBLE, STALE or CROSS_TARGET$/,
    )
  })
  it('makes the selected READY step operation explicit before normal Automator issuance', () => {
    const f = fixture()
    const call = projectAppManagedDiscoverySelection(f.task, f.selection)
    expect(call.arguments.bundle).toMatchObject({
      reusable: [
        { resourceKind: 'MODULE' },
        { resourceId: 'step:browser.navigation.goto:1', resourceKind: 'STEP_DEFINITION' },
        { resourceId: 'operation:browser.navigation.goto:1', resourceKind: 'OPERATION' },
      ],
    })
  })
  it('refuses changed definition or operation bytes and never infers unrelated operations', () => {
    const f = fixture()
    f.resources[2].contentHash = hash
    expect(() => projectAppManagedDiscoverySelection(f.task, f.selection)).toThrow('frozen Discovery resource')
    f.resources[1].contentHash = hash
    expect(() => pinnedDiscoveryOperation(f.resources[1].id, f.resources)).toThrow('frozen READY source')
    expect(pinnedDiscoveryOperation('locator:unrelated', f.resources)).toBeNull()
  })
  it('rejects incompatible classifications of a selected step executable dependency', () => {
    const f = fixture()
    f.selection.classifications.push({
      resourceIndex: 2,
      requirementIndex: 0,
      classification: 'INCOMPATIBLE',
      rationale: 'Incompatible execution cannot be hidden by selecting its step.',
    })
    expect(() => projectAppManagedDiscoverySelection(f.task, f.selection)).toThrow(
      'conflicts with its pinned operation',
    )
  })
})

it('binds feature relationships to selected observations and sorted requirements only', () => {
  const feature = {
    path: ['Browse', 'Search'],
    factIndexes: [4],
    requirementIndexes: [0],
    relationships: [{ target: 1, kind: 'opens' as const }],
  }
  const project = () =>
    projectFeatureMap(
      [feature, { ...feature, path: ['Details'], relationships: [] }],
      [1, 4],
      [{ observationId: 'one' }, { observationId: 'two' }],
      [{ requirementId: 'b' }, { requirementId: 'a' }],
    )
  expect(featureMapSchema.parse(project())[0]).toMatchObject({ observationIds: ['two'], requirementIds: ['a'] })
  feature.relationships[0].target = 0
  expect(featureMapSchema.safeParse(project()).success).toBe(false)
  feature.relationships[0].target = 2
  expect(featureMapSchema.safeParse(project()).success).toBe(false)
  feature.factIndexes = [3]
  expect(project).toThrow(/outside selected/)
  feature.factIndexes = [1]
  feature.requirementIndexes = [5]
  expect(project).toThrow(/outside selected/)
})
