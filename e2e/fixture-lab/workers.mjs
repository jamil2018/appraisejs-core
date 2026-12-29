import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { seedHistoricalJourney } from '../../src/test/historical-journey-fixture.ts'

const role = 'REQUIREMENT_ANALYZER'
const objective = 'Verify that the pen shop shows the cart heading.'
const identity = () => ({ commandId: randomUUID(), idempotencyKey: randomUUID() })

// Official compatibility fixture. No hosting override, existing assignments, or preaccepted artifacts.
export function historical(db, target) {
  return seedHistoricalJourney(
    { targetProjectId: target, idempotencyKey: randomUUID(), requirement: { objective } },
    db,
  )
}

async function intake({ db, target, stdio, read, record }) {
  const { journey } = await historical(db, target)
  const scope = { target, journeyId: journey.journeyId }
  const before = await read('quality_journey_get', scope)
  assert.equal(before.journey.hostingMode, 'EXTERNAL_LEGACY')
  assert.equal(before.workItems.length, 0)
  assert.equal(before.blockers.length, 0)
  const journeyRevisionId = journey.activeRevisionIds.journey
  const { entry } = await read('quality_journey_artifact_get', {
    ...scope,
    entryId: 'REQUIREMENT_REVISION:' + journeyRevisionId,
  })
  assert.equal(entry.data.objective, objective)
  await stdio('quality_journey_command_submit', {
    ...scope,
    command: {
      schemaVersion: 'appraise.quality-journey/v1',
      ...identity(),
      journeyId: journey.journeyId,
      targetProjectId: target,
      actor: 'USER',
      command: 'SUBMIT_REQUIREMENT',
      expectedStateHash: before.journey.stateHash,
      inputArtifactRefs: [],
      payload: { journeyRevisionId, requirementHash: entry.sourceContentHash },
    },
  })
  const after = await read('quality_journey_get', scope)
  assert.equal(after.workItems.length, 1)
  assert.equal(after.workItems[0].role, role)
  assert(after.events.length > before.events.length)
  const evidence = await read('quality_journey_factory_evidence_inspect', scope)
  assert.equal(evidence.authorizations.length, 1)
  assert.equal(evidence.authorizations[0].workItemId, after.workItems[0].id)
  assert.equal(evidence.attempts.length, 0)
  record('issued', {
    ...scope,
    journeyRevisionId,
    workItemId: after.workItems[0].id,
    authorizationId: evidence.authorizations[0].authorizationId,
  })
  return { scope, journey, entry, workItemId: after.workItems[0].id }
}

function checkInput(claim, entry, workItemId) {
  assert.equal(claim.workItem.id, workItemId)
  assert.equal(claim.workItem.role, role)
  assert(Date.parse(claim.attempt.leaseExpiresAt) > Date.now())
  const ref = claim.assignment.inputArtifacts.find(a => a.kind === 'JOURNEY_REVISION')
  assert.equal(ref.artifactId, entry.artifactId)
  assert.equal(ref.contentHash, entry.sourceContentHash)
}

export async function factory(fixture) {
  const { stdio, http, read, record } = fixture
  for (const action of ['cancel', 'revoke']) {
    const { scope, entry, workItemId } = await intake(fixture)
    const claim = await http('quality_journey_work_claim', { ...scope, role, leaseSeconds: 30 })
    checkInput(claim, entry, workItemId)
    const {
      attempts: [attempt],
    } = await read('quality_journey_factory_evidence_inspect', scope)
    assert.equal(attempt.attemptId, claim.attempt.id)
    assert.equal(attempt.spawnRequestId, claim.spawnRequest.requestId)
    assert.equal(attempt.spawnReceiptId, null)
    record('leased', {
      attemptId: attempt.attemptId,
      assignmentId: attempt.assignmentId,
      spawnRequestId: attempt.spawnRequestId,
      status: attempt.status,
    })
    if (action === 'cancel') {
      // No dispatch or worker ever started. Let the actual lease run out once.
      await delay(Date.parse(claim.attempt.leaseExpiresAt) - Date.now() + 250)
      const resumed = await stdio('quality_journey_resume', scope)
      assert.deepEqual(resumed.expiredAttemptIds, [attempt.attemptId])
      const state = await read('quality_journey_get', scope)
      assert.equal(state.blockers.length, 0)
      assert.equal(state.workItems[0].status, 'REPLACEMENT_REQUESTED')
      const replacement = await stdio('quality_journey_work_claim', { ...scope, role })
      checkInput(replacement, entry, workItemId)
      const { attempts } = await read('quality_journey_factory_evidence_inspect', scope)
      assert.equal(attempts.length, 2)
      assert.equal(attempts[0].status, 'LEASE_EXPIRED')
      assert.equal(attempts[1].attemptId, replacement.attempt.id)
      assert.equal(attempts[1].replacesAttemptId, attempt.attemptId)
      assert.notEqual(attempts[1].assignmentId, attempt.assignmentId)
      record('resumed and replaced', {
        previous: attempt.attemptId,
        replacement: replacement.attempt.id,
        projection: attempts[1].replacementProjectionHash,
      })
    }
    const result = await stdio('quality_journey_work_' + action, {
      ...scope,
      workItemId,
      actor: 'COORDINATOR',
      reason: 'End isolated QA assignment before dispatch.',
    })
    const final = await read('quality_journey_factory_evidence_inspect', scope)
    assert.equal(result.status, 'CANCELLED')
    assert.equal(final.attempts.at(-1).status, 'CANCELLED')
    assert(final.authorizations[0][action === 'cancel' ? 'cancelledAt' : 'revokedAt'])
    record(action, { workItemId, status: result.status })
  }
}

function charter(journey) {
  const signal = 'The heading reads Your cart.'
  return {
    charterId: randomUUID(),
    analysisRevisionId: randomUUID(),
    cycleId: journey.activeCycleId,
    requirementRevisionId: journey.activeRevisionIds.journey,
    objectives: [objective],
    scope: { included: ['Cart page'], excluded: [] },
    actors: ['Visitor'],
    requirements: [{ requirementId: 'cart', statement: objective, sourceRefs: ['intake.objective'] }],
    obligations: [
      { obligationId: 'heading', requirementId: 'cart', statement: 'Open the cart.', acceptanceSignals: [signal] },
    ],
    constraints: [],
    assumptions: [],
    risks: [],
    acceptanceSignals: [signal],
    retiredRequirementIds: [],
    questions: [
      {
        questionId: 'language',
        prompt: 'Which language should the heading use?',
        required: true,
        rationale: 'Match the expected heading.',
      },
    ],
    resolvedQuestionAnswerIds: [],
  }
}

function bind(scope, claim, assignmentSecret) {
  return {
    ...scope,
    workItemId: claim.workItem.id,
    attemptId: claim.attempt.id,
    leaseId: claim.attempt.leaseId,
    assignmentId: claim.assignment.assignmentId,
    assignmentGeneration: claim.assignmentGeneration,
    assignmentSecret,
  }
}

export async function external(fixture) {
  const { stdio, http, read, record } = fixture
  const { scope, journey, entry, workItemId } = await intake(fixture)
  const assignmentSecret = randomBytes(32).toString('base64url')
  const request = { ...scope, role, assignmentSecret, idempotencyKey: randomUUID() }
  const claim = await stdio('quality_journey_external_work_claim_v1', request)
  checkInput(claim, entry, workItemId)
  const replay = await http('quality_journey_external_work_claim_v1', request)
  assert(replay.replayed && replay.attempt.id === claim.attempt.id)
  const binding = bind(scope, claim, assignmentSecret)
  const admit = { ...binding, role, idempotencyKey: randomUUID() }
  const { receipt } = await http('quality_journey_external_work_admit_v1', admit)
  assert.equal(receipt.hostIsolation, 'NOT_ATTESTED')
  const again = await stdio('quality_journey_external_work_admit_v1', admit)
  assert(again.replayed)
  assert.deepEqual(again.receipt, receipt)
  const inProgress = await read('quality_journey_factory_evidence_inspect', scope)
  assert.equal(inProgress.attempts.length, 1)
  assert.equal(inProgress.attempts[0].status, 'IN_PROGRESS')
  assert.equal(inProgress.attempts[0].spawnReceiptId, null)
  record('admitted and replayed', {
    workItemId,
    attemptId: binding.attemptId,
    assignmentId: binding.assignmentId,
    generation: binding.assignmentGeneration,
  })
  const proposal = charter(journey)
  const idempotencyKey = randomUUID()
  const submit = { ...binding, idempotencyKey, charter: proposal }
  const accepted = await stdio('quality_journey_external_analyzer_analysis_submit_v1', submit)
  assert.equal(accepted.replayed, false)
  const outcome = await read('quality_journey_external_work_outcome_get_v1', {
    ...binding,
    role,
    idempotencyKey,
    operation: 'ANALYSIS_SUBMIT',
  })
  assert.equal(outcome.replayed, true)
  assert.equal(outcome.outcome.analysisRevision.id, accepted.analysisRevision.id)
  assert((await http('quality_journey_external_analyzer_analysis_submit_v1', submit)).replayed)
  const { attempts } = await read('quality_journey_factory_evidence_inspect', scope)
  assert.equal(attempts.length, 1)
  assert.equal(attempts[0].status, 'COMPLETED')
  const { revisions } = await read('quality_journey_analysis_get', scope)
  assert.equal(revisions.length, 1)
  const revision = revisions[0]
  assert.equal(revision.submittedAttemptId, binding.attemptId)
  assert.equal(revision.artifactRevisionId, proposal.analysisRevisionId)
  const question = revision.questions[0]
  assert(question.required && question.answers.length === 0)
  record('accepted and reconciled', {
    analysisRevisionId: revision.artifactRevisionId,
    contentHash: revision.contentHash,
    questionId: question.questionId,
  })
  const exact = {
    ...scope,
    charterId: proposal.charterId,
    analysisRevisionId: proposal.analysisRevisionId,
    contentHash: revision.contentHash,
  }
  const answerId = randomUUID()
  await http('quality_journey_analysis_answer', {
    ...scope,
    analysisRevisionId: proposal.analysisRevisionId,
    questionId: question.questionId,
    answerId,
    answer: 'English',
    idempotencyKey: randomUUID(),
  })
  const answered = await read('quality_journey_analysis_get', scope)
  assert.equal(answered.revisions[0].questions[0].answers[0].answerId, answerId)
  const latest = await stdio('quality_journey_get', scope)
  await stdio('quality_journey_analysis_publish', {
    ...exact,
    ...identity(),
    expectedStateHash: latest.journey.stateHash,
  })
  const published = await read('quality_journey_analysis_get', scope)
  const { publication } = published.revisions[0]
  assert.equal(publication.artifactHash, exact.contentHash)
  const current = await http('quality_journey_get', scope)
  assert.equal(current.journey.analysisReviewHash, publication.reviewHash)
  record('answered and published', { answerId, reviewHash: publication.reviewHash })
  await http('quality_journey_analysis_revision_request', {
    ...exact,
    ...identity(),
    expectedStateHash: current.journey.stateHash,
    expectedReviewHash: publication.reviewHash,
    feedback: 'Specify the English heading explicitly.',
  })
  const revised = await read('quality_journey_get', scope)
  assert.notEqual(revised.journey.stateHash, current.journey.stateHash)
  assert.deepEqual(await read('quality_journey_handoff_inspect', scope), { handoff: null })
  record('revision requested and handoff inspected', {
    stage: revised.journey.stage,
    status: revised.workItems.map(i => i.status),
    events: revised.events.length,
  })

  assert.equal(revised.workItems[0].status, 'ELIGIBLE')
  const secret = randomBytes(32).toString('base64url')
  const successor = await http('quality_journey_external_analyzer_claim_v1', {
    ...scope,
    assignmentSecret: secret,
    idempotencyKey: randomUUID(),
  })
  const inputs = successor.assignment.inputArtifacts
  for (const { artifact } of [revision, question, answered.revisions[0].questions[0].answers[0]]) {
    assert(
      inputs.some(
        i => i.kind === artifact.kind && i.artifactId === artifact.artifactId && i.contentHash === artifact.contentHash,
      ),
    )
  }
  assert(inputs.some(i => i.kind === 'ANALYSIS_REVISION_FEEDBACK' && i.revisionId === revision.artifactRevisionId))
  const next = bind(scope, successor, secret)
  assert.notEqual(next.attemptId, binding.attemptId)
  await stdio('quality_journey_external_analyzer_admit_v1', { ...next, idempotencyKey: randomUUID() })
  const amended = charter(journey)
  amended.questions = []
  amended.resolvedQuestionAnswerIds = [answerId]
  amended.obligations[0].statement = 'Open the cart and check its English heading.'
  const key = randomUUID()
  await http('quality_journey_external_analyzer_analysis_submit_v1', {
    ...next,
    idempotencyKey: key,
    predecessorAnalysisRevisionId: revision.id,
    charter: amended,
  })
  const retained = await read('quality_journey_analysis_get', scope)
  assert.equal(retained.revisions.length, 2)
  const second = retained.revisions[1]
  assert.equal(second.predecessorRevisionId, revision.id)
  assert.equal(second.questions.length, 0)
  assert.equal(second.submittedAttemptId, next.attemptId)
  const result = await read('quality_journey_external_work_outcome_get_v1', {
    ...next,
    role,
    idempotencyKey: key,
    operation: 'ANALYSIS_SUBMIT',
  })
  assert.equal(result.outcome.analysisRevision.id, second.id)
  record('successor accepted', {
    attemptId: next.attemptId,
    inputs: inputs.map(i => i.kind),
    revision: second.artifactRevisionId,
    predecessor: revision.artifactRevisionId,
  })
}
