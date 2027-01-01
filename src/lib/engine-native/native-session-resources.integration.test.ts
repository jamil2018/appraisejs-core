import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import { nativeSessionFixture } from '@/test/native-session-fixture'
import { nativeSessionTestPlan, nativeSessionFlowTestPlan } from './native-session-test-plans'
import {
  defaultSessionCiSecretMapping,
  sessionCiSecretReview,
  sessionCiSecretEnvironment,
} from './native-session-ci-mapping'
import { makeIndependentNativeTargetReview } from './independent-target'
import { prepareReviewedEngineSource } from './prepare'
import { EngineNativeArtifactRepository } from './repository'
import { materializeRetainedNativeArtifact } from './materialize'
import { exportRetainedNativeArtifact } from './export'
import { launchMaterializedNativeQualification, NativeQualificationCancelled } from './launch'
import { parsePlaywrightNativeResult } from './playwright-result'
import { parseSeleniumNativeResult } from './selenium-result'
import {
  readSessionManifest,
  sessionIdentityApproval,
  sessionIdentityEnvironment,
} from './native-session-artifact-support'
import type { NativeEngine, EngineNativePlan } from './artifact'

const exec = promisify(execFile)
const enabled = process.env.APPRAISE_NATIVE_SESSION_BROWSER_PROOF === '1'
const composed = process.env.APPRAISE_NATIVE_SESSION_FLOW_PROOF === '1'
const ciMappingProof = process.env.APPRAISE_NATIVE_SESSION_CI_MAPPING_PROOF === '1'
const selected = process.env.APPRAISE_NATIVE_SESSION_ENGINE as NativeEngine | undefined
const engineList: NativeEngine[] = selected ? [selected] : ['playwright', 'selenium']
const scopedEnvironment = () => ({
  NODE_ENV: 'test' as const,
  ...Object.fromEntries(
    ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'PLAYWRIGHT_BROWSERS_PATH', 'CHROME_BIN', 'CHROMEDRIVER_PATH'].flatMap(
      k => (process.env[k] ? [[k, process.env[k]]] : []),
    ),
  ),
})

for (const engine of engineList)
  it.skipIf(!enabled)(
    'uses actual ' +
      engine +
      ' browser sessions, retained app launch, suite reuse, exact export, changed result and cancellation',
    async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'appraise-native-session-'))
      const db = path.join(root, 'fixture.db')
      await copyMigratedTestDatabase(db)
      const prisma = new PrismaClient({ datasources: { db: { url: 'file:' + db } } })
      const owned = nativeSessionFixture()
      try {
        await new Promise<void>(resolve => owned.server.listen(0, '127.0.0.1', resolve))
        const address = owned.server.address()
        if (!address || typeof address === 'string') throw Error('Fixture unavailable')
        const baseUrl = 'http://127.0.0.1:' + address.port + '/'
        const projectId = 'native-session-' + engine
        await prisma.targetProject.create({
          data: {
            id: projectId,
            kind: 'REMOTE_BLACK_BOX',
            canonicalIdentity: projectId,
            fingerprint: projectId,
            displayName: projectId,
            automationFramework: engine === 'playwright' ? 'PLAYWRIGHT' : 'SELENIUM',
          },
        })
        const repository = new EngineNativeArtifactRepository(prisma)
        const plan: EngineNativePlan = composed ? nativeSessionFlowTestPlan() : nativeSessionTestPlan()
        const retained = await prepareReviewedEngineSource({ repository, projectId, engine, plan })
        const scope = { repository, projectId, engine, artifactHash: retained.artifactHash }
        const manifest = readSessionManifest(retained.artifact.files)!
        const grant = {
          approvalHash: sessionIdentityApproval({ ...scope, baseUrl }, manifest).hash,
          values: owned.values,
        }
        const materialized = await materializeRetainedNativeArtifact({
          ...scope,
          managedRoot: path.join(root, 'managed'),
        })
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
          cwd: materialized.root,
          env: scopedEnvironment(),
          timeout: 120000,
        })
        const cases = retained.artifact.cases.map(c => ({
          caseId: c.caseId,
          ...(c.flow ? { flow: c.flow } : {}),
          stepIds: retained.artifact.stepMappings.filter(s => s.caseId === c.caseId).map(s => s.stepId),
        }))
        const parse = (reportText: string, exitCode: number | null) =>
          engine === 'playwright'
            ? parsePlaywrightNativeResult({ reportText, exitCode, expectedCases: cases })
            : parseSeleniumNativeResult({ reportText, exitCode, expectedCases: cases })
        const launch = () =>
          launchMaterializedNativeQualification({
            ...scope,
            materialized,
            baseUrl,
            approvedFixtureOrigin: new URL(baseUrl).origin,
            approvedIndependentTarget: baseUrl,
            allowIndependentChanges: true,
            sessionIdentities: grant,
            timeoutMs: 240000,
          })
        const checkNoSecrets = (value: string) => {
          for (const identity of owned.values) {
            expect(value).not.toContain(identity.username)
            expect(value).not.toContain(identity.password)
          }
        }
        // Actual app launch adapter refuses missing or stale approval before native browser dispatch.
        await expect(
          launchMaterializedNativeQualification({
            ...scope,
            materialized,
            baseUrl,
            approvedFixtureOrigin: new URL(baseUrl).origin,
            approvedIndependentTarget: baseUrl,
            allowIndependentChanges: true,
          }),
        ).rejects.toThrow(/approved identities/)
        await expect(
          launchMaterializedNativeQualification({
            ...scope,
            materialized,
            baseUrl,
            approvedFixtureOrigin: new URL(baseUrl).origin,
            approvedIndependentTarget: baseUrl,
            allowIndependentChanges: true,
            sessionIdentities: { ...grant, approvalHash: 'sha256:' + '0'.repeat(64) },
          }),
        ).rejects.toThrow(/approval/)
        expect(owned.hits.loginPosts).toBe(0)
        const result = await launch()
        expect(result.closure.runtimeBrowserCleanup).toBe('CLOSE_ACKNOWLEDGED')
        checkNoSecrets(result.reportText)
        const verdict = parse(result.reportText, result.exitCode)
        expect(
          verdict.cases.map(c => c.status),
          JSON.stringify({
            cases: verdict.cases.map(c => ({
              caseId: c.caseId,
              status: c.status,
              steps: c.steps.map(s => ({ stepId: s.stepId, status: s.status })),
            })),
            fixture: owned.hits,
          }),
        ).toEqual(['passed', 'passed'])
        if (composed) {
          expect(verdict.cases[0].steps.filter(s => s.status === 'skipped')).toHaveLength(2)
          expect(verdict.cases[0].steps.filter(s => s.status === 'skipped').every(s => s.skipReason === 'branch')).toBe(
            true,
          )
          expect(verdict.cases[0].steps.every(s => s.status === 'passed' || s.status === 'skipped')).toBe(true)
          expect(verdict.cases[1].steps.every(s => s.status === 'passed')).toBe(true)
        } else expect(verdict.cases.every(c => c.steps.every(s => s.status === 'passed'))).toBe(true)
        expect(owned.hits).toMatchObject({ loginPosts: 2, anonymous: 1, rejected: 0 })
        expect(owned.hits.roleA).toBeGreaterThanOrEqual(2)
        expect(owned.hits.roleB).toBeGreaterThanOrEqual(2)

        // Export exact retained source and execute through its ordinary native CLI.
        const zip = await exportRetainedNativeArtifact(scope)
        await writeFile(path.join(root, 'retained.zip'), zip)
        const exported = path.join(root, 'exported')
        await mkdir(exported)
        await exec('unzip', ['-q', path.join(root, 'retained.zip'), '-d', exported])
        for (const file of retained.artifact.files) {
          expect(await readFile(path.join(exported, file.path), 'utf8')).toBe(file.source)
          expect(await readFile(path.join(materialized.root, file.path), 'utf8')).toBe(file.source)
          checkNoSecrets(file.source)
        }
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
          cwd: exported,
          env: scopedEnvironment(),
          timeout: 120000,
        })
        owned.reset()
        let portableIdentityEnv = sessionIdentityEnvironment({ ...scope, baseUrl }, manifest, grant)
        if (ciMappingProof) {
          const environment = await prisma.environment.create({
            data: { targetProjectId: projectId, name: 'Owned synthetic CI fixture', baseUrl },
          })
          const target = makeIndependentNativeTargetReview({
            version: 1,
            projectId,
            environmentId: environment.id,
            scopeVersion: environment.scopeVersion,
            baseUrl,
            engine,
            artifactHash: retained.artifactHash,
            allowDataChanges: true,
          })
          const ciScope = { ...scope, baseUrl, targetReviewHash: target.hash }
          const aliases = defaultSessionCiSecretMapping(ciScope, manifest)
          const review = sessionCiSecretReview(ciScope, manifest, aliases)
          const expressions = sessionCiSecretEnvironment(ciScope, manifest, aliases, review.hash)
          checkNoSecrets(JSON.stringify({ review, expressions }))
          // Simulate the owner's CI runner resolving reviewed aliases from a
          // disposable fixture vault. No actual CI secret or account is read.
          const syntheticVault = new Map<string, string>()
          for (const item of aliases.identities) {
            const identity = owned.values.find(v => v.ref === item.ref)!
            syntheticVault.set(item.usernameSecret, identity.username)
            syntheticVault.set(item.passwordSecret, identity.password)
          }
          portableIdentityEnv = Object.fromEntries(
            Object.entries(expressions).map(([key, value]) => {
              if (key.startsWith('APPRAISE_NATIVE_SESSION_APPROVED_')) return [key, value]
              const alias = /^\$\{\{ secrets\.([A-Z_][A-Z0-9_]*) \}\}$/.exec(value)?.[1]
              if (!alias || !syntheticVault.has(alias)) throw Error('Missing synthetic CI alias.')
              return [key, syntheticVault.get(alias)!]
            }),
          )
          expect(portableIdentityEnv).toEqual(sessionIdentityEnvironment({ ...scope, baseUrl }, manifest, grant))
        }
        const portableEnv = {
          ...scopedEnvironment(),
          APPRAISE_BASE_URL: baseUrl,
          APPRAISE_ALLOW_CHANGES: 'true',
          ...portableIdentityEnv,
        }
        const portable = await exec('npm', ['test', '--silent'], {
          cwd: exported,
          env: portableEnv,
          timeout: 240000,
          maxBuffer: 4 * 1024 * 1024,
        }).catch((error: { stdout?: string; stderr?: string; code?: number }) => {
          const raw = String(error.stdout ?? '')
          checkNoSecrets(raw + String(error.stderr ?? ''))
          let summary: unknown
          try {
            const json = JSON.parse(raw)
            summary = {
              cases: json.cases?.map(
                (c: { caseId: string; outcome: string; steps: Array<{ stepId: string; status: string }> }) => ({
                  caseId: c.caseId,
                  outcome: c.outcome,
                  steps: c.steps.map(s => ({ stepId: s.stepId, status: s.status })),
                }),
              ),
              invalid: json.invalid,
              summary: json.summary,
            }
          } catch {
            summary = { noNativeJson: true, stdoutSize: raw.length, stderrSize: String(error.stderr ?? '').length }
          }
          throw Error(
            'Portable native session execution failed: ' +
              JSON.stringify({ summary, fixture: owned.hits, code: error.code }),
          )
        })
        checkNoSecrets(portable.stdout + portable.stderr)
        const portableReport =
          engine === 'playwright'
            ? await readFile(path.join(exported, 'test-results/report.json'), 'utf8')
            : portable.stdout
        checkNoSecrets(portableReport)
        expect(parse(portableReport, 0).cases.map(c => c.status)).toEqual(['passed', 'passed'])
        expect(owned.hits).toMatchObject({ loginPosts: 2, anonymous: 1, rejected: 0 })

        if (ciMappingProof) {
          const runPortable = (env: Record<string, string>) =>
            exec('npm', ['test', '--silent'], {
              cwd: exported,
              env: { ...env, NODE_ENV: 'test' },
              timeout: 240000,
              maxBuffer: 4 * 1024 * 1024,
            })
              .then(r => ({ code: 0, ...r }))
              .catch((error: { code?: number; stdout?: string; stderr?: string }) => ({
                code: error.code,
                stdout: String(error.stdout ?? ''),
                stderr: String(error.stderr ?? ''),
              }))
          // Same reviewed aliases and retained package: only the owned counterexample changes.
          owned.reset()
          owned.change(true)
          const counterexample = await runPortable(portableEnv)
          checkNoSecrets(counterexample.stdout + counterexample.stderr)
          expect(counterexample.code).toBe(1)
          const counterReport =
            engine === 'playwright'
              ? await readFile(path.join(exported, 'test-results/report.json'), 'utf8')
              : counterexample.stdout
          expect(parse(counterReport, 1).cases[0].status).toBe('failed')
          owned.change(false)
          owned.reset()
          const missing: Record<string, string> = { ...portableEnv }
          delete missing.APPRAISE_NATIVE_IDENTITY_ROLE_A_USERNAME
          const denied = await runPortable(missing)
          checkNoSecrets(denied.stdout + denied.stderr)
          expect(denied.code).toBe(1)
          expect(owned.hits).toMatchObject({ loginPosts: 0, roleA: 0, roleB: 0, anonymous: 0, rejected: 0 })
          let unapprovedHits = 0
          const other = createServer((request, response) => {
            unapprovedHits++
            request.resume()
            response.writeHead(403).end()
          })
          try {
            await new Promise<void>(resolve => other.listen(0, '127.0.0.1', resolve))
            const address = other.address()
            if (!address || typeof address === 'string') throw Error('Unapproved synthetic fixture unavailable.')
            const wrongTarget = await runPortable({
              ...portableEnv,
              APPRAISE_BASE_URL: 'http://127.0.0.1:' + address.port + '/',
            })
            checkNoSecrets(wrongTarget.stdout + wrongTarget.stderr)
            expect(wrongTarget.code).toBe(1)
            expect(unapprovedHits).toBe(0)
            expect(owned.hits).toMatchObject({ loginPosts: 0, roleA: 0, roleB: 0, anonymous: 0, rejected: 0 })
          } finally {
            other.closeAllConnections()
            if (other.listening) await new Promise<void>(resolve => other.close(() => resolve()))
          }
          for (const file of retained.artifact.files)
            expect(await readFile(path.join(exported, file.path), 'utf8')).toBe(file.source)
        }

        // Mutate only the fixture outcome; the same retained source identifies a real assertion mismatch.
        owned.reset()
        owned.change(true)
        const changed = await launch()
        const changedVerdict = parse(changed.reportText, changed.exitCode)
        expect(changedVerdict.cases[0].status).toBe('failed')
        const firstMismatch = cases[0].flow?.steps.find(s => s.templateStepId === 'check-primary')?.stepId ?? 'check-a'
        const blocked = cases[0].flow?.steps.find(s => s.templateStepId === 'switch-current-bob')?.stepId ?? 'open-b'
        expect(changedVerdict.cases[0].steps.find(s => s.stepId === firstMismatch)?.status).toBe('failed')
        expect(changedVerdict.cases[0].steps.find(s => s.stepId === blocked)?.status).toBe('skipped')
        if (composed) {
          const cleanup = new Set(cases[0].flow!.steps.filter(s => s.phase === 'teardown').map(s => s.stepId))
          expect(changedVerdict.cases[0].steps.filter(s => cleanup.has(s.stepId)).map(s => s.status)).toEqual([
            'passed',
            'passed',
            'passed',
          ])
        }
        expect(changed.closure.runtimeBrowserCleanup).toBe('CLOSE_ACKNOWLEDGED')
        checkNoSecrets(changed.reportText)
        owned.change(false)
        owned.reset()
        owned.overrideForm(true)
        const refused = await launch()
        expect(refused.exitCode).toBe(1)
        expect(parse(refused.reportText, refused.exitCode).cases[0].status).toBe('error')
        expect(owned.hits.loginPosts).toBe(0)
        expect(owned.hits.rejected).toBe(0)
        checkNoSecrets(refused.reportText)
        owned.overrideForm(false)
        owned.reset()

        // Actual managed cancellation while one authenticated resource is held in native navigation.
        const cancelledPlan = nativeSessionTestPlan()
        cancelledPlan.cases.splice(1)
        cancelledPlan.cases[0].sessions = cancelledPlan.cases[0].sessions.slice(0, 1)
        cancelledPlan.cases[0].steps = cancelledPlan.cases[0].steps.slice(0, 3)
        cancelledPlan.cases[0].steps.push({
          stepId: 'held-navigation',
          operationId: 'browser.navigation.goto',
          version: '1',
          inputs: { url: '/hold' },
          action: { id: 'browser.navigation.goto', version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
        })
        const cancelled = await prepareReviewedEngineSource({ repository, projectId, engine, plan: cancelledPlan })
        const cancelScope = { ...scope, artifactHash: cancelled.artifactHash }
        const cancelManifest = readSessionManifest(cancelled.artifact.files)!
        const cancelGrant = {
          approvalHash: sessionIdentityApproval({ ...cancelScope, baseUrl }, cancelManifest).hash,
          values: owned.values.slice(0, 1),
        }
        const cancelMaterialized = await materializeRetainedNativeArtifact({
          ...cancelScope,
          managedRoot: path.join(root, 'cancel'),
        })
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
          cwd: cancelMaterialized.root,
          env: scopedEnvironment(),
          timeout: 120000,
        })
        const sawHold = owned.hold()
        let requestStop: (() => Promise<void>) | undefined
        const running = launchMaterializedNativeQualification({
          ...cancelScope,
          materialized: cancelMaterialized,
          baseUrl,
          approvedFixtureOrigin: new URL(baseUrl).origin,
          approvedIndependentTarget: baseUrl,
          allowIndependentChanges: true,
          sessionIdentities: cancelGrant,
          timeoutMs: 240000,
          onControl: async control => {
            requestStop = control.requestCancellation
          },
        })
        void running.catch(() => undefined)
        await Promise.race([
          sawHold,
          running.then(() => {
            throw Error('Held route never reached')
          }),
          new Promise<never>((_, reject) => {
            const timer = setTimeout(() => reject(Error('Held route not reached')), 60000)
            timer.unref()
          }),
        ])
        expect(requestStop).toBeDefined()
        await requestStop!()
        const terminal = await running.catch(error => error)
        expect(terminal).toBeInstanceOf(NativeQualificationCancelled)
        expect(terminal.closure?.runtimeBrowserCleanup).toBe('CLOSE_ACKNOWLEDGED')
      } finally {
        owned.server.closeAllConnections()
        if (owned.server.listening) await new Promise<void>(resolve => owned.server.close(() => resolve()))
        await prisma.$disconnect()
        await rm(root, { recursive: true, force: true })
      }
    },
    900000,
  )
