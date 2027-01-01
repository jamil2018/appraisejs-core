import { nativeApiClientCiReferenceReview, nativeApiClientCiEnvironment } from './native-api-client-ci'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import { prepareSeleniumArtifact } from './selenium'
import { parsePlaywrightNativeResult } from './playwright-result'
import { parseSeleniumNativeResult } from './selenium-result'
import {
  apiClientIdentityEnvironment,
  apiClientIdentityApproval,
  readNativeApiClientManifest,
  type NativeApiClientGrant,
  type NativeApiClientResource,
} from './native-api-client-contract'
const exec = promisify(execFile)
const token = 'synthetic-opaque-token-A42',
  username = 'review-user-abc',
  password = 'fixture-private-password-xyz',
  basic = Buffer.from(username + ':' + password).toString('base64')
const clients: NativeApiClientResource[] = [
  {
    name: 'bearerClient',
    identity: { ref: 'BEARER_TEST', kind: 'bearer' },
    requests: [
      { method: 'GET', path: '/api/bearer', queryJson: '{"unit":1}' },
      { method: 'GET', path: '/api/redirect', queryJson: '{}' },
    ],
  },
  {
    name: 'basicClient',
    identity: { ref: 'BASIC_TEST', kind: 'basic' },
    requests: [{ method: 'POST', path: '/api/basic', queryJson: '{}' }],
  },
]
const values: NativeApiClientGrant['values'] = [
  { ref: 'BEARER_TEST', kind: 'bearer', token },
  { ref: 'BASIC_TEST', kind: 'basic', username, password },
]
type Action = [string, PlaywrightArtifactStep['inputs']]
const actions: Action[] = [
  [
    'api.request.get',
    { path: '/api/bearer', queryJson: '{"unit":1}', clientRef: 'bearerClient', responseName: 'bearerResult' },
  ],
  ['api.response.assert.status', { responseName: 'bearerResult', expected: 200 }],
  [
    'api.response.assert.json.equals',
    { responseName: 'bearerResult', pointer: '/outcome', expectedJson: '"accepted"' },
  ],
  [
    'api.request.post',
    { path: '/api/basic', clientRef: 'basicClient', responseName: 'basicResult', bodyJson: '{"amount":1}' },
  ],
  ['api.response.assert.status', { responseName: 'basicResult', expected: 201 }],
  ['api.request.get', { path: '/api/redirect', clientRef: 'bearerClient', responseName: 'redirectResult' }],
  ['api.response.assert.status', { responseName: 'redirectResult', expected: 302 }],
]
const c = {
  caseId: 'review-auth-api',
  scenarioRevisionId: 'revision-auth',
  title: 'Owned credential API',
  apiClients: clients,
  steps: actions.map(([operationId, inputs], index) => ({
    operationId,
    inputs,
    version: '1' as const,
    stepId: 'auth-' + index,
    action: {
      id: operationId,
      version: '1',
      definitionHash: 'sha256:' + createHash('sha256').update(operationId).digest('hex'),
    },
  })),
}
for (const engine of ['playwright', 'selenium'] as const) {
  const enabled =
    engine === 'playwright'
      ? process.env.APPRAISE_NATIVE_PLAYWRIGHT_BROWSER_PROOF === '1'
      : !!process.env.CHROME_BIN && !!process.env.CHROMEDRIVER_PATH
  it.skipIf(!enabled)(
    `executes exact private Bearer and Basic requests through ${engine} without reporting credentials`,
    async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'appraise-api-auth-'))
      let echo = false,
        changed = false,
        forbidden = 0
      const hits: string[] = []
      const other = createServer((_req, res) => {
        forbidden++
        res.writeHead(200).end()
      })
      const server = createServer(async (req, res) => {
        const url = new URL(req.url ?? '/', 'http://fixture.test')
        const auth = req.headers.authorization ?? ''
        const initialCookie = req.headers.cookie
        let status = 404
        let body: unknown = {}
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'Set-Cookie': 'ambient=ignored; Path=/',
        }
        if (initialCookie) {
          forbidden++
          res.writeHead(400).end()
          return
        }
        if (
          url.pathname === '/api/bearer' &&
          req.method === 'GET' &&
          url.searchParams.get('unit') === '1' &&
          auth === 'Bearer ' + token
        ) {
          hits.push('bearer')
          status = 200
          body = echo ? { outcome: token } : { outcome: changed ? 'changed' : 'accepted' }
        }
        if (url.pathname === '/api/basic' && req.method === 'POST' && auth === 'Basic ' + basic) {
          const chunks = []
          for await (const chunk of req) chunks.push(Buffer.from(chunk))
          if (Buffer.concat(chunks).toString() === '{"amount":1}') {
            hits.push('basic')
            status = 201
            body = { outcome: 'accepted' }
          }
        }
        if (url.pathname === '/api/redirect' && req.method === 'GET' && auth === 'Bearer ' + token) {
          const address = other.address()
          if (!address || typeof address === 'string') throw Error('Missing redirect fixture')
          hits.push('redirect')
          status = 302
          headers.Location = 'http://127.0.0.1:' + address.port + '/never'
          body = {}
        }
        res.writeHead(status, headers).end(JSON.stringify(body))
      })
      try {
        for (const s of [server, other])
          await new Promise<void>((resolve, reject) => {
            s.once('error', reject)
            s.listen(0, '127.0.0.1', resolve)
          })
        const address = server.address()
        if (!address || typeof address === 'string') throw Error('Missing owned address')
        const baseUrl = 'http://127.0.0.1:' + address.port + '/'
        const artifact =
          engine === 'playwright'
            ? preparePlaywrightArtifact({ cases: [c], changesData: true })
            : prepareSeleniumArtifact({ cases: [c], changesData: true })
        const manifest = readNativeApiClientManifest(artifact.files)!
        const scope = {
          projectId: 'owned',
          artifactHash: 'sha256:' + createHash('sha256').update(JSON.stringify(artifact.files)).digest('hex'),
          baseUrl,
        }
        const envs = apiClientIdentityEnvironment(scope, manifest, {
          approvalHash: apiClientIdentityApproval(scope, manifest).hash,
          values,
        })
        const ciScope = {
          ...scope,
          targetReviewHash:
            'sha256:' +
            createHash('sha256')
              .update('owned-target-review:' + baseUrl)
              .digest('hex'),
        }
        const ciReview = nativeApiClientCiReferenceReview(ciScope, manifest)
        const mapped = nativeApiClientCiEnvironment(ciScope, manifest, ciReview.hash)
        // Simulate CI using only synthetic values indexed by the literal aliases. Do not create or read real CI secrets.
        const fixtureSecrets = Object.fromEntries(
          mapped.secretReferences.map(r => [
            r.githubSecret,
            r.field === 'token' ? token : r.field === 'username' ? username : password,
          ]),
        )
        const mappedEnv = {
          ...mapped.publicEnv,
          ...Object.fromEntries(mapped.secretReferences.map(r => [r.envName, fixtureSecrets[r.githubSecret]])),
        }
        expect(mappedEnv).toEqual(envs)
        const privateTexts = [token, username, password, basic]
        const noSecret = (text: string) => {
          for (const secret of privateTexts) expect(text.includes(secret)).toBe(false)
        }
        noSecret(JSON.stringify(ciReview))
        noSecret(mapped.yamlEnvLines.join('\n'))
        for (const file of artifact.files) {
          noSecret(file.source)
          const out = path.join(root, file.path)
          await mkdir(path.dirname(out), { recursive: true })
          await writeFile(out, file.source)
        }
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
          cwd: root,
          timeout: 90000,
          maxBuffer: 5 * 1024 * 1024,
        })
        const run = async (
          overrides: Record<string, string | undefined> = {},
          credentials: Record<string, string> = envs,
        ) => {
          const env = {
            ...Object.fromEntries(
              [
                'PATH',
                'HOME',
                'TMPDIR',
                'TMP',
                'TEMP',
                'LANG',
                'LC_ALL',
                'CHROME_BIN',
                'CHROMEDRIVER_PATH',
                'PLAYWRIGHT_BROWSERS_PATH',
                'SystemRoot',
                'SYSTEMROOT',
                'WINDIR',
                'USERPROFILE',
                'APPDATA',
                'LOCALAPPDATA',
              ].flatMap(key => (process.env[key] === undefined ? [] : [[key, process.env[key]!]])),
            ),
            ...credentials,
            APPRAISE_BASE_URL: baseUrl,
            APPRAISE_ALLOW_CHANGES: 'true',
            ...overrides,
            NODE_ENV: 'test' as const,
          }
          const argv =
            engine === 'playwright'
              ? [path.join(root, 'node_modules/@playwright/test/cli.js'), 'test']
              : artifact.entrypoint.slice(1)
          const result = await exec(process.execPath, argv, {
            cwd: root,
            env,
            timeout: 120000,
            maxBuffer: 8 * 1024 * 1024,
          }).then(
            value => ({ code: 0, ...value }),
            error => ({ code: error.code, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') }),
          )
          noSecret(result.stdout)
          noSecret(result.stderr)
          return result
        }
        const proxyAddress = other.address()
        if (!proxyAddress || typeof proxyAddress === 'string') throw Error('Missing owned proxy-refusal fixture')
        const unauthorizedProxy = 'http://127.0.0.1:' + proxyAddress.port
        for (const override of [
          { APPRAISE_ALLOW_CHANGES: 'false' },
          { APPRAISE_NATIVE_API_CLIENT_APPROVED_REFS: '[]' },
          { APPRAISE_NATIVE_API_CLIENT_BEARER_TEST_TOKEN: '' },
          { APPRAISE_NATIVE_API_CLIENT_EXTRA_TOKEN: 'unexpected-token' },
          { APPRAISE_NATIVE_API_CLIENT_APPROVED_ORIGIN: 'http://127.0.0.1:1' },
          { HTTP_PROXY: unauthorizedProxy },
          { HTTPS_PROXY: unauthorizedProxy },
          { ALL_PROXY: unauthorizedProxy },
          { http_proxy: unauthorizedProxy },
          { NODE_USE_ENV_PROXY: '1' },
          { APPRAISE_NATIVE_SESSION_APPROVED_REFS: '[]' },
          { APPRAISE_NATIVE_IDENTITY_OTHER_PASSWORD: 'fixture-other-secret' },
        ]) {
          expect((await run(override)).code).toBe(1)
          expect(hits).toEqual([])
          expect(forbidden).toBe(0)
        }
        const report = async (result: Awaited<ReturnType<typeof run>>) => {
          const reportText =
            engine === 'playwright'
              ? await readFile(path.join(root, 'test-results/report.json'), 'utf8')
              : result.stdout
          noSecret(reportText)
          const expectedCases = [{ caseId: c.caseId, stepIds: c.steps.map(s => s.stepId) }]
          return engine === 'playwright'
            ? parsePlaywrightNativeResult({ reportText, exitCode: result.code, expectedCases })
            : parseSeleniumNativeResult({ reportText, exitCode: result.code, expectedCases })
        }
        const correct = await run()
        expect(correct.code, 'Protected request did not pass.').toBe(0)
        expect((await report(correct)).cases[0].status).toBe('passed')
        expect(hits.splice(0)).toEqual(['bearer', 'basic', 'redirect'])
        expect(forbidden).toBe(0)
        const ciCorrect = await run({}, mappedEnv)
        expect(ciCorrect.code).toBe(0)
        expect((await report(ciCorrect)).cases[0].status).toBe('passed')
        expect(hits.splice(0)).toEqual(['bearer', 'basic', 'redirect'])
        expect(forbidden).toBe(0)
        for (const override of [
          { APPRAISE_NATIVE_API_CLIENT_BEARER_TEST_TOKEN: '' },
          { APPRAISE_BASE_URL: unauthorizedProxy + '/' },
          { APPRAISE_ALLOW_CHANGES: 'false' },
        ]) {
          expect((await run(override, mappedEnv)).code).toBe(1)
          expect(hits).toEqual([])
          expect(forbidden).toBe(0)
        }
        changed = true
        const changedResult = await run({}, mappedEnv)
        expect(changedResult.code).toBe(1)
        expect((await report(changedResult)).cases[0].status).toBe('failed')
        expect(hits.splice(0)).toEqual(['bearer'])
        expect(forbidden).toBe(0)
        changed = false
        echo = true
        const rejected = await run()
        expect(rejected.code).toBe(1)
        expect((await report(rejected)).cases[0].status).not.toBe('passed')
        expect(hits).toEqual(['bearer'])
        expect(forbidden).toBe(0)
        for (const file of artifact.files) expect(await readFile(path.join(root, file.path), 'utf8')).toBe(file.source)
      } finally {
        for (const s of [server, other]) {
          s.closeAllConnections()
          await new Promise<void>(resolve => s.close(() => resolve()))
        }
        await rm(root, { recursive: true, force: true })
      }
    },
    240000,
  )
}
