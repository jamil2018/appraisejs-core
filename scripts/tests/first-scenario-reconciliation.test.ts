import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { PrismaClient } from '@prisma/client'
import { sharedResourceBounds, sharedResourceKinds } from '../../src/lib/quality-journey/shared-resource-contract'
import {
  assertBootstrapInventory,
  bootstrapDirectJourneyIdModels,
  bootstrapDirectTargetProjectIdModels,
  bootstrapIndirectJourneyModels,
} from '../../src/lib/quality-journey/shared-resource-bootstrap-contract'
import {
  contendSharedResourceDomainsForJourneyCreation,
  prepareSharedResourceMutationInTransaction,
  refuseUnqualifiedSharedResourceCoverageBootstrap,
} from '../../src/services/coordinator/quality-journey-shared-resource-guard-service'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '../../src/test/migrated-test-database'
import { ServiceError } from '../../src/services/shared/errors'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../packages/cucumber-runtime/src/step-definitions/index'
import { persistScenarioDraft } from '../../src/services/authoring/scenario-draft-service'
import { ensureBuiltInStepDefinitionReadiness } from '../../src/services/step-definition/built-in-readiness-service'
import { inspectDraftPublication, rehearseDraftPublication } from './first-scenario-publication-rehearsal'
import { inspectCleanFirstPublicationInTransaction } from '../../src/services/authoring/first-publication-v2-census'
import { createModuleInTransaction } from '../../src/services/module/module-service'
import { createTestSuiteInTransaction } from '../../src/services/test-suite/test-suite-service'
import { ROOT_MODULE_UUID } from '../../src/constants/form-opts/module-form-opts'
import { encodeCleanPublicationBindingV2 } from '../../src/lib/quality-journey/first-publication-binding-v2'
import { cleanProfileColumnsSql, matchCleanProfile } from '../first-scenario-review/clean-profile.mjs'
import {
  canonicalReleaseManifest,
  inspectOfficialRelease,
  inspectReleaseSignature,
} from '../first-scenario-review/official-release.mjs'
import { measureInstalledDependencies } from '../first-scenario-review/installed-dependencies.mjs'
import storageV2 from '../first-scenario-review/storage-v2-pins.json'
import { canonicalSharedResourceJson } from '../../src/lib/quality-journey/shared-resource-contract'
import { inspectStoredFirstPublicationV2 } from '../../src/services/authoring/first-publication-v2-reader'
import { getScenarioDraft } from '../../src/services/authoring/scenario-draft-service'
import { createTestCaseFromInputInTransaction } from '../../src/services/test-case/test-case-service'
import { sourceTree } from '../first-scenario-review/inspect.mjs'

const refusesCoverage = (error: unknown) =>
  error instanceof ServiceError && error.details?.reason === 'DOMAIN_COVERAGE_INCOMPLETE_OR_CORRUPT'
const cleanPublicationBindingV2 = (...args: Parameters<typeof encodeCleanPublicationBindingV2>) =>
  encodeCleanPublicationBindingV2(...args).digest

test('the canonical five-domain validation rolls back contention and partial failure without issuing coverage', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'appraise-canonical-reconciliation-'))
  const database = join(directory, 'fixture.db')
  await copyMigratedTestDatabase(database)
  const db = new PrismaClient({ datasources: { db: { url: 'file:' + database } } })
  const targetProjectId = 'first-report-rollback'
  const rollback = new Error('Requested disposable rollback')
  const target = { targetProjectId }
  const rows = () => db.qualityJourneySharedResourceCoverage.findMany({ where: target, orderBy: { kind: 'asc' } })
  try {
    await createTargetProjectFixture(db, {
      id: targetProjectId,
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: 'workspace:first-report-rollback',
      canonicalPath: directory,
      displayName: 'First publication rollback',
      fingerprint: 'first-report-rollback',
    })
    const { moduleId, suiteId } = await db.$transaction(async tx => {
      const catalog = await createModuleInTransaction(
        tx,
        { name: 'Catalog', parentId: ROOT_MODULE_UUID },
        targetProjectId,
      )
      const suite = await createTestSuiteInTransaction(tx, { moduleId: catalog.id, name: 'Smoke' }, targetProjectId)
      return { moduleId: catalog.id, suiteId: suite.id }
    })
    const before = await rows()
    assert.equal(before.length, 5)
    const bytes = async () =>
      createHash('sha256')
        .update(await readFile(database))
        .digest('hex')
    const initialHash = await bytes()
    await assert.rejects(
      db.$transaction(async tx => {
        await contendSharedResourceDomainsForJourneyCreation(tx, targetProjectId)
        const held = await tx.qualityJourneySharedResourceCoverage.findMany({ where: target, orderBy: { kind: 'asc' } })
        assert.deepEqual(
          held.map(row => ({ epoch: row.epoch, state: row.state, proofKind: row.proofKind })),
          before.map(row => ({ epoch: row.epoch + 1, state: 'UNKNOWN', proofKind: null })),
        )
        throw rollback
      }),
      error => error === rollback,
    )
    assert.deepEqual(await rows(), before)
    assert.equal(await bytes(), initialHash)

    let partialObserved = false
    const exhausted = { targetProjectId: 'rollback-exhausted' }
    await assert.rejects(
      db.$transaction(async tx => {
        await tx.targetProject.create({
          data: {
            id: exhausted.targetProjectId,
            kind: 'LOCAL_WORKSPACE',
            canonicalIdentity: 'workspace:rollback-exhausted',
            displayName: 'Exhausted test project',
            fingerprint: 'rollback-exhausted',
          },
        })
        await tx.qualityJourneySharedResourceCoverage.createMany({
          data: sharedResourceKinds.map(kind => ({
            ...exhausted,
            kind,
            epoch: kind === 'TEST_SUITE' ? sharedResourceBounds.epoch : 0,
          })),
        })
        try {
          await contendSharedResourceDomainsForJourneyCreation(tx, exhausted.targetProjectId)
        } catch (error) {
          partialObserved =
            (await tx.qualityJourneySharedResourceCoverage.count({ where: { ...exhausted, epoch: 1 } })) === 4
          throw error
        }
      }),
      refusesCoverage,
    )
    assert.equal(partialObserved, true)
    assert.deepEqual(await rows(), before)
    assert.equal(await bytes(), initialHash)
    await assert.rejects(
      db.$transaction(tx =>
        prepareSharedResourceMutationInTransaction(tx, targetProjectId, {
          existing: [{ kind: 'TEST_SUITE', resourceId: suiteId }],
          newRoots: [],
          deleted: [],
        }),
      ),
      refusesCoverage,
    )
    assert.equal(await db.testCase.count({ where: target }), 0)
    assert.equal(await db.testRun.count({ where: target }), 0)
    assert.equal(await db.report.count({ where: target }), 0)
    assert.equal(await bytes(), initialHash)
    assert.equal(refuseUnqualifiedSharedResourceCoverageBootstrap().status, 'REFUSED_UNQUALIFIED_COVERAGE_ISSUER')

    await ensureBuiltInStepDefinitionReadiness(db)
    const definition = builtInStepDefinitions.find(step => step.identity.id.endsWith('assert.page.title'))
    assert.ok(definition)
    const saved = await persistScenarioDraft(
      {
        kind: 'create',
        projectId: targetProjectId,
        suite: { kind: 'existing', id: suiteId },
        requestId: randomUUID(),
        content: {
          title: 'Receipt page title',
          description: '',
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
      db,
    )
    const selection = { projectId: targetProjectId, suiteId, draftId: saved.id, draftVersion: saved.version }
    const review = await inspectDraftPublication(db, selection)
    const savedHash = await bytes()
    const observe = async (
      extra?: (tx: Parameters<typeof inspectCleanFirstPublicationInTransaction>[0]) => Promise<void>,
    ) => {
      let result
      await assert.rejects(
        db.$transaction(async tx => {
          await contendSharedResourceDomainsForJourneyCreation(tx, targetProjectId)
          await extra?.(tx)
          result = await inspectCleanFirstPublicationInTransaction(tx, selection)
          throw rollback
        }),
        error => error === rollback,
      )
      assert.ok(result)
      assert.equal(await bytes(), savedHash)
      return result as Awaited<ReturnType<typeof inspectCleanFirstPublicationInTransaction>>
    }
    const census = await observe()
    assert.deepEqual(
      census.issues,
      ['QUERY_AND_EXTRACTOR_AUTHORITY_UNQUALIFIED', 'BOOTSTRAP_MODEL_INVENTORY_DRIFT'],
      JSON.stringify(census),
    )
    assert.ok('contractDrift' in census)
    assert.deepEqual(census.contractDrift, [
      {
        field: 'journeyId',
        observed: 50,
        missing: ['JourneyStagePin', 'QualityJourneyManagedWorkerSlot', 'QualityJourneyManagedWorkerWait'],
        extra: [],
      },
      {
        field: 'targetProjectId',
        observed: 61,
        missing: [
          'AuthoringScenarioDraft',
          'JourneyStagePin',
          'JourneyStageVersion',
          'ProjectConversation',
          'QualityJourneyManagedWorkerSlot',
          'QualityJourneyManagedWorkerWait',
        ],
        extra: [],
      },
    ])
    assert.deepEqual(census.occupied, [])
    assert.equal(census.observedEmptyTableCount, 134)
    assert.deepEqual(census.profile?.counts, { tables: 148, journeyId: 50, targetProjectId: 63, referenceFields: 63 })
    assert.equal(census.profile?.exact, true)
    const columns = await db.$queryRawUnsafe<{ model: string; field: string }[]>(cleanProfileColumnsSql)
    const drifted = matchCleanProfile(
      columns.filter(
        ({ model, field }) =>
          !(model === 'ProjectConversation' && field === 'targetProjectId') &&
          !(model === 'AuthoringScenarioDraft' && field === 'contentJson'),
      ),
      2,
    )
    assert.equal(drifted.exact, false)
    assert.deepEqual(drifted.scopeDrift, [{ model: 'ProjectConversation', field: 'targetProjectId' }])
    assert.deepEqual(drifted.missingReferences, [
      { model: 'AuthoringScenarioDraft', field: 'contentJson', kind: 'typed' },
    ])
    assert.throws(
      () =>
        assertBootstrapInventory({
          directJourneyIdModels: [...bootstrapDirectJourneyIdModels, ...census.contractDrift[0]!.missing],
          directTargetProjectIdModels: bootstrapDirectTargetProjectIdModels,
          indirectJourneyModels: bootstrapIndirectJourneyModels,
        }),
      { reason: 'BOOTSTRAP_INVENTORY' },
    )
    assert.throws(
      () =>
        assertBootstrapInventory({
          directJourneyIdModels: bootstrapDirectJourneyIdModels,
          directTargetProjectIdModels: [...bootstrapDirectTargetProjectIdModels, ...census.contractDrift[1]!.missing],
          indirectJourneyModels: bootstrapIndirectJourneyModels,
        }),
      { reason: 'BOOTSTRAP_BOUNDS' },
    )
    assert.equal(census.epochs.length, 5)
    assert.equal(census.exactFreshGuards, true)
    assert.equal(census.exactSuiteIdentifier, true)
    assert.deepEqual(census.registry, { matched: 127, events: 508, exact: true })
    assert.ok(
      census.draftContentDigest &&
        census.descriptor &&
        census.epochs &&
        census.retainedGuards &&
        census.profile &&
        census.censusDigest,
    )
    const fixtureRoot = join(directory, 'fixture-install')
    await mkdir(join(fixtureRoot, 'node_modules'), { recursive: true })
    await writeFile(join(fixtureRoot, 'node_modules/fixture'), 'fixture dependency bytes')
    const dependencies = measureInstalledDependencies(fixtureRoot)
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const pem = publicKey.export({ format: 'pem', type: 'spki' })
    const signatureBinding = {
      schemaDigest: storageV2.sqliteSchemaSha256,
      profileDigest: census.profile.profileDigest,
      source: sourceTree(process.cwd()),
    }
    const manifest = Buffer.from(
      canonicalReleaseManifest({
        version: 1,
        purpose: 'appraisejs-publishing-release/v1',
        keyId:
          'sha256:' +
          createHash('sha256')
            .update(publicKey.export({ format: 'der', type: 'spki' }))
            .digest('hex'),
        binding: signatureBinding,
        dependencies,
      }),
    )
    const signature = sign(
      null,
      Buffer.concat([Buffer.from('APPRAISEJS-PUBLISHING-RELEASE-V1\n'), manifest]),
      privateKey,
    )
    assert.equal(inspectReleaseSignature(manifest, signature, pem, signatureBinding, dependencies).status, 'verified')
    assert.equal(
      inspectReleaseSignature(
        manifest,
        signature,
        pem,
        { ...signatureBinding, profileDigest: '0'.repeat(64) },
        dependencies,
      ).code,
      'SIGNED_RELEASE_INPUTS_DRIFT',
    )
    assert.equal(inspectOfficialRelease(manifest, signature, signatureBinding, fixtureRoot).status, 'unsupported')
    const fixtureLibrary = join(fixtureRoot, 'node_modules/fixture')
    await writeFile(fixtureLibrary, 'changed fixture dependency bytes')
    assert.equal(
      inspectReleaseSignature(manifest, signature, pem, signatureBinding, measureInstalledDependencies(fixtureRoot))
        .code,
      'SIGNED_RELEASE_INPUTS_DRIFT',
    )
    await writeFile(fixtureLibrary, 'fixture dependency bytes')
    const beforeRows = await rows()
    const beforeEpochs = sharedResourceKinds.map(kind => {
      const row = beforeRows.find(item => item.kind === kind)
      assert.ok(row)
      return { kind, epoch: row.epoch }
    })
    const bindingInput = {
      ...selection,
      draftContentDigest: census.draftContentDigest,
      releaseManifestDigest: createHash('sha256').update(manifest).digest('hex'),
      schemaDigest: signatureBinding.schemaDigest,
      profileDigest: signatureBinding.profileDigest,
      censusDigest: census.censusDigest,
      descriptorDigest: census.descriptor.dependencyDigest,
      guards: census.retainedGuards,
      before: beforeEpochs,
      after: census.epochs,
    }
    const observation = cleanPublicationBindingV2(bindingInput)
    assert.notEqual(cleanPublicationBindingV2({ ...bindingInput, censusDigest: '0'.repeat(64) }), observation)
    assert.equal(
      cleanPublicationBindingV2({ ...bindingInput, guards: [...bindingInput.guards].reverse() }),
      observation,
    )
    assert.notEqual(
      cleanPublicationBindingV2({
        ...bindingInput,
        guards: bindingInput.guards.map(guard =>
          guard.kind === 'TEST_SUITE' ? { ...guard, coverageDigest: '0'.repeat(64) } : guard,
        ),
      }),
      observation,
    )
    assert.throws(() => cleanPublicationBindingV2({ ...bindingInput, suiteId: 'wrong-suite' }), /retained suite/)
    assert.throws(() => cleanPublicationBindingV2({ ...bindingInput, after: bindingInput.before }), /epoch transition/)
    await assert.rejects(
      db.$transaction(async tx => {
        await contendSharedResourceDomainsForJourneyCreation(tx, targetProjectId)
        // A V2 binding cannot be written as a V1 domain proof. This is a negative contract test.
        await tx.$executeRaw`UPDATE "QualityJourneySharedResourceCoverage"
        SET state='COMPLETE', epoch=epoch+1, completedAt=CURRENT_TIMESTAMP,
          writerClosureDigest=${observation}, readerClosureDigest=${observation},
          sourceUniverseDigest=${observation}, reconciliationDigest=${observation}, proofKind='JOURNEY_FREE_V2'
        WHERE targetProjectId=${targetProjectId} AND kind='TEST_SUITE'`
      }),
      /CHECK constraint failed[\s\S]*proofKind/,
    )
    assert.equal(await bytes(), savedHash)
    const encoded = encodeCleanPublicationBindingV2(bindingInput)
    const suiteGuard = bindingInput.guards.find(guard => guard.kind === 'TEST_SUITE')
    const moduleGuard = bindingInput.guards.find(guard => guard.kind === 'MODULE')
    assert.ok(suiteGuard?.coverageDigest && moduleGuard?.coverageDigest)
    const guardSetJson = canonicalSharedResourceJson(bindingInput.guards)
    const appendObservation = async (
      tx: Parameters<typeof inspectStoredFirstPublicationV2>[0],
      guardDigest = suiteGuard.coverageDigest,
    ) => {
      await tx.$executeRaw`INSERT INTO FirstPublicationProofV2
        (digest,kind,targetProjectId,draftId,draftVersion,suiteId,moduleId,releaseManifestDigest,
          suiteGuardDigest,moduleGuardDigest,bindingJson,guardSetJson)
        VALUES (${encoded.digest},'JOURNEY_FREE_V2',${targetProjectId},${saved.id},${saved.version},
          ${suiteId},${moduleId},${bindingInput.releaseManifestDigest},${guardDigest},
          ${moduleGuard.coverageDigest},${encoded.body},${guardSetJson})`
    }
    // The stored witness is derived from fixture evidence and is not a coverage grant.
    await assert.rejects(
      db.$transaction(tx => appendObservation(tx)),
      /V2 proof scope or epochs refused/,
    )
    await assert.rejects(
      db.$transaction(async tx => {
        await contendSharedResourceDomainsForJourneyCreation(tx, targetProjectId)
        await appendObservation(tx, '0'.repeat(64))
      }),
      /V2 proof scope or epochs refused/,
    )
    assert.equal(await bytes(), savedHash)
    await assert.rejects(
      db.$transaction(async tx => {
        await contendSharedResourceDomainsForJourneyCreation(tx, targetProjectId)
        await appendObservation(tx)
        const draft = await getScenarioDraft(targetProjectId, saved.id, tx)
        assert.ok(draft)
        // The exact existing-suite write still requires authorizing coverage. No side row can supply it.
        await createTestCaseFromInputInTransaction(tx, { ...draft.content, testSuiteIds: [suiteId] }, targetProjectId)
      }),
      refusesCoverage,
    )
    assert.equal(await bytes(), savedHash)
    const receiptRequest = {
      targetProjectId,
      draftId: saved.id,
      draftVersion: saved.version,
      suiteId,
      requestHash: review.reviewHash.slice('sha256:'.length),
      requestId: randomUUID(),
    }
    assert.deepEqual(await inspectStoredFirstPublicationV2(db, receiptRequest), { status: 'missing' })
    await assert.rejects(
      db.$transaction(async tx => {
        await contendSharedResourceDomainsForJourneyCreation(tx, targetProjectId)
        await appendObservation(tx)
        const draft = await getScenarioDraft(targetProjectId, saved.id, tx)
        assert.ok(draft)
        const standalone = await createTestCaseFromInputInTransaction(
          tx,
          { ...draft.content, testSuiteIds: [] },
          targetProjectId,
        )
        // Construct a storage-reader control in a transaction that is always rolled back.
        // This is deliberately not the app's guarded existing-suite publication path.
        await tx.$executeRaw`INSERT INTO "_TestSuiteTestCases" (A,B) VALUES (${standalone.id},${suiteId})`
        const receiptId = randomUUID()
        await tx.$executeRaw`INSERT INTO ScenarioDraftPublicationReceiptV2
          (id,proofDigest,targetProjectId,requestId,requestHash,draftId,draftVersion,suiteId,testCaseId)
          VALUES (${receiptId},${encoded.digest},${targetProjectId},${receiptRequest.requestId},${receiptRequest.requestHash},
            ${saved.id},${saved.version},${suiteId},${standalone.id})`
        const expected = { status: 'recorded_unqualified', receiptId, testCaseId: standalone.id }
        assert.deepEqual(await inspectStoredFirstPublicationV2(tx, receiptRequest), expected)
        assert.deepEqual(await inspectStoredFirstPublicationV2(tx, receiptRequest), expected)
        assert.deepEqual(
          await inspectStoredFirstPublicationV2(tx, { ...receiptRequest, requestHash: '0'.repeat(64) }),
          { status: 'conflict' },
        )
        await assert.rejects(
          tx.$executeRaw`DELETE FROM ScenarioDraftPublicationReceiptV2 WHERE id=${receiptId}`,
          /V2 receipt is append-only/,
        )
        await assert.rejects(
          tx.$executeRaw`INSERT OR REPLACE INTO ScenarioDraftPublicationReceiptV2
            SELECT * FROM ScenarioDraftPublicationReceiptV2 WHERE id=${receiptId}`,
          /V2 receipt is append-only/,
        )
        assert.equal(await tx.testRun.count({ where: target }), 0)
        assert.equal(await tx.qualityJourneyExecutionConsent.count({ where: target }), 0)
        throw rollback
      }),
      error => error === rollback,
    )
    assert.equal(await bytes(), savedHash)
    await assert.rejects(
      db.$transaction(async tx => {
        await contendSharedResourceDomainsForJourneyCreation(tx, targetProjectId)
        await appendObservation(tx)
        await tx.$executeRaw`INSERT INTO ScenarioDraftPublicationReceiptV2
        (id,proofDigest,targetProjectId,requestId,requestHash,draftId,draftVersion,suiteId,testCaseId)
        VALUES (${randomUUID()},${encoded.digest},${targetProjectId},${receiptRequest.requestId},${receiptRequest.requestHash},
          ${saved.id},${saved.version},${suiteId},'no-such-case')`
      }),
      /V2 receipt scope refused/,
    )
    assert.equal(await bytes(), savedHash)
    await assert.rejects(
      db.$transaction(async tx => {
        await contendSharedResourceDomainsForJourneyCreation(tx, targetProjectId)
        await appendObservation(tx)
        await assert.rejects(
          tx.$executeRaw`INSERT OR REPLACE INTO FirstPublicationProofV2
            SELECT * FROM FirstPublicationProofV2 WHERE digest=${encoded.digest}`,
          /V2 proof is append-only/,
        )
        await tx.$executeRaw`UPDATE FirstPublicationProofV2 SET kind=kind WHERE digest=${encoded.digest}`
      }),
      /V2 proof is append-only/,
    )
    assert.equal(await bytes(), savedHash)
    assert.deepEqual(census.descriptor?.keys, [
      { kind: 'MODULE', resourceId: moduleId },
      { kind: 'TEST_SUITE', resourceId: suiteId },
    ])
    const extraSource = await observe(async tx => {
      await tx.environment.create({ data: { name: 'Disposable', baseUrl: 'http://127.0.0.1', ...target } })
    })
    assert.ok('occupied' in extraSource)
    assert.deepEqual(extraSource.occupied, ['Environment'])
    assert.ok([...extraSource.issues].includes('OUTSIDE_CLEAN_PROFILE_ROWS_PRESENT'))
    assert.equal(extraSource.censusDigest, null)
    const unsupportedDraft = await observe(async tx => {
      const row = await tx.authoringScenarioDraft.findUniqueOrThrow({ where: { id: saved.id } })
      const body = JSON.parse(row.contentJson)
      body.steps[0].invocation.inputs.expected = 42
      await tx.authoringScenarioDraft.update({ where: { id: saved.id }, data: { contentJson: JSON.stringify(body) } })
    })
    assert.ok([...unsupportedDraft.issues].includes('CLEAN_PROFILE_DRAFT_INVOCATION_UNSUPPORTED'))
    assert.equal(unsupportedDraft.censusDigest, null)
    const extraTelemetry = await observe(async tx => {
      await tx.stepDefinitionTelemetryEvent.create({
        data: {
          surface: 'human',
          outcome: 'draft_created',
          stepId: definition.identity.id,
          stepVersion: definition.identity.version,
          payloadJson: '{}',
        },
      })
    })
    assert.ok('registry' in extraTelemetry)
    assert.ok([...extraTelemetry.issues].includes('FRESH_BUILT_IN_REGISTRY_OR_TELEMETRY_MISMATCH'))
    const missingWorker = await observe(async tx => {
      await tx.qualityJourneyManagedWorkerSlot.delete({ where: { id: 3 } })
    })
    assert.ok('registry' in missingWorker)
    assert.ok([...missingWorker.issues].includes('CLEAN_PROFILE_WORKER_SLOT_MISMATCH'))
    assert.deepEqual(
      (
        await observe(async tx => {
          await tx.$executeRaw`CREATE TABLE UnexpectedSource (targetProjectId TEXT)`
        })
      ).issues,
      ['SQLITE_SCHEMA_DRIFT'],
    )
    assert.deepEqual(
      (
        await observe(async tx => {
          await tx.$executeRaw`UPDATE _prisma_migrations SET checksum = 'changed' WHERE migration_name = (SELECT min(migration_name) FROM _prisma_migrations)`
        })
      ).issues,
      ['MIGRATION_LEDGER_DRIFT'],
    )
    // The ordinary authoring path creates complete per-row guards in UNKNOWN domains.
    // Probe the actual immutable guard transition after all five CAS operations, without writing a proof.
    await assert.rejects(
      db.$transaction(async tx => {
        await contendSharedResourceDomainsForJourneyCreation(tx, targetProjectId)
        await tx.$executeRaw`UPDATE "QualityJourneySharedResourceGuard"
          SET epoch=epoch+1, coverageDigest=${'0'.repeat(64)}
          WHERE targetProjectId=${targetProjectId} AND kind='TEST_SUITE' AND resourceId=${suiteId}`
      }),
      /SRP1 guard identity, coverage, tombstone or epoch refused/,
    )
    assert.equal(await bytes(), savedHash)
    await assert.rejects(rehearseDraftPublication(db, { ...review, projectId: 'other-project' }), { code: 'NOT_FOUND' })
    await assert.rejects(rehearseDraftPublication(db, { ...review, suiteId: 'other-suite' }), { code: 'NOT_FOUND' })
    await assert.rejects(rehearseDraftPublication(db, { ...review, draftVersion: saved.version + 1 }), {
      code: 'CONFLICT',
    })
    await assert.rejects(rehearseDraftPublication(db, { ...review, reviewHash: 'stale-review' }), { code: 'CONFLICT' })
    await assert.rejects(rehearseDraftPublication(db, review), refusesCoverage)
    await assert.rejects(rehearseDraftPublication(db, review), refusesCoverage)
    assert.equal(await bytes(), savedHash)
    assert.equal(await db.authoringScenarioDraft.count({ where: target }), 1)
    assert.equal(await db.testCase.count({ where: target }), 0)
    assert.equal(await db.qualityJourneyExecutionConsent.count({ where: target }), 0)
    assert.equal(await db.testRun.count({ where: target }), 0)
    assert.equal(await db.report.count({ where: target }), 0)
    const current = await db.authoringScenarioDraft.findUniqueOrThrow({ where: { id: saved.id } })
    await persistScenarioDraft(
      {
        kind: 'update',
        projectId: targetProjectId,
        draftId: saved.id,
        version: saved.version,
        content: { ...JSON.parse(current.contentJson), title: 'Newer receipt page title' },
      },
      db,
    )
    const updatedHash = await bytes()
    await assert.rejects(rehearseDraftPublication(db, review), { code: 'CONFLICT' })
    assert.equal(await bytes(), updatedHash)
  } finally {
    await db.$disconnect()
    await rm(directory, { recursive: true, force: true })
  }
})
