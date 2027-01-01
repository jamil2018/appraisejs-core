import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import { nativeSessionTestPlan } from './native-session-test-plans'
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
import type { NativeEngine } from './artifact'

const exec = promisify(execFile)
const enabled = process.env.APPRAISE_NATIVE_SESSION_BROWSER_PROOF === '1'
const selected = process.env.APPRAISE_NATIVE_SESSION_ENGINE as NativeEngine | undefined
const engineList: NativeEngine[] = selected ? [selected] : ['playwright', 'selenium']
const scopedEnvironment = () =>
  Object.fromEntries(
    ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'PLAYWRIGHT_BROWSERS_PATH', 'CHROME_BIN', 'CHROMEDRIVER_PATH'].flatMap(
      k => (process.env[k] ? [[k, process.env[k]]] : []),
    ),
  )

function fixture() {
  const values = [
    { ref: 'ROLE_A', username: 'user-a-' + randomUUID(), password: 'password-a-' + randomUUID() },
    { ref: 'ROLE_B', username: 'user-b-' + randomUUID(), password: 'password-b-' + randomUUID() },
  ]
  const cookies = new Map<string, string>()
  const hits = { loginPosts: 0, roleA: 0, roleB: 0, anonymous: 0, rejected: 0 }
  let override = false,
    changed = false,
    held = false
  let holdResolve: () => void = () => {}
  let holdSeen = new Promise<void>(resolve => {
    holdResolve = resolve
  })
  const server = createServer((request, response) => {
    request.on('error', () => response.destroy())
    response.on('error', () => {})
    const role = cookies.get(
      String(request.headers.cookie ?? '')
        .split(';')
        .map(x => x.trim())
        .find(x => x.startsWith('fixtureAuth='))
        ?.slice('fixtureAuth='.length) ?? '',
    )
    const url = new URL(request.url ?? '/', 'http://fixture.invalid')
    if (url.pathname === '/login' && request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
      response.end(
        '<!doctype html><title>Fixture login</title><form method="POST" action="/signin"><input id="username" name="username" autocomplete="username" type="text"><input id="password" name="password" type="password"><button id="submit" type="submit"' +
          (override ? ' formaction="/unreviewed"' : '') +
          '>Sign in</button></form>',
      )
      return
    }
    if (url.pathname === '/signin' && request.method === 'POST') {
      hits.loginPosts++
      let encoded = ''
      request.on('data', piece => {
        encoded += piece
        if (encoded.length > 32768) request.destroy()
      })
      request.on('end', () => {
        const body = new URLSearchParams(encoded)
        const index = values.findIndex(v => v.username === body.get('username') && v.password === body.get('password'))
        if (index < 0 || [...body.keys()].length !== 2) {
          hits.rejected++
          response.writeHead(401).end()
          return
        }
        const token = randomUUID()
        cookies.set(token, index === 0 ? 'Role A' : 'Role B')
        response
          .writeHead(303, {
            Location: '/account',
            'Set-Cookie': 'fixtureAuth=' + token + '; Path=/; HttpOnly; SameSite=Lax',
            'Cache-Control': 'no-store',
          })
          .end()
      })
      return
    }
    if (url.pathname === '/account' && request.method === 'GET') {
      if (role === 'Role A') hits.roleA++
      else if (role === 'Role B') hits.roleB++
      else hits.anonymous++
      response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
      response.end(
        '<!doctype html><title>Account</title><h1 id="role">' +
          (role ? (changed && role === 'Role A' ? 'Changed role' : role) : 'Anonymous') +
          '</h1>',
      )
      return
    }
    if (url.pathname === '/hold' && request.method === 'GET' && held) {
      holdResolve()
      return
    }
    if (url.pathname === '/' && request.method === 'GET') {
      response
        .writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
        .end('<!doctype html><title>Fixture home</title><a href="/login">Login</a>')
      return
    }
    if (url.pathname === '/favicon.ico') {
      response.writeHead(404).end()
      return
    }
    hits.rejected++
    response.writeHead(404).end()
  })
  return {
    server,
    values,
    hits,
    reset() {
      for (const key of Object.keys(hits) as (keyof typeof hits)[]) hits[key] = 0
      cookies.clear()
    },
    change(failure: boolean) {
      changed = failure
    },
    overrideForm(value: boolean) {
      override = value
    },
    hold() {
      held = true
      holdSeen = new Promise<void>(resolve => {
        holdResolve = resolve
      })
      return holdSeen
    },
  }
}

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
      const owned = fixture()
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
        const plan = nativeSessionTestPlan()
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
        const cases = plan.cases.map(c => ({ caseId: c.caseId, stepIds: c.steps.map(s => s.stepId) }))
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
        expect(verdict.cases.map(c => c.status)).toEqual(['passed', 'passed'])
        expect(verdict.cases.every(c => c.steps.every(s => s.status === 'passed'))).toBe(true)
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
        const portableEnv = {
          ...scopedEnvironment(),
          APPRAISE_BASE_URL: baseUrl,
          APPRAISE_ALLOW_CHANGES: 'true',
          ...sessionIdentityEnvironment({ ...scope, baseUrl }, manifest, grant),
        }
        const portable = await exec('npm', ['test', '--silent'], {
          cwd: exported,
          env: portableEnv,
          timeout: 240000,
          maxBuffer: 4 * 1024 * 1024,
        })
        checkNoSecrets(portable.stdout + portable.stderr)
        const portableReport =
          engine === 'playwright'
            ? await readFile(path.join(exported, 'test-results/report.json'), 'utf8')
            : portable.stdout
        checkNoSecrets(portableReport)
        expect(parse(portableReport, 0).cases.map(c => c.status)).toEqual(['passed', 'passed'])
        expect(owned.hits).toMatchObject({ loginPosts: 2, anonymous: 1, rejected: 0 })

        // Mutate only the fixture outcome; the same retained source identifies a real assertion mismatch.
        owned.reset()
        owned.change(true)
        const changed = await launch()
        const changedVerdict = parse(changed.reportText, changed.exitCode)
        expect(changedVerdict.cases[0].status).toBe('failed')
        expect(changedVerdict.cases[0].steps.find(s => s.stepId === 'check-a')?.status).toBe('failed')
        expect(changedVerdict.cases[0].steps.find(s => s.stepId === 'open-b')?.status).toBe('skipped')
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
