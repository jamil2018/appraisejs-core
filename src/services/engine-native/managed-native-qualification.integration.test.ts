import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import { ensureBuiltInStepDefinitionReadiness } from '@/services/step-definition/built-in-readiness-service'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions'
import { prepareSavedNativeScenarioInTransaction } from './saved-scenario-source'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { exportRetainedNativeArtifact } from '@/lib/engine-native/export'
import { materializeRetainedNativeArtifact } from '@/lib/engine-native/materialize'
import { launchMaterializedNativeQualification } from '@/lib/engine-native/launch'
import { readNativeQualificationResult } from '@/lib/engine-native/result'

const exec = promisify(execFile)
const ioEngine = process.env.APPRAISE_NATIVE_MANAGED_ENGINE
it.runIf(process.platform !== 'win32' && (ioEngine === 'playwright' || ioEngine === 'selenium'))(
  'prepares actual saved Actions then runs and exports the identical native artifact through Appraise owned supervision',
  async () => {
    const engine = ioEngine as 'playwright' | 'selenium'
    const root = await mkdtemp(path.join(tmpdir(), 'appraise-managed-native-'))
    const db = path.join(root, 'fixture.db')
    await copyMigratedTestDatabase(db)
    const client = new PrismaClient({ datasources: { db: { url: 'file:' + db } } })
    let title = 'Checkout'
    const server = createServer((_, res) =>
      res
        .writeHead(200, { 'Content-Type': 'text/html' })
        .end('<!doctype html><title>' + title + '</title><h1>Checkout</h1>'),
    )
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw Error('No fixture address.')
      const baseUrl = 'http://127.0.0.1:' + address.port
      await ensureBuiltInStepDefinitionReadiness(client)
      const project = await client.targetProject.create({
        data: {
          kind: 'REMOTE_BLACK_BOX',
          canonicalIdentity: 'managed-native:' + engine,
          fingerprint: 'sha256:managed-native:' + engine,
          displayName: engine,
          automationFramework: engine === 'playwright' ? 'PLAYWRIGHT' : 'SELENIUM',
        },
      })
      await client.environment.create({ data: { name: 'Fixture', baseUrl, targetProjectId: project.id } })
      const invocation = (id: string, inputs: Record<string, string>) => {
        const d = builtInStepDefinitions.find(d => d.identity.id === id)!
        return JSON.stringify({
          step: { id, version: d.identity.version, definitionHash: computeStepReferenceHash(d) },
          inputs,
        })
      }
      const saved = await client.testCase.create({
        data: {
          title: 'Checkout title',
          description: 'Synthetic fixture',
          targetProjectId: project.id,
          steps: {
            create: [
              {
                order: 1,
                label: 'Open checkout',
                gherkinStep: 'Given checkout is open',
                icon: 'NAVIGATION',
                invocationJson: invocation('browser.navigation.goto', { url: '/checkout' }),
              },
              {
                order: 2,
                label: 'Check title',
                gherkinStep: 'Then title is Checkout',
                icon: 'VALIDATION',
                invocationJson: invocation('browser.browser.assertion.assert.page.title', { expected: 'Checkout' }),
              },
            ],
          },
        },
        include: { steps: { orderBy: { order: 'asc' } } },
      })
      const prepared = await client.$transaction(tx =>
        prepareSavedNativeScenarioInTransaction(tx, {
          projectId: project.id,
          caseId: saved.id,
          expectedUpdatedAt: saved.updatedAt,
        }),
      )
      const repository = new EngineNativeArtifactRepository(client)
      const scope = { repository, projectId: project.id, engine, artifactHash: prepared.artifactHash }
      const zip = await exportRetainedNativeArtifact(scope)
      const zipPath = path.join(root, 'export.zip')
      await writeFile(zipPath, zip)
      // Verify the actual exported archive contains exactly the reviewed source.
      for (const file of await repository.files(scope)) {
        const extracted = await exec('unzip', ['-p', zipPath, file.path], { encoding: 'buffer' })
        expect(extracted.stdout).toEqual(file.bytes)
      }
      for (const correct of [true, false]) {
        const materialized = await materializeRetainedNativeArtifact({ ...scope, managedRoot: path.join(root, 'runs') })
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
          cwd: materialized.root,
          timeout: 120000,
        })
        title = correct ? 'Checkout' : 'Wrong title'
        const launched = await launchMaterializedNativeQualification({
          ...scope,
          materialized,
          baseUrl,
          approvedFixtureOrigin: baseUrl,
        })
        expect(launched.executableHash).toBe(prepared.artifact.executableHash)
        expect(launched.closure.runtimeBrowserCleanup).toBe('CLOSE_ACKNOWLEDGED')
        expect(launched.exitCode).toBe(correct ? 0 : 1)
        const result = await readNativeQualificationResult({ repository, projectId: project.id, result: launched })
        expect(result.cases).toHaveLength(1)
        expect(result.cases[0].caseId).toBe(saved.id)
        expect(result.cases[0].status).toBe(correct ? 'passed' : 'failed')
        expect(result.cases[0].steps.map(s => s.stepId)).toEqual(saved.steps.map(s => s.id))
        expect(result.cases[0].steps.map(s => s.status)).toEqual(['passed', correct ? 'passed' : 'failed'])
      }
      expect((await exportRetainedNativeArtifact(scope)).equals(zip)).toBe(true)
    } finally {
      server.closeAllConnections()
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
      await client.$disconnect()
      await rm(root, { recursive: true, force: true })
    }
  },
  360000,
)
