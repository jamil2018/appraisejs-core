// Test-only gateway fixture. It opens no socket and starts no MCP server process, and tsc does not emit it to dist.
import { createHash } from 'node:crypto'
import { createExternalWorkerGateway, externalWorkerTools } from './external-worker-gateway.ts'

const digest = `sha256:${'a'.repeat(64)}`
const now = '2026-10-14T00:00:00.000Z'
function binding(role = 'REQUIREMENT_ANALYZER') {
  return {
    hubId: 'hub-1',
    target: 'target-1',
    targetProjectId: 'project-1',
    journeyId: 'journey-1',
    role,
    workItemId: 'work-1',
    attemptId: 'attempt-1',
    assignmentId: 'assignment-1',
    assignmentGeneration: 2,
    leaseId: 'lease-1',
    authorizationId: 'authorization-1',
    coordinatorHandoffId: 'session-1',
    coordinatorGeneration: 3,
    transportGeneration: 1,
    expectedInputHash: digest,
    expectedScopeHash: digest,
    assignmentSecret: 'synthetic-assignment-secret-123456789',
    expiresAt: '2026-10-14T01:00:00.000Z',
  }
}
function result(role) {
  return {
    schemaVersion: 'appraise.quality-journey/v1',
    assignmentId: 'assignment-1',
    workItemId: 'work-1',
    attemptId: 'attempt-1',
    roleContractDigest: digest,
    inputHash: digest,
    role,
    status: 'COMPLETED',
    outputs: [],
    evidenceReceipts: [],
    assumptions: [],
    blockers: [],
    unresolvedQuestions: [],
    submittedAt: now,
  }
}
const bundle = {
  bundleId: 'bundle-1',
  cycleId: 'cycle-1',
  analysisRevision: { artifactId: 'analysis-1', revisionId: 'revision-1', contentHash: digest },
  analysisApproval: { artifactId: 'approval-1', contentHash: digest },
  authorizationId: 'authorization-1',
  inputHash: digest,
  assignmentScopeHash: digest,
  approvedRequirementSetHash: digest,
  inputArtifacts: [
    { kind: 'ANALYSIS_CHARTER_REVISION', artifactId: 'analysis-1', revisionId: 'revision-1', contentHash: digest },
    { kind: 'JOURNEY_APPROVAL', artifactId: 'approval-1', contentHash: digest },
  ],
  evidenceReceipts: [{ artifactId: 'receipt-1', contentHash: digest }],
}
function packet(role) {
  const base = { idempotencyKey: 'submit-1' }
  switch (role) {
    case 'REQUIREMENT_ANALYZER':
      return {
        ...base,
        charter: {
          charterId: 'charter-1',
          analysisRevisionId: 'analysis-1',
          cycleId: 'cycle-1',
          requirementRevisionId: 'requirement-1',
          objectives: ['Exercise a synthetic requirement'],
          scope: { included: ['Fixture'], excluded: [] },
          actors: [],
          requirements: [{ requirementId: 'r1', statement: 'Fixture requirement', sourceRefs: ['brief-1'] }],
          obligations: [
            {
              obligationId: 'o1',
              requirementId: 'r1',
              statement: 'Fixture obligation',
              acceptanceSignals: ['Fixture passes'],
            },
          ],
          constraints: [],
          assumptions: [],
          risks: [],
          acceptanceSignals: ['Fixture passes'],
          retiredRequirementIds: [],
          questions: [],
          resolvedQuestionAnswerIds: [],
        },
      }
    case 'SCOUT':
      return {
        ...base,
        discoveryRevisionId: 'discovery-1',
        bundle: {
          ...bundle,
          observedAt: now,
          targetSnapshot: { snapshotId: 'snapshot-1', capturedAt: now, contentHash: digest },
          observations: [
            {
              observationId: 'observation-1',
              snapshotId: 'snapshot-1',
              routeId: 'route-1',
              environmentId: 'environment-1',
              fact: 'Synthetic sealed fact',
              evidenceReceiptIds: ['receipt-1'],
              confidence: 'HIGH',
              confidenceRationale: 'Fixture receipt',
              stability: 'STABLE',
              stabilityRationale: 'Fixture',
              revalidationPolicy: { triggers: ['revision-changed'] },
            },
          ],
        },
      }
    case 'RESOURCE_EXPLORER':
      return {
        ...base,
        discoveryRevisionId: 'discovery-1',
        bundle: {
          ...bundle,
          resolvedAt: now,
          destinationModuleId: 'module-1',
          approvedRequirementIds: ['r1'],
          reusable: [],
          incompatible: [],
          stale: [],
          crossTarget: [],
          missing: [
            {
              requirementId: 'r1',
              capabilityId: 'capability-1',
              reasonCode: 'NOT_FOUND',
              explanation: 'Synthetic gap',
              evidenceReceiptIds: ['receipt-1'],
            },
          ],
        },
      }
    case 'TEST_SCENARIO_DESIGNER':
      return {
        ...base,
        result: result(role),
        portfolio: {
          schemaVersion: 'appraise.quality-journey/v1',
          portfolioId: 'portfolio-1',
          portfolioRevisionId: 'portfolio-revision-1',
          journeyId: 'journey-1',
          targetProjectId: 'project-1',
          cycleId: 'cycle-1',
          discoveryRevisionId: 'discovery-1',
          discoveryCompletionHash: digest,
          coverageRationale: 'Synthetic coverage',
          graph: { edges: [], sharedSetup: [] },
          scenarios: [
            {
              stableScenarioId: 'scenario-1',
              scenarioRevisionId: 'scenario-revision-1',
              behavioralIntent: {
                title: 'Synthetic scenario',
                narrative: 'Exercise fixture',
                requirementIds: ['r1'],
                expectedSignals: ['Pass'],
                steps: [{ stepId: 'step-1', action: 'Use fixture', expected: 'Pass' }],
              },
              enrichment: { observationIds: ['observation-1'], resourceAssumptionIds: [], feasibilityNotes: [] },
              layout: { x: 0, y: 0, sequence: 0 },
            },
          ],
        },
      }
    case 'AUTOMATOR':
      return {
        ...base,
        result: result(role),
        scenarios: [
          {
            scenarioRevisionId: 'scenario-revision-1',
            steps: [
              {
                sourceScenarioStepId: 'step-1',
                stepDefinition: { id: 'definition-1', version: '1', definitionHash: digest },
                operation: {
                  id: 'operation-1',
                  version: '1',
                  handler: { id: 'handler-1', version: '1', contentHash: digest },
                },
                parameters: [],
                testData: [],
                locatorRequirements: [],
              },
            ],
          },
        ],
      }
    case 'TRIAGER':
      return {
        ...base,
        result: result(role),
        report: {
          schemaVersion: 'appraise.quality-journey/v1',
          reportRevisionId: 'report-1',
          executionCycleId: 'execution-1',
          cycleId: 'cycle-1',
          inputHash: digest,
          summary: 'Synthetic triage',
          findings: [],
          coverage: [
            {
              requirementId: 'r1',
              scenarioRevisionIds: [],
              testRunIds: [],
              outcome: 'NOT_EVALUATED',
              rationale: 'Fixture only',
            },
          ],
          residualRisks: [],
          recommendations: ['Collect evidence'],
        },
      }
  }
}

const hidden = new Set([
  'target',
  'journeyId',
  'workItemId',
  'attemptId',
  'assignmentId',
  'assignmentGeneration',
  'assignmentSecret',
  'leaseId',
  'expectedInputHash',
  'expectedScopeHash',
  'coordinatorHandoffId',
  'coordinatorGeneration',
  'ownerToken',
])
const normalize = value =>
  Array.isArray(value)
    ? value.map(normalize)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map(key => [key, normalize(value[key])]),
        )
      : value
const contentHash = value =>
  `sha256:${createHash('sha256')
    .update(JSON.stringify(normalize(value)))
    .digest('hex')}`

export function createGatewayFixture(role = 'REQUIREMENT_ANALYZER') {
  const scope = binding(role)
  let revoked = false
  let loseReply = false
  let gateway
  const artifacts = new Map()
  const receipts = new Map()
  const writeName = externalWorkerTools[role].at(-1)
  const assertCurrent = candidate => {
    if (revoked || contentHash(candidate) !== contentHash(scope)) throw new Error('synthetic fixture authority fenced')
  }
  const reads = externalWorkerTools[role]
    .filter(name => name !== writeName)
    .map(toolName => ({
      toolName,
      arguments:
        toolName === 'operation_search'
          ? { query: 'fixture' }
          : toolName === 'quality_journey_triage_evidence_read'
            ? { receiptId: 'sealed-1', artifactKind: 'log', offset: 0, limit: 4096 }
            : {},
      allowedArtifactIds: ['sealed-1'],
      inputHash: digest,
      scopeHash: digest,
      source: [
        {
          hubId: scope.hubId,
          targetProjectId: scope.targetProjectId,
          journeyId: scope.journeyId,
          workItemId: scope.workItemId,
          attemptId: scope.attemptId,
          inputHash: digest,
          scopeHash: digest,
          artifactId: 'sealed-1',
          data: {
            summary: 'Synthetic frozen scope',
            secretMetadata: 'must not project',
            ...(toolName === 'operation_search' ? { resources: [] } : {}),
            ...(toolName === 'quality_journey_triage_evidence_read'
              ? {
                  receiptId: 'sealed-1',
                  artifactKind: 'log',
                  offset: 0,
                  limit: 4096,
                  text: 'Synthetic sealed evidence',
                }
              : {}),
          },
        },
      ],
    }))
  const request = async (_path, options) => {
    assertCurrent(scope)
    const input = JSON.parse(options.body)
    const key = input.idempotencyKey
    const payloadHash = contentHash(input)
    const existing = receipts.get(key)
    if (existing && existing.fixturePayloadHash !== payloadHash) throw new Error('changed synthetic replay')
    if (!existing) {
      const workerArgs = Object.fromEntries(Object.entries(input).filter(([key]) => !hidden.has(key)))
      const publicScope = Object.fromEntries(Object.entries(scope).filter(([key]) => key !== 'assignmentSecret'))
      const requestHash = contentHash({
        toolName: writeName,
        arguments: workerArgs,
        profileDigest: gateway.profile.profileDigest,
        binding: publicScope,
      })
      const artifactId = `synthetic-${role.toLowerCase()}-artifact-1`
      artifacts.set(artifactId, structuredClone(input))
      // Store all synthetic acceptance identities at commit, never echo lookup parameters.
      receipts.set(key, {
        receiptId: `synthetic-${role.toLowerCase()}-receipt-1`,
        assignmentId: scope.assignmentId,
        attemptId: scope.attemptId,
        operation: writeName,
        idempotencyKey: key,
        requestHash,
        artifactIds: [artifactId],
        fixturePayloadHash: payloadHash,
      })
    }
    if (loseReply) throw new Error('synthetic lost acknowledgement')
    return { syntheticOnly: true }
  }
  const readAcceptance = async ({ binding: candidate, toolName, idempotencyKey, requestHash }) => {
    const stored = receipts.get(idempotencyKey)
    if (
      !stored ||
      candidate.assignmentId !== stored.assignmentId ||
      candidate.attemptId !== stored.attemptId ||
      toolName !== stored.operation ||
      requestHash !== stored.requestHash
    )
      return null
    if (!stored.artifactIds.every(id => artifacts.has(id))) return null
    const receipt = Object.fromEntries(Object.entries(stored).filter(([key]) => key !== 'fixturePayloadHash'))
    return structuredClone(receipt)
  }
  gateway = createExternalWorkerGateway({
    binding: scope,
    frozenReads: reads,
    context: { api: { request }, options: {} },
    authorize: async candidate => assertCurrent(candidate),
    readAcceptance,
    clock: () => new Date(now),
  })
  const registrations = new Map()
  gateway.register({
    registerTool: (name, config, handler) => registrations.set(name, { config, handler }),
    registerResource: () => {
      throw new Error('resources prohibited')
    },
  })
  return Object.freeze({
    evidenceClass: 'offline-synthetic-fixture-only',
    gateway,
    logicalScript: [
      ...reads.map(read => ({ toolName: read.toolName, arguments: structuredClone(read.arguments) })),
      { toolName: writeName, arguments: packet(role) },
    ],
    profile: gateway.profile,
    async mcpFrame(frame) {
      if (
        !frame ||
        typeof frame !== 'object' ||
        frame.jsonrpc !== '2.0' ||
        typeof frame.method !== 'string' ||
        !['string', 'number'].includes(typeof frame.id)
      )
        throw new Error('invalid offline MCP frame')
      let result
      if (frame.method === 'initialize')
        result = {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'm02_worker', version: 'B0-offline' },
        }
      else if (frame.method === 'tools/list')
        result = { tools: gateway.profile.tools.map(tool => ({ name: tool.name, inputSchema: tool.inputSchema })) }
      else if (frame.method === 'resources/list') result = { resources: [] }
      else if (frame.method === 'tools/call') {
        const tool = registrations.get(frame.params?.name)
        if (!tool) return { jsonrpc: '2.0', id: frame.id, error: { code: -32601, message: 'unregistered role tool' } }
        try {
          result = await tool.handler(tool.config.inputSchema.parse(frame.params.arguments))
        } catch {
          result = { isError: true, content: [{ type: 'text', text: 'synthetic worker call blocked' }] }
        }
      } else return { jsonrpc: '2.0', id: frame.id, error: { code: -32601, message: 'unsupported offline method' } }
      return { jsonrpc: '2.0', id: frame.id, result }
    },
    revoke: () => {
      revoked = true
    },
    loseReply: () => {
      loseReply = true
    },
    reconcile: readAcceptance,
    snapshot: () => ({
      syntheticOnly: true,
      artifacts: structuredClone([...artifacts]),
      receipts: structuredClone([...receipts]),
    }),
  })
}
