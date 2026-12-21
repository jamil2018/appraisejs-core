import { journeyRegressions, currentRegressionScope } from './journey-regressions'
import {
  createQualityJourneyDraft,
  confirmQualityJourneyDraft,
} from '@/services/coordinator/quality-journey-draft-service'
import { hashQualityJourneyRequirement } from '@/lib/quality-journey'
import { execFileSync } from 'node:child_process'
import { RuntimeCapsuleTestRunService } from '@/services/test-run/runtime-capsule-test-run-service'
import { mkdtemp, rm, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PrismaClient } from '@prisma/client'
import { it, expect } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { seedPreparedJourneyExecution } from '@/test/prepared-journey-execution-fixture'
import { completeCollaborationFixtureCoverage } from '@/services/repository-collaboration/collaboration-coverage.test-fixture'
import { coverageSuccessors, readCoverageReview, decideCoverage } from './coverage-review'
import { coverageReply, readCoverageNotes } from './feature-knowledge'

async function fixture(work: (db: PrismaClient, path: string) => Promise<void>) {
  const path = await mkdtemp(join(tmpdir(), 'coverage-test-'))
  const file = join(path, 'db.sqlite')
  await copyMigratedTestDatabase(file)
  // The prepared Journey fixture temporarily changes connection-local SQLite PRAGMAs.
  const db = new PrismaClient({ datasources: { db: { url: `file:${file}?connection_limit=1` } } })
  try {
    await work(db, path)
  } finally {
    await db.$disconnect()
    await rm(path, { recursive: true, force: true })
  }
}

it(
  'detects replacements during an approved Journey and leaves protected tests untouched',
  () =>
    fixture(async (db, path) => {
      const prior = await seedPreparedJourneyExecution(db, path, {
        label: 'Reset project filters',
        consentFixture: true,
      })
      const target = await seedPreparedJourneyExecution(db, path, {
        label: 'Reset project filters',
        fixtureSuffix: 'later',
        reuseFixtureProject: true,
        consentFixture: true,
      })
      const [enforcement] = await db.$queryRaw<Array<{ foreign_keys: bigint }>>`PRAGMA foreign_keys`
      expect(Number(enforcement.foreign_keys)).toBe(1)
      const { targetProjectId, journeyId } = target
      const old = { id: prior.testCaseId }
      expect(prior.journeyId).not.toBe(journeyId)
      const review = await readCoverageReview(targetProjectId, { journeyId }, db)
      expect(review.pairs).toMatchObject([
        { older: { id: old.id }, replacement: { id: target.testCaseId }, blocked: expect.any(String) },
      ])
      expect((await readCoverageReview(targetProjectId, { journeyId: 'unrelated' }, db)).pairs).toHaveLength(0)
      await expect(
        decideCoverage({ projectId: targetProjectId, decision: 'ARCHIVE', hash: review.pairs[0].hash }, db),
      ).rejects.toThrow()
      await decideCoverage({ projectId: targetProjectId, decision: 'SUPERSEDE', hash: review.pairs[0].hash }, db)
      expect((await readCoverageReview(targetProjectId, {}, db)).pairs).toHaveLength(0)
      expect(await coverageSuccessors(db, targetProjectId, [old.id])).toMatchObject([{ id: target.testCaseId }])
      expect((await db.testCase.findUniqueOrThrow({ where: { id: old.id } })).archivedAt).toBeNull()
    }),
  30000,
)

it(
  'validates replacement evidence, scopes decisions and preserves historical executions',
  () =>
    fixture(async (db, path) => {
      for (const id of ['alpha', 'beta']) {
        await createTargetProjectFixture(db, {
          id,
          displayName: id,
          kind: 'LOCAL_WORKSPACE',
          canonicalPath: join(path, id),
          canonicalIdentity: 'path:' + id,
          fingerprint: id,
        })
        await db.module.create({ data: { targetProjectId: id, name: 'Billing', id: 'module-' + id } })
        await db.testSuite.create({
          data: { targetProjectId: id, name: 'Invoices', moduleId: 'module-' + id, id: 'suite-' + id },
        })
      }
      const targetProjectId = 'alpha',
        projectId = targetProjectId
      const add = (id: string, day: number, title = 'Download invoice') =>
        db.testCase.create({
          data: {
            id,
            title,
            description: id,
            targetProjectId,
            createdAt: new Date(day * 86400000),
            TestSuite: { connect: { id: 'suite-alpha' } },
          },
        })
      await add('one', 1)
      await add('two', 2)
      await add('three', 3)
      await add('side-old', 1, 'Export ledger')
      await add('side-new', 2, 'Export ledger')
      await completeCollaborationFixtureCoverage(
        db,
        targetProjectId,
        ['TEST_CASE'],
        ['one', 'two', 'three', 'side-old', 'side-new'].map(resourceId => ({ kind: 'TEST_CASE', resourceId })),
      )
      const read = () => readCoverageReview(projectId, {}, db)
      const review = await read()
      expect(review.pairs).toHaveLength(2)
      expect(review.pairs.map(pair => [pair.older.id, pair.replacement.id]).sort()).toEqual([
        ['side-old', 'side-new'],
        ['two', 'three'],
      ])
      const hash = review.pairs.find(pair => pair.older.id === 'two')!.hash
      await expect(decideCoverage({ projectId: 'beta', decision: 'ARCHIVE', hash }, db)).rejects.toThrow()
      await db.testCase.update({ where: { id: 'three' }, data: { description: 'Revised' } })
      await expect(decideCoverage({ projectId, decision: 'ARCHIVE', hash }, db)).rejects.toThrow()
      const pairs = (await read()).pairs
      const keptPair = pairs.find(pair => pair.older.id === 'side-old')!
      const env = await db.environment.create({ data: { targetProjectId, name: 'Demo', baseUrl: 'http://localhost' } })
      const busy = await db.testRun.create({
        data: {
          targetProjectId,
          name: 'Temporarily busy',
          environmentId: env.id,
          status: 'RUNNING',
          testCases: { create: { testCaseId: keptPair.older.id } },
        },
      })
      const activeKeepPair = (await read()).pairs.find(pair => pair.older.id === keptPair.older.id)!
      await decideCoverage({ projectId, decision: 'KEEP', hash: activeKeepPair.hash }, db)
      await db.testRun.update({ where: { id: busy.id }, data: { status: 'COMPLETED' } })
      expect((await read()).pairs).toHaveLength(1)
      const [archivePair] = (await read()).pairs
      expect(archivePair).toMatchObject({ older: { id: 'two' }, replacement: { id: 'three' } })
      const older = archivePair.older.id
      const run = await db.testRun.create({
        data: {
          targetProjectId,
          name: 'History',
          environmentId: env.id,
          status: 'RUNNING',
          testCases: { create: { testCaseId: older } },
        },
      })
      const command = { projectId, decision: 'ARCHIVE' as const, hash: archivePair.hash }
      await expect(decideCoverage(command, db)).rejects.toThrow()
      await db.testRun.update({ where: { id: run.id }, data: { status: 'COMPLETED' } })
      await decideCoverage(command, db)
      await decideCoverage(command, db)
      expect(await coverageSuccessors(db, targetProjectId, [older])).toMatchObject([{ id: 'three' }])
      expect(await db.coverageDecision.count()).toBe(2)
      await expect(db.testCase.delete({ where: { id: keptPair.older.id } })).rejects.toThrow()
      await expect(db.targetProject.delete({ where: { id: projectId } })).rejects.toThrow()
      expect(await db.testRunTestCase.count({ where: { testCaseId: older } })).toBe(1)
      expect(await db.testCase.count({ where: { archivedAt: null } })).toBe(4)
      const [postArchivePair] = (await read()).pairs
      expect(postArchivePair).toMatchObject({ older: { id: 'one' }, replacement: { id: 'three' } })
      await decideCoverage({ projectId, decision: 'KEEP', hash: postArchivePair.hash }, db)
      expect((await read()).pairs).toHaveLength(0)
      await add('new', 4, 'Pay online')
      await add('old', 1, 'Pay with cash')
      for (const text of ['"Pay online" replaces "Pay with cash"', '"Payments" belongs in "Billing"']) {
        const reply = await coverageReply(db, targetProjectId, text)
        expect(reply?.records?.length).toBeGreaterThan(0)
        await db.projectConversation.create({
          data: {
            targetProjectId,
            title: 'Chat',
            messages: {
              create: [
                { ordinal: 1, role: 'USER', content: text, turnId: text },
                {
                  ordinal: 2,
                  role: 'APPRAISE',
                  content: reply!.content,
                  turnId: text,
                  recordsJson: JSON.stringify(reply!.records),
                },
              ],
            },
          },
        })
      }
      expect((await readCoverageNotes(db, projectId)).modules.get('payments')).toBe('module-alpha')
      expect((await readCoverageNotes(db, 'beta')).modules.size).toBe(0)
      expect((await read()).pairs).toMatchObject([{ older: { id: 'old' }, replacement: { id: 'new' } }])
    }),
  30000,
)

it(
  'retains an exact saved replacement ID when a later duplicate title appears',
  () =>
    fixture(async (db, path) => {
      const targetProjectId = 'explicit-note'
      await createTargetProjectFixture(db, {
        id: targetProjectId,
        displayName: 'Explicit note',
        kind: 'LOCAL_WORKSPACE',
        canonicalPath: path,
        canonicalIdentity: `path:${path}`,
        fingerprint: 'explicit-note',
      })
      const moduleRow = await db.module.create({ data: { targetProjectId, name: 'Billing' } })
      const suite = await db.testSuite.create({ data: { targetProjectId, name: 'Invoices', moduleId: moduleRow.id } })
      const add = (id: string, title: string, day: number) =>
        db.testCase.create({
          data: {
            id,
            title,
            description: id,
            targetProjectId,
            createdAt: new Date(day * 86400000),
            TestSuite: { connect: { id: suite.id } },
          },
        })
      await add('old-invoice', 'Download old invoice', 1)
      await add('exact-new', 'Download new invoice', 3)
      const text = '"Download new invoice" replaces "Download old invoice"'
      const reply = await coverageReply(db, targetProjectId, text)
      expect(reply?.records?.map(record => record.id)).toEqual(['old-invoice', 'exact-new'])
      await db.projectConversation.create({
        data: {
          targetProjectId,
          title: 'Chat',
          messages: {
            create: [
              { ordinal: 1, role: 'USER', content: text, turnId: 'exact-note' },
              {
                ordinal: 2,
                role: 'APPRAISE',
                content: reply!.content,
                turnId: 'exact-note',
                recordsJson: JSON.stringify(reply!.records),
              },
            ],
          },
        },
      })
      await add('other-new', 'Download new invoice', 2)
      const pairs = (await readCoverageReview(targetProjectId, {}, db)).pairs
      expect(pairs.find(pair => pair.older.id === 'old-invoice')).toMatchObject({
        older: { id: 'old-invoice' },
        replacement: { id: 'exact-new' },
        reason: 'A saved Chat note identifies this replacement.',
      })
      expect(await db.coverageDecision.count()).toBe(0)
    }),
  30000,
)

it(
  'withholds ambiguous inferred successors even after Keep both',
  () =>
    fixture(async (db, path) => {
      const targetProjectId = 'ambiguous'
      await createTargetProjectFixture(db, {
        id: targetProjectId,
        displayName: 'Ambiguous',
        kind: 'LOCAL_WORKSPACE',
        canonicalPath: path,
        canonicalIdentity: `path:${path}`,
        fingerprint: 'ambiguous',
      })
      const moduleRow = await db.module.create({ data: { targetProjectId, name: 'Billing' } })
      const suite = await db.testSuite.create({ data: { targetProjectId, name: 'Invoices', moduleId: moduleRow.id } })
      for (const [id, day] of [
        ['a-old', 1],
        ['a-next', 2],
        ['a-third', 3],
      ] as const)
        await db.testCase.create({
          data: {
            id,
            title: 'Download invoice',
            description: id,
            targetProjectId,
            createdAt: new Date(day * 86400000),
            TestSuite: { connect: { id: suite.id } },
          },
        })
      const read = () => readCoverageReview(targetProjectId, {}, db)
      const [pair] = (await read()).pairs
      expect(pair).toMatchObject({ older: { id: 'a-next' }, replacement: { id: 'a-third' } })
      expect((await read()).pairs).toHaveLength(1)
      expect(await db.coverageDecision.count()).toBe(0)
      await decideCoverage({ projectId: targetProjectId, hash: pair.hash, decision: 'KEEP' }, db)
      expect((await read()).pairs).toHaveLength(0)
      expect(await db.testCase.count({ where: { targetProjectId, archivedAt: null } })).toBe(3)
    }),
  30000,
)

it(
  'pins the owned launch and retains each case range after another run or a suite move',
  () =>
    fixture(async (db, path) => {
      const root = await realpath(path)
      const git = (...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
          cwd: root,
          encoding: 'utf8',
          env: { NODE_ENV: 'test', PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
        }).trim()
      git('init', '-q')
      const change = async (file: string, text: string) => {
        await writeFile(join(root, file), text)
        git('add', file)
        git('commit', '-qm', text)
        return git('rev-parse', 'HEAD')
      }
      await change('tools.ts', 'export const normalize=String')
      await change('one.ts', "import {normalize} from './tools'; export const search = normalize")
      await change('two.ts', "import {normalize} from './tools'; export const catalog = normalize")
      const base = await change('filter.ts', 'old')
      const targetProjectId = 'range'
      await createTargetProjectFixture(db, {
        id: targetProjectId,
        displayName: 'Fixture',
        kind: 'LOCAL_WORKSPACE',
        canonicalPath: root,
        canonicalIdentity: 'path:' + root,
        fingerprint: 'range',
      })
      const { id: environmentId } = await db.environment.create({
        data: { targetProjectId, name: 'Fixture', baseUrl: 'http://localhost' },
      })
      const { id: moduleId } = await db.module.create({ data: { targetProjectId, name: 'Catalog' } })
      const suite = async (name: string) => db.testSuite.create({ data: { targetProjectId, moduleId, name } })
      const original = await suite('Original')
      const moved = await suite('Updated')
      const launch = async (title: string) => {
        const { id: testCaseId } = await db.testCase.create({
          data: { title, description: 'Fixture', targetProjectId, TestSuite: { connect: { id: original.id } } },
        })
        const run = await db.testRun.create({
          data: {
            targetProjectId,
            environmentId,
            status: 'RUNNING',
            name: title,
            testCases: { create: { testCaseId, testSuiteId: original.id, status: 'COMPLETED', result: 'FAILED' } },
          },
          include: { testCases: true },
        })
        const { id: capsuleId } = await db.runtimeCapsule.create({
          data: {
            targetProjectId,
            testRunId: run.id,
            validationHash: 'test',
            capsuleHash: 'test',
            manifestHash: 'test',
            manifestJson: '{}',
            storagePath: run.id,
          },
        })
        const attempt = await db.runtimeCapsuleExecutionAttempt.create({
          data: {
            testRunId: run.id,
            capsuleId,
            receiptHash: 'test',
            preflightResultJson: '{}',
            preflightResultHash: 'test',
            preflightCheckedAt: new Date(),
            ownerToken: 'owner',
            state: 'STARTING',
          },
        })
        const service = new RuntimeCapsuleTestRunService(db)
        const admit = (ownerToken: string) =>
          service['assertReadyBeforeSpawn']({
            testRun: run,
            attempt: { ...attempt, ownerToken },
            repositoryRoot: root,
            beforeSpawnError: 'ownership',
          } as never)
        await expect(admit('wrong')).rejects.toThrow('ownership')
        expect(await db.testRunRepositoryRevision.findUnique({ where: { testRunId: run.id } })).toBeNull()
        await admit('owner')
        await db.report.create({
          data: {
            targetProjectId,
            testRunId: run.id,
            name: title,
            testCases: { create: { testRunTestCaseId: run.testCases[0].id, testCaseId, duration: '1' } },
          },
        })
        await db.testRun.update({
          where: { id: run.id },
          data: { status: 'COMPLETED', completedAt: new Date(), evidenceHealth: 'valid', result: 'FAILED' },
        })
        return { testCaseId, run }
      }
      const first = await launch('Catalog filter')
      expect(
        (await db.testRunRepositoryRevision.findUniqueOrThrow({ where: { testRunId: first.run.id } })).revision,
      ).toBe(base)
      await change('shared.ts', 'Catalog price support')
      await launch('Catalog sorting')
      await change('footer.ts', 'Copyright')
      await db.testCase.update({ where: { id: first.testCaseId }, data: { TestSuite: { set: [{ id: moved.id }] } } })
      const history = async () => (await readCoverageReview(targetProjectId, { feature: 'Catalog' }, db)).history!
      const rows = await history()
      expect(rows.find(r => r.id === first.testCaseId)?.changes).toMatchObject([
        { path: 'shared.ts', matched: true },
        { path: 'footer.ts', matched: false },
      ])
      expect(rows.find(r => r.id !== first.testCaseId)?.changes).toHaveLength(1)
      const changeId = await change('tools.ts', 'export const normalize=(s:string)=>s.trim()')
      await db.testCase.create({
        data: {
          title: 'Search',
          targetProjectId,
          description: 'Related case',
          TestSuite: { connect: { id: original.id } },
        },
      })
      const objective = 'Test Search'
      const { options } = await journeyRegressions(targetProjectId, { objective }, db)
      expect(options).toHaveLength(2)
      expect(options[0]).toMatchObject({
        module: 'Catalog',
        commit: changeId,
        from: ['one.ts', 'tools.ts'],
        to: ['two.ts', 'tools.ts'],
      })
      expect(
        (await journeyRegressions(targetProjectId, { objective, excludedScope: ['Catalog'] }, db)).options,
      ).toEqual([])
      const requirement = { objective, includedScope: [options[0].scope], environmentIds: [environmentId] }
      expect(await currentRegressionScope(targetProjectId, requirement, db)).toBe(true)
      expect(await currentRegressionScope(targetProjectId, { ...requirement, objective: 'Check Settings' }, db)).toBe(
        false,
      )
      const prepare = async (key: string) => {
        const { draft } = await createQualityJourneyDraft(
          { targetProjectId, requirement, idempotencyKey: key, managedWorkerProvider: 'CLAUDE_CODE' },
          db,
        )
        return {
          draftId: draft.id,
          targetProjectId,
          expectedDraftHash: draft.draftHash,
          expectedVersion: draft.version,
          requirementHash: hashQualityJourneyRequirement(requirement),
          hostingMode: 'APP_SERVER_LOCAL_V1' as const,
        }
      }
      const current = await prepare('current')
      const stale = await prepare('stale')
      const { journeyId } = await confirmQualityJourneyDraft(current, db)
      const revision = await db.qualityJourneyRevision.findFirstOrThrow({ where: { journeyId } })
      expect(JSON.parse(revision.contentJson).includedScope).toEqual([options[0].scope])
      await change('further.ts', 'export const unrelated=true')
      await expect(confirmQualityJourneyDraft(stale, db)).rejects.toThrow('Regression coverage changed')
      expect(await confirmQualityJourneyDraft(current, db)).toMatchObject({ journeyId, replayed: true })
      await db.testRun.create({
        data: {
          targetProjectId,
          environmentId,
          name: 'Incomplete evidence',
          status: 'COMPLETED',
          result: 'PASSED',
          testCases: {
            create: { testCaseId: first.testCaseId, testSuiteId: moved.id, status: 'COMPLETED', result: 'PASSED' },
          },
        },
      })
      expect((await history()).find(r => r.id === first.testCaseId)?.summary).toContain('lacks verified')
    }),
  30000,
)
