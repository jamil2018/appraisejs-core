import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { mkdir, rm, rmdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import prisma from '@/config/db-config'
import { ROOT_MODULE_UUID } from '@/constants/form-opts/module-form-opts'
import { getScenarioDraft, persistScenarioDraft } from '@/services/authoring/scenario-draft-service'
import { createModuleInTransaction } from '@/services/module/module-service'
import { ensureBuiltInStepDefinitionReadiness } from '@/services/step-definition/built-in-readiness-service'
import { registerTargetProject } from '@/services/target-project/target-project-service'
import {
  createTestCaseFromInput,
  publishFirstScenarioDraftV2,
  reviewFirstScenarioDraftV2,
} from '@/services/test-case/test-case-service'
import { createTestSuiteInTransaction } from '@/services/test-suite/test-suite-service'
import { ServiceError } from '@/services/shared/errors'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../packages/cucumber-runtime/src/step-definitions/index'
import { inspectOfficialRelease } from '../first-scenario-review/official-release.mjs'
import { sha256 } from './fixtures/first-publication-installed-binding.mjs'

const anchorUnavailable = (error: unknown) =>
  error instanceof ServiceError && error.details?.reason === 'OFFICIAL_INSTALLER_TRUST_UNAVAILABLE'

async function exercise() {
  const fixture = process.env.APPRAISE_PUBLICATION_SERVICE_FIXTURE
  assert.ok(fixture)
  const database = join(fixture, 'project.db')
  const replayRequest = join(fixture, 'replay-request.json')
  if (process.argv[2] === 'official-retained-refusal') {
    const beforeHash = sha256(readFileSync(database))
    const request = JSON.parse(readFileSync(replayRequest, 'utf8'))
    await assert.rejects(publishFirstScenarioDraftV2(request), anchorUnavailable)
    assert.equal(sha256(readFileSync(database)), beforeHash)
    console.log('PRODUCTION_RETAINED_REFUSAL: committed V2 rows supply no authority')
    return
  }
  const workspace = join(fixture, 'workspace')
  await mkdir(workspace)
  await writeFile(join(workspace, 'package.json'), '{"name":"disposable-receipt"}')
  const project = await registerTargetProject({ path: workspace, displayName: 'Fresh receipt project' })
  const target = { targetProjectId: project.id }
  const suite = await prisma.$transaction(async tx => {
    const rootModule = await createModuleInTransaction(tx, { name: 'Catalog', parentId: ROOT_MODULE_UUID }, project.id)
    return createTestSuiteInTransaction(tx, { moduleId: rootModule.id, name: 'Smoke' }, project.id)
  })
  await ensureBuiltInStepDefinitionReadiness(prisma)
  const definition = builtInStepDefinitions.find(step => step.identity.id.endsWith('assert.page.title'))
  assert.ok(definition)
  const saved = await persistScenarioDraft(
    {
      kind: 'create',
      projectId: project.id,
      suite: { kind: 'existing', id: suite.id },
      requestId: randomUUID(),
      content: {
        title: 'Receipt page title',
        description: '',
        tagIds: [],
        flowBlocks: [],
        steps: [
          {
            nodeId: 'assertion',
            order: 0,
            gherkinStep: 'Then the receipt page title is shown',
            label: 'Receipt page title',
            icon: 'VALIDATION',
            parameters: [],
            invocation: {
              step: {
                id: definition.identity.id,
                version: definition.identity.version,
                definitionHash: computeStepReferenceHash(definition),
              },
              inputs: { expected: 'Receipt' },
            },
          },
        ],
      },
    },
    prisma,
  )
  const review = await reviewFirstScenarioDraftV2({
    projectId: project.id,
    suiteId: suite.id,
    draftId: saved.id,
    draftVersion: saved.version,
  })
  const request = { ...review, requestId: randomUUID() }
  const observe = async () => ({
    coverage: await prisma.qualityJourneySharedResourceCoverage.findMany({ where: target, orderBy: { kind: 'asc' } }),
    guards: await prisma.qualityJourneySharedResourceGuard.findMany({
      where: target,
      orderBy: { kind: 'asc' },
      select: { kind: true, epoch: true, coverageDigest: true },
    }),
    proof: await prisma.$queryRaw<
      { digest: string; bindingJson: string }[]
    >`SELECT digest, bindingJson FROM FirstPublicationProofV2`,
    receipts: await prisma.$queryRaw<
      { id: string; testCaseId: string }[]
    >`SELECT id, testCaseId FROM ScenarioDraftPublicationReceiptV2`,
    tests: await prisma.testCase.findMany({
      where: target,
      select: { id: true, title: true, TestSuite: { select: { id: true } }, steps: { select: { id: true } } },
    }),
    consents: await prisma.qualityJourneyExecutionConsent.count({ where: target }),
    runs: await prisma.testRun.count({ where: target }),
    reports: await prisma.report.count({ where: target }),
  })
  const before = await observe()
  const beforeHash = sha256(readFileSync(database))
  assert.equal(before.coverage.length, 5)
  assert.ok(before.coverage.every(row => row.state === 'UNKNOWN'))
  assert.deepEqual(before.proof, [])
  assert.deepEqual(before.receipts, [])
  assert.deepEqual(before.tests, [])

  if (process.argv[2] === 'official-refusal') {
    await assert.rejects(publishFirstScenarioDraftV2(request), anchorUnavailable)
    assert.deepEqual(await observe(), before)
    console.log('PRODUCTION_REFUSAL: no official anchor, no writes')
    return
  }

  const stale = (reason: string) => (error: unknown) =>
    error instanceof ServiceError && error.details?.reason === reason
  // Same project ID is necessary but insufficient to use a different suite or draft.
  await assert.rejects(
    publishFirstScenarioDraftV2({ ...request, suiteId: randomUUID() }),
    stale('PUBLICATION_SELECTION_STALE'),
  )
  await assert.rejects(
    publishFirstScenarioDraftV2({ ...request, projectId: randomUUID() }),
    stale('PUBLICATION_SELECTION_STALE'),
  )
  await assert.rejects(
    publishFirstScenarioDraftV2({ ...request, draftVersion: saved.version + 1 }),
    stale('PUBLICATION_SELECTION_STALE'),
  )
  await assert.rejects(
    publishFirstScenarioDraftV2({ ...request, reviewHash: '0'.repeat(64) }),
    stale('PUBLICATION_REVIEW_STALE'),
  )
  assert.deepEqual(await observe(), before)

  const lockfile = join(process.cwd(), 'package-lock.json')
  const unchanged = readFileSync(lockfile)
  appendFileSync(lockfile, '\n')
  await assert.rejects(publishFirstScenarioDraftV2(request), /SIGNED_RELEASE_INPUTS_DRIFT/)
  writeFileSync(lockfile, unchanged)
  const dependency = join(process.cwd(), 'node_modules', 'first-publication-fixture-unexpected-dependency')
  await writeFile(dependency, 'unexpected installed bytes', { flag: 'wx' })
  await assert.rejects(publishFirstScenarioDraftV2(request), /SIGNED_RELEASE_INPUTS_DRIFT/)
  await rm(dependency)
  const artifactRoot = join(process.cwd(), '.appraise')
  renameSync(artifactRoot, artifactRoot + '-original')
  await mkdir(artifactRoot, { mode: 0o700 })
  await assert.rejects(publishFirstScenarioDraftV2(request), /SIGNED_RELEASE_INPUTS_DRIFT/)
  await rmdir(artifactRoot)
  renameSync(artifactRoot + '-original', artifactRoot)
  process.env.APPRAISE_FIXTURE_LOSE_CUSTODY = 'true'
  await assert.rejects(publishFirstScenarioDraftV2(request), /FIXTURE_ARTIFACT_CUSTODY_CHANGED/)
  delete process.env.APPRAISE_FIXTURE_LOSE_CUSTODY
  await rmdir(join(artifactRoot, 'unexpected'))
  assert.deepEqual(await observe(), before)
  assert.equal(sha256(readFileSync(database)), beforeHash)

  const result = await publishFirstScenarioDraftV2(request)
  const after = await observe()
  assert.equal(after.tests.length, 1)
  assert.equal(after.tests[0].id, result.testCaseId)
  assert.equal(after.tests[0].title, 'Receipt page title')
  assert.deepEqual(after.tests[0].TestSuite, [{ id: suite.id }])
  assert.equal(after.tests[0].steps.length, 1)
  assert.deepEqual(after.receipts, [{ id: result.receiptId, testCaseId: result.testCaseId }])
  assert.equal(after.proof.length, 1)
  const binding = JSON.parse(after.proof[0].bindingJson)
  assert.equal(binding.releaseManifestDigest, sha256(readFileSync(join(fixture, 'install-manifest.json'))))
  assert.equal(binding.projectId, project.id)
  assert.equal(binding.draftId, saved.id)
  assert.equal(binding.suiteId, suite.id)
  assert.deepEqual(
    binding.before,
    before.coverage.map(({ kind, epoch }) => ({ kind, epoch })),
  )
  assert.deepEqual(
    binding.after,
    binding.before.map(({ kind, epoch }: { kind: string; epoch: number }) => ({ kind, epoch: epoch + 1 })),
  )
  assert.ok(after.coverage.every(row => row.state === 'UNKNOWN' && row.proofKind === null))
  assert.deepEqual(
    after.guards.filter(row => row.kind !== 'TEST_CASE'),
    before.guards.map(row => ({ ...row, epoch: row.epoch + Number(row.kind === 'TEST_SUITE') })),
  )
  assert.deepEqual(
    { consents: after.consents, runs: after.runs, reports: after.reports },
    { consents: 0, runs: 0, reports: 0 },
  )
  assert.deepEqual(await publishFirstScenarioDraftV2(request), result)
  await assert.rejects(
    publishFirstScenarioDraftV2({ ...request, requestId: randomUUID() }),
    stale('PUBLICATION_RECEIPT_CONFLICT'),
  )
  assert.deepEqual(await observe(), after)
  const draft = await getScenarioDraft(project.id, saved.id)
  assert.ok(draft)
  await assert.rejects(
    createTestCaseFromInput({ ...draft.content, title: 'Normal V1 write', testSuiteIds: [suite.id] }, project.id),
    stale('DOMAIN_COVERAGE_INCOMPLETE_OR_CORRUPT'),
  )
  assert.deepEqual(await observe(), after)
  const refusal = inspectOfficialRelease(null, null, null, process.cwd())
  assert.equal(refusal.code, 'OFFICIAL_INSTALLER_TRUST_UNAVAILABLE')
  await writeFile(replayRequest, JSON.stringify(request), { mode: 0o600 })
  console.log(
    'FIXTURE_PUBLICATION',
    JSON.stringify({
      ...result,
      projectId: project.id,
      draftId: saved.id,
      draftVersion: saved.version,
      suiteId: suite.id,
      proof: after.proof[0].digest,
      binding,
      official: refusal.code,
      caseCount: 1,
      receiptCount: 1,
      consents: 0,
      runs: 0,
      reports: 0,
    }),
  )
}

exercise()
  .catch(error => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => prisma.$disconnect())
