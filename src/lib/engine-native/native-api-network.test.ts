import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import {
  nativeApiNetworkActions,
  nativeApiNetworkCatalogDescriptors,
  validateNativeApiNetworkInputs,
} from './native-api-network-contracts'
import { nativeApiNetworkImplementationMaterial } from './native-api-network-implementation'
import { preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import { prepareSeleniumArtifact } from './selenium'
const exec = promisify(execFile)
type Action = [string, PlaywrightArtifactStep['inputs']]
export function apiScenario(caseId: string, actions: Action[]) {
  return {
    caseId,
    scenarioRevisionId: 'rev-api',
    title: 'Owned native API',
    steps: actions.map(([operationId, inputs], index) => ({
      operationId,
      inputs,
      version: '1' as const,
      stepId: 'api-step-' + index,
      action: {
        id: operationId,
        version: '1',
        definitionHash: 'sha256:' + createHash('sha256').update(operationId).digest('hex'),
      },
    })),
  }
}
const get: Action = ['api.request.get', { path: '/api/items', responseName: 'item' }]
const post: Action = [
  'api.request.post',
  { path: '/api/items', responseName: 'created', bodyJson: '{"item":"fixture"}' },
]
const assertStatus: Action = ['api.response.assert.status', { responseName: 'item', expected: 200 }]
const mock: Action = [
  'browser.network.mock.json',
  { mockName: 'm', method: 'GET', path: '/api/mock', status: 200, hits: 1, bodyJson: '{"label":"mock"}' },
]
it('maps all advanced ids to exact strict native contracts without disturbing stock identities', () => {
  expect(nativeApiNetworkCatalogDescriptors).toHaveLength(15)
  expect(new Set(nativeApiNetworkActions.map(a => a.id)).size).toBe(15)
  for (const action of nativeApiNetworkCatalogDescriptors) {
    expect(action.title).toBeTruthy()
    expect(action.inputs.length).toBeGreaterThan(0)
    expect(action.engines).toEqual(['playwright', 'selenium'])
    expect(() => validateNativeApiNetworkInputs(action.id, action.exampleInputs)).not.toThrow()
    const material = nativeApiNetworkImplementationMaterial(action.id)
    expect(material.playwright.body).toBeTruthy()
    expect(material.selenium.source).toContain('function ' + material.selenium.functionName + '(')
    expect(material.playwright.lock.packages[''].dependencies['@playwright/test']).toBe('1.61.1')
    expect(material.selenium.lock.packages[''].devDependencies['selenium-webdriver']).toBe('4.55.0')
  }
  expect(validateNativeApiNetworkInputs(get[0], get[1])).toEqual({
    ...get[1],
    queryJson: '{}',
    headersJson: '{}',
    clientRef: '',
  })
  for (const inputs of [
    { ...get[1], path: 'https://unreviewed.invalid/api' },
    { ...get[1], path: '//unreviewed.invalid/api' },
    { ...get[1], path: '/a/../b' },
    { ...get[1], path: '/a%2fb' },
    { ...get[1], path: '/a?secret=demo' },
    { ...get[1], queryJson: 'not json' },
    { ...get[1], queryJson: '{"token":"synthetic"}' },
    { ...get[1], headersJson: '{"authorization":"dummy"}' },
    { ...get[1], headersJson: '{"cookie":"dummy"}' },
    { ...get[1], headersJson: '{"host":"unreviewed.invalid"}' },
    { ...get[1], headersJson: '{"x-test-api-key":"synthetic"}' },
    { ...get[1], responseName: 'sessionToken' },
  ])
    expect(() => validateNativeApiNetworkInputs(get[0], inputs)).toThrow()
  expect(() => validateNativeApiNetworkInputs(post[0], { ...post[1], bodyJson: '{"password":"dummy"}' })).toThrow()
  expect(() => validateNativeApiNetworkInputs(mock[0], { ...mock[1], status: 302 })).toThrow()
  expect(() => validateNativeApiNetworkInputs(mock[0], { ...mock[1], hits: 0 })).toThrow()
  expect(() => validateNativeApiNetworkInputs(mock[0], { ...mock[1], delayMs: 2001 })).toThrow()
  expect(validateNativeApiNetworkInputs(mock[0], mock[1])).toMatchObject({ delayMs: 0 })
  expect(() =>
    validateNativeApiNetworkInputs('api.response.extract.json', {
      responseName: 'item',
      outputName: 'x',
      pointer: '/secret',
      outputType: 'string',
    }),
  ).toThrow()
})
it('emits ordinary directly callable engine code and rejects advanced managed/credential source before execution', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'appraise-api-prep-'))
  try {
    const main = apiScenario('main', [
      get,
      assertStatus,
      ['browser.navigation.goto', { url: '/ui' }],
      post,
      mock,
      ['browser.network.mock.remove', { mockName: 'm' }],
    ])
    for (const [engine, prepare] of [
      ['playwright', preparePlaywrightArtifact],
      ['selenium', prepareSeleniumArtifact],
    ] as const) {
      const artifact = prepare({ cases: [main], changesData: true })
      expect(artifact.stepMappings).toHaveLength(main.steps.length)
      const source = artifact.files.find(f => f.path.startsWith('tests/'))!.source
      expect(source).toContain('actions.apiGet(')
      expect(source).toContain('actions.apiPost(')
      expect(source).toContain('actions.browserMockJson(')
      expect(source).not.toMatch(/cucumber|executeBrowserOperation|compileNative/)
      expect(source).toContain('APPRAISE_ALLOW_CHANGES')
      const actions = artifact.files.find(f => f.path === 'actions.cjs')!.source
      expect(actions).toContain(engine === 'playwright' ? 'request.newContext' : 'nativeApiHttp')
      expect(actions).toContain(engine === 'playwright' ? 'page.route(predicate,handler)' : 'domain.provideResponse')
      for (const f of artifact.files.filter(f => f.path.endsWith('.cjs'))) {
        const out = path.join(root, engine, f.path)
        await mkdir(path.dirname(out), { recursive: true })
        await writeFile(out, f.source)
        await exec(process.execPath, ['--check', out])
      }
      const bad = {
        ...main,
        steps: main.steps.map((s, index) => (index === 0 ? { ...s, locatorMode: 'journey' as const } : s)),
      }
      expect(() => prepare({ cases: [bad], changesData: true })).toThrow(/independent/)
      expect(() =>
        prepare({
          cases: [apiScenario('secret', [get, ['browser.forms.fill.configured.credential', { target: '#password' }]])],
          changesData: true,
        }),
      ).toThrow(/independent/)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 30000)
