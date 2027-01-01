import { PrismaClient } from '@prisma/client'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createConnection } from 'node:net'
import { expect, it, vi } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { prepareReviewedEngineSource } from '@/lib/engine-native/prepare'
import {
  nativeCredentialScopeForEngine,
  startNativeRunCredentialSession,
  verifyNativeCredentialIssue,
} from './native-credential-issue-service'

it.skipIf(process.env.APPRAISE_NATIVE_CREDENTIAL_BROKER_SOCKET_PROOF !== '1')(
  'issues only from exact migrated app environment, preserves value-free durable evidence, refuses changed scope',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'native-credential-issue-'))
    const path = join(dir, 'state.db')
    await copyMigratedTestDatabase(path)
    const client = new PrismaClient({ datasources: { db: { url: 'file:' + path } } })
    const password = 'SYNTHETIC-SECRET-123456!'
    const username = 'SYNTHETIC-ACCOUNT'
    vi.stubEnv('APPRAISE_OWNED_TEST_PASSWORD', password)
    try {
      const project = await createTargetProjectFixture(client, {
        id: randomUUID(),
        kind: 'REMOTE_BLACK_BOX',
        canonicalIdentity: 'owned-credential-storage',
        displayName: 'Owned credential fixture',
        fingerprint: 'fixture',
        automationFramework: 'PLAYWRIGHT',
      })
      const env = await client.environment.create({
        data: {
          targetProjectId: project.id,
          name: 'Owned',
          baseUrl: 'http://127.0.0.1:43218',
          username,
          passwordEnvironmentVariable: 'APPRAISE_OWNED_TEST_PASSWORD',
          credentialState: 'REFERENCE_CONFIGURED',
        },
      })
      const tc = await client.testCase.create({
        data: { targetProjectId: project.id, title: 'Credential fixture', description: 'Synthetic' },
      })
      const run = await client.testRun.create({
        data: {
          name: 'Credential ledger',
          targetProjectId: project.id,
          environmentId: env.id,
          status: 'RUNNING',
          testCases: { create: { testCaseId: tc.id, status: 'RUNNING' } },
        },
      })
      const action = (id: string) => ({ id, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) })
      const art = await prepareReviewedEngineSource({
        repository: new EngineNativeArtifactRepository(client),
        projectId: project.id,
        engine: 'playwright',
        plan: {
          changesData: true,
          cases: [
            {
              caseId: tc.id,
              scenarioRevisionId: 'rev',
              title: 'Credential fixture',
              steps: [
                {
                  stepId: 'open',
                  operationId: 'browser.navigation.goto',
                  version: '1',
                  inputs: { url: '/' },
                  action: action('browser.navigation.goto'),
                },
                {
                  stepId: 'fill',
                  operationId: 'browser.forms.fill.configured.credential',
                  version: '1',
                  inputs: { target: '#password' },
                  action: action('browser.forms.fill.configured.credential'),
                },
              ],
            },
          ],
        },
      })
      const receipt = await client.engineNativeQualificationReceipt.create({
        data: {
          requestId: 'credential-issue-only',
          testRunId: run.id,
          targetProjectId: project.id,
          artifactHash: art.artifactHash,
          caseId: tc.id,
          environmentId: env.id,
          fixtureOrigin: env.baseUrl,
          engine: 'playwright',
          status: 'RUNNING',
          policyScope: nativeCredentialScopeForEngine('playwright'),
          credentialMode: 'brokered-http-loopback-v1',
          credentialScopeVersion: env.scopeVersion,
        },
      })
      const session = await startNativeRunCredentialSession(client, receipt.id)
      try {
        const requestId = randomUUID()
        const request = { version: 1 as const, requestId, caseId: tc.id, environmentId: env.id, origin: env.baseUrl }
        const wire = await new Promise<string>((resolve, reject) => {
          const socket = createConnection(session.socketPath)
          let out = ''
          socket.once('connect', () => socket.write(JSON.stringify({ ...request, token: session.token }) + '\n'))
          socket.on('data', chunk => {
            out += chunk.toString()
          })
          socket.on('error', reject)
          socket.once('close', () => resolve(out))
          socket.setTimeout(2500, () => {
            socket.destroy()
            reject(Error('socket timed out'))
          })
        })
        expect(JSON.parse(wire)).toEqual({ version: 1, requestId, password, username })
        const issue = await client.engineNativeCredentialIssue.findUniqueOrThrow({
          where: { qualificationReceiptId: receipt.id },
        })
        expect(await verifyNativeCredentialIssue(client, receipt, request)).toEqual(issue.issueHash)
        for (const secret of [username, password, session.token, 'APPRAISE_OWNED_TEST_PASSWORD'])
          expect(JSON.stringify(issue)).not.toContain(secret)
        expect((await readFile(path)).includes(Buffer.from(password))).toBe(false)
        await expect(
          verifyNativeCredentialIssue(client, receipt, { ...request, requestId: randomUUID() }),
        ).rejects.toThrow()
        await client.environment.update({ where: { id: env.id }, data: { scopeVersion: { increment: 1 } } })
        await expect(startNativeRunCredentialSession(client, receipt.id)).rejects.toThrow('exact reviewed environment')
      } finally {
        await session.close()
      }
    } finally {
      await client.$disconnect()
      vi.unstubAllEnvs()
      await rm(dir, { recursive: true, force: true })
    }
  },
)
