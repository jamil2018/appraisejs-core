import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { seleniumSessionReporterSource } from './selenium-session-resources'
import { parseSeleniumNativeResult } from './selenium-result'
import { createServer, request as httpRequest } from 'node:http'
import { createRequire } from 'node:module'
import { nativeSessionRuntimeSource } from './native-session-runtime'
import { describe, expect, it } from 'vitest'
import { preparePlaywrightArtifact } from './playwright'
import { prepareSeleniumArtifact } from './selenium'
import { readNativeArtifact, sealNativeArtifact, nativeArtifactJson, type NativeEngine } from './artifact'
import { nativeSessionTestPlan } from './native-session-test-plans'
import {
  readSessionManifest,
  sessionIdentityApproval,
  sessionIdentityEnvironment,
} from './native-session-artifact-support'
import { validateNativeSessionCases } from './native-session-contract'
const plan = nativeSessionTestPlan()
const prepare = (engine: NativeEngine, value = plan) =>
  engine === 'playwright' ? preparePlaywrightArtifact(value) : prepareSeleniumArtifact(value)

describe('Reviewed exact native browser session resources', () => {
  it.each(['playwright', 'selenium'] as const)(
    'prepares and seals actual %s direct functions, manifest and one suite without values',
    async engine => {
      const generated = prepare(engine)
      const sealed = sealNativeArtifact({ projectId: 'reviewed-project', engine, plan, generated })
      const retained = readNativeArtifact({
        projectId: 'reviewed-project',
        engine,
        artifactHash: sealed.artifactHash,
        artifactJson: nativeArtifactJson(sealed),
      })
      expect(retained.artifact.files).toEqual(sealed.artifact.files)
      const spec = generated.files.filter(f => f.path.startsWith('tests/'))
      expect(spec).toHaveLength(1)
      for (const direct of ['sessions.open(', 'sessions.authenticate(', 'sessions.switch(', 'sessions.close('])
        expect(spec[0].source).toContain(direct)
      const manifest = readSessionManifest(generated.files)!
      expect(manifest.identityRefs).toEqual(['ROLE_A', 'ROLE_B'])
      expect(generated.stepMappings).toHaveLength(plan.cases.reduce((sum, c) => sum + c.steps.length, 0))
      expect(generated.stepMappings.map(x => x.stepId)).toEqual(plan.cases.flatMap(c => c.steps.map(s => s.stepId)))
      const scope = {
        projectId: 'reviewed-project',
        artifactHash: sealed.artifactHash,
        baseUrl: 'http://127.0.0.1:8080',
      }
      const grant = {
        approvalHash: sessionIdentityApproval(scope, manifest).hash,
        values: [
          { ref: 'ROLE_A', username: 'test-only-user-a', password: 'test-only-password-a' },
          { ref: 'ROLE_B', username: 'test-only-user-b', password: 'test-only-password-b' },
        ],
      }
      expect(sessionIdentityEnvironment(scope, manifest, grant)).toMatchObject({
        APPRAISE_NATIVE_SESSION_APPROVED_REFS: '["ROLE_A","ROLE_B"]',
      })
      expect(JSON.stringify(generated.files)).not.toContain('test-only')
      expect(() => sessionIdentityEnvironment({ ...scope, baseUrl: 'http://127.0.0.1:8081' }, manifest, grant)).toThrow(
        /approval/,
      )
      expect(() => sessionIdentityEnvironment(scope, manifest, { ...grant, values: grant.values.slice(0, 1) })).toThrow(
        /approval/,
      )
      expect(() =>
        sessionIdentityEnvironment(scope, manifest, {
          ...grant,
          values: [{ ...grant.values[0], ref: 'OTHER' }, grant.values[1]],
        }),
      ).toThrow(/approval/)
      const root = await mkdtemp(path.join(tmpdir(), 'session-resource-syntax-'))
      try {
        for (const f of generated.files.filter(f => f.path.endsWith('.cjs'))) {
          const file = path.join(root, f.path)
          await mkdir(path.dirname(file), { recursive: true })
          await writeFile(file, f.source)
          execFileSync(process.execPath, ['--check', file])
        }
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    },
    30000,
  )
  it('rejects use before opening, role substitution, conflicting contracts, unsupported capture and managed plans', () => {
    const invalid = (edit: (value: ReturnType<typeof nativeSessionTestPlan>) => void) => {
      const value = structuredClone(plan)
      edit(value)
      expect(() => validateNativeSessionCases(value.cases)).toThrow()
    }
    invalid(p => {
      p.cases[0].steps.shift()
    })
    invalid(p => {
      p.cases[0].steps[1].inputs = { session: 'bob' }
    })
    invalid(p => {
      p.cases[1].sessions[0] = {
        ...p.cases[1].sessions[0],
        identity: { ...p.cases[1].sessions[0].identity!, submitPath: '/another' },
      }
    })
    invalid(p => {
      p.cases[0].steps[2].operationId = 'browser.data.diagnostics.capture.page.screenshot'
    })
    expect(() => prepareSeleniumArtifact({ ...plan, permissionMode: 'per-request-v1' })).toThrow(/managed/)
    expect(() => preparePlaywrightArtifact({ ...plan, changesData: false })).toThrow(/explicit data-change/)
    const generated = prepare('playwright')
    expect(() =>
      sealNativeArtifact({
        projectId: 'reviewed-project',
        engine: 'playwright',
        plan,
        generated: { ...generated, files: generated.files.filter(f => f.path !== 'native-session-manifest.json') },
      }),
    ).toThrow(/session resource scope/)
  })
})

it('terminates incidental favicon reads during credential typing without forwarding and refuses other unreviewed requests', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'native-session-proxy-'))
  const file = path.join(root, 'runtime.cjs')
  await writeFile(file, nativeSessionRuntimeSource)
  const custody = createRequire(import.meta.url)(file)
  let forwarded = 0
  const server = createServer((req, res) => {
    forwarded++
    req.resume()
    req.on('end', () => res.writeHead(303, { location: '/account' }).end())
  })
  let proxy: Awaited<ReturnType<typeof custody.createSessionProxy>> | undefined
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Fixture unavailable')
    const target = new URL('http://127.0.0.1:' + address.port + '/')
    const contract = plan.cases[0].sessions[0].identity!
    const values = { username: 'synthetic-user', password: 'synthetic-password' }
    const send = (endpoint: string, method = 'GET', payload?: string) =>
      new Promise<number>((resolve, reject) => {
        const call = httpRequest(proxy!.url, {
          method,
          path: new URL(endpoint, target).href,
          headers: payload
            ? { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(payload) }
            : { 'x-should-never-forward': values.password },
        }, response => {
          response.resume()
          response.on('end', () => resolve(response.statusCode!))
        })
        call.on('error', reject)
        call.end(payload)
      })
    const payload = new URLSearchParams({ username: values.username, password: values.password }).toString()
    proxy = await custody.createSessionProxy(target)
    proxy.arm(contract, values)
    expect(await send('/favicon.ico')).toBe(204)
    expect(forwarded).toBe(0)
    expect(await send('/signin', 'POST', payload)).toBe(303)
    proxy.assertLogin()
    proxy.check()
    expect(forwarded).toBe(1)
    await proxy.close()
    proxy = await custody.createSessionProxy(target)
    proxy.arm(contract, values)
    expect(await send('/favicon.ico?unexpected=1')).toBe(403)
    expect(await send('/signin', 'POST', payload)).toBe(403)
    expect(() => proxy!.check()).toThrow()
    expect(forwarded).toBe(1)
  } finally {
    if (proxy) await proxy.close()
    server.closeAllConnections()
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  }
}, 30000)

it('agrees native terminal errors with later step diagnostics without forwarding arbitrary failure text', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'native-session-reporter-'))
  try {
    await writeFile(path.join(dir, 'reporter.cjs'), seleniumSessionReporterSource)
    await writeFile(path.join(dir, 'tests.cjs'), `const {test}=require('node:test')
const emit=(t,caseId)=>t.diagnostic('APPRAISE_SELENIUM_STEP '+JSON.stringify({caseId,stepId:'assertion',status:'failed',durationMs:5}))
test('assertion-case: deliberate mismatch',t=>{emit(t,'assertion-case');throw Error('Step assertion failed: Native session resource execution failed.')})
test('cleanup-case: native infrastructure error',t=>{emit(t,'cleanup-case');throw Error('synthetic-private-driver-detail')})
`)
    const result = spawnSync(process.execPath, ['--test', '--test-reporter=./reporter.cjs', 'tests.cjs'], {cwd:dir,encoding:'utf8'})
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain('synthetic-private-driver-detail')
    const parsed = parseSeleniumNativeResult({reportText:result.stdout,exitCode:result.status,expectedCases:[
      {caseId:'assertion-case',stepIds:['assertion']},{caseId:'cleanup-case',stepIds:['assertion']},
    ]})
    expect(parsed.cases.map(row=>row.status)).toEqual(['failed','error'])
  } finally { await rm(dir,{recursive:true,force:true}) }
}, 30000)
