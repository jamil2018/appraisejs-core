import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import {
  computeStepReferenceHash,
  stepDefinitionContentHash,
  type StepDefinition,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts'
import { preparePlaywrightArtifact, type PlaywrightArtifactInput } from './playwright'
import type { ReviewedPlaywrightExtension } from './playwright-reviewed-extension'
import { parsePlaywrightNativeResult } from './playwright-result'

const compiledSource = `import { expect } from '@playwright/test';
export const handler = async (input, {page,baseUrl,resolveLocator,signal}) => {
  if(signal.aborted || new URL(page.url()).origin !== new URL(baseUrl).origin) throw Error('Invalid Action context.');
  await expect(resolveLocator(input.target)).toHaveText(input.expected);
  return {};
};
`
const source = `import { expect } from '@playwright/test'
import type { ActionHandler } from './contract.js'
export const handler: ActionHandler = async (input, {page,baseUrl,resolveLocator,signal}) => {
  if(signal.aborted || new URL(page.url()).origin !== new URL(baseUrl).origin) throw Error('Invalid Action context.')
  await expect(resolveLocator(input.target)).toHaveText(input.expected)
  return {}
}
`
const sourceHash = stepDefinitionContentHash(source),
  compiledHash = stepDefinitionContentHash(compiledSource)
function fixture(): { input: PlaywrightArtifactInput; extension: ReviewedPlaywrightExtension } {
  const definition: StepDefinition = {
    schemaVersion: '1',
    identity: { id: 'custom.shipping-assertion', version: '2', status: 'ready' },
    provenance: {
      creationMethod: 'human-form',
      createdBy: 'local-user',
      reviewedBy: 'local-user',
      createdAt: '2026-07-22T00:00:00.000Z',
    },
    intent: {
      title: 'Check shipping',
      description: 'Checks the displayed shipping.',
      capabilities: ['browser'],
      searchTerms: ['shipping'],
      examples: ['Check shipping.'],
    },
    inputs: [
      {
        name: 'target',
        label: 'Shipping locator',
        description: 'Approved shipping locator',
        type: 'locator',
        required: true,
        examples: ['shipping'],
        aliases: [],
      },
      {
        name: 'expected',
        label: 'Expected shipping',
        description: 'Approved text',
        type: 'string',
        required: true,
        examples: ['Free'],
        aliases: [],
      },
    ],
    outputs: [],
    human: {
      signature: 'Check {target} equals {expected}',
      keywordCompatibility: ['When'],
      parameterBindings: [
        { placeholder: 'target', input: 'target' },
        { placeholder: 'expected', input: 'expected' },
      ],
      groupId: 'checkout',
    },
    agent: {
      summary: 'Check shipping.',
      usageGuidance: 'Use approved text.',
      examples: [{ intent: 'Check free shipping', inputs: { target: 'shipping', expected: 'Free' } }],
    },
    execution: {
      kind: 'reviewed-extension',
      extensionId: 'custom.shipping-assertion',
      extensionVersion: '2',
      exportName: 'handler',
      sourceHash,
      compiledHash,
      runtime: 'browser',
    },
    lifecycle: {},
  }
  const action = {
    id: definition.identity.id,
    version: definition.identity.version,
    definitionHash: computeStepReferenceHash(definition),
  }
  const extension: ReviewedPlaywrightExtension = {
    engine: 'playwright',
    action,
    definition,
    source,
    compiledSource,
    sourceHash,
    compiledHash,
    artifactHash: 'sha256:' + 'a'.repeat(64),
    exportName: 'handler',
    locatorBindings: { shipping: '#shipping', unrelated: '#private' },
  }
  return {
    extension,
    input: {
      reviewedExtensions: [extension],
      cases: [
        {
          caseId: 'custom-shipping',
          scenarioRevisionId: 'revision-2',
          title: 'Reviewed custom shipping check',
          steps: [
            {
              stepId: 'open',
              operationId: 'browser.navigation.goto',
              version: '1',
              inputs: { url: '/checkout' },
              action: { id: 'open', version: '1', definitionHash: 'sha256:' + 'b'.repeat(64) },
            },
            {
              stepId: 'check',
              operationId: action.id,
              version: '1',
              reviewedExtension: true,
              inputs: { target: 'shipping', expected: 'Free' },
              action,
            },
          ],
        },
      ],
    },
  }
}

describe('reviewed native Playwright extension preparation', () => {
  it('retains exact reviewed source/compiled JS, pins Action revision and supplies only the reviewed locator reference', () => {
    const { input, extension } = fixture()
    const artifact = preparePlaywrightArtifact(input)
    expect(artifact).toEqual(preparePlaywrightArtifact(input))
    const pathPrefix = 'extensions/' + extension.artifactHash.slice(7)
    expect(artifact.files.find(f => f.path === pathPrefix + '/handler.mjs')?.source).toBe(compiledSource)
    expect(artifact.files.find(f => f.path === pathPrefix + '/handler.ts')?.source).toBe(source)
    expect(artifact.stepMappings[1].action).toEqual(extension.action)
    const spec = artifact.files.find(f => f.path.endsWith('spec.cjs'))!.source
    expect(spec).toContain('APPRAISE_ALLOW_CHANGES')
    expect(spec).toContain('[["shipping","#shipping"]]')
    expect(spec).not.toContain('unrelated')
    const actions = artifact.files.find(f => f.path === 'actions.cjs')!.source
    expect(actions).toContain("await import('./" + pathPrefix + "/handler.mjs')")
    expect(actions).toContain("page.once('close', abort)")
    expect(actions).not.toMatch(/world|dispatcher|cucumber/i)
  })
  it('refuses changed bytes, unbound locator, wrong revision, unverified missing module and unsupported outputs', () => {
    const { input } = fixture()
    const changed = structuredClone(input)
    changed.reviewedExtensions![0].compiledSource += '// modified'
    expect(() => preparePlaywrightArtifact(changed)).toThrow('source binding')
    const wrongEngine = structuredClone(input)
    Object.assign(wrongEngine.reviewedExtensions![0], { engine: 'selenium' })
    expect(() => preparePlaywrightArtifact(wrongEngine)).toThrow('source binding')
    const wrongLocator = structuredClone(input)
    wrongLocator.cases[0].steps[1].inputs.target = 'other'
    expect(() => preparePlaywrightArtifact(wrongLocator)).toThrow('approved binding')
    const wrongRevision = structuredClone(input)
    wrongRevision.cases[0].steps[1].action = { ...wrongRevision.cases[0].steps[1].action, version: '3' }
    expect(() => preparePlaywrightArtifact(wrongRevision)).toThrow('No exact reviewed')
    const missing = structuredClone(input)
    missing.reviewedExtensions = []
    expect(() => preparePlaywrightArtifact(missing)).toThrow('No exact reviewed')
    const output = structuredClone(input)
    output.reviewedExtensions![0].definition.outputs = [
      { name: 'out', type: 'string', description: 'Output', storable: true },
    ]
    output.reviewedExtensions![0].action.definitionHash = computeStepReferenceHash(
      output.reviewedExtensions![0].definition,
    )
    expect(() => preparePlaywrightArtifact(output)).toThrow('output contract')
  })
})
const exec = promisify(execFile)
describe.skipIf(process.env.APPRAISE_NATIVE_PLAYWRIGHT_BROWSER_PROOF !== '1')(
  'reviewed native extension physical browser parity',
  () => {
    it('imports the exact reviewed JavaScript directly and detects actual changed target in both identical source copies', async () => {
      const artifact = preparePlaywrightArtifact(fixture().input)
      const root = await mkdtemp(path.join(tmpdir(), 'appraise-pw-reviewed-'))
      const fixtureServer = (shipping: string) =>
        createServer((_req, res) => {
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.end('<!doctype html><title>Checkout</title><main id="shipping">' + shipping + '</main>')
        })
      const correct = fixtureServer('Free')
      const incorrect = fixtureServer('$10')
      try {
        await Promise.all(
          [correct, incorrect].map(
            s =>
              new Promise<void>((resolve, reject) => {
                s.once('error', reject)
                s.listen(0, '127.0.0.1', resolve)
              }),
          ),
        )
        for (const label of ['managed', 'exported']) {
          const cwd = path.join(root, label)
          for (const file of artifact.files) {
            const destination = path.join(cwd, file.path)
            await mkdir(path.dirname(destination), { recursive: true })
            await writeFile(destination, file.source)
          }
          // ESM resolves package imports from the module tree, not NODE_PATH.
          // Put the actual pinned test dependencies in each isolated artifact.
          await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, timeout: 120000 })
          for (const [server, exitCode] of [
            [correct, 0],
            [incorrect, 1],
          ] as const) {
            const address = server.address()
            if (!address || typeof address === 'string') throw Error('Fixture address unavailable.')
            const result = exec(process.execPath, [path.join(cwd, 'node_modules/@playwright/test/cli.js'), 'test'], {
              cwd,
              timeout: 90000,
              env: {
                ...process.env,
                APPRAISE_ALLOW_CHANGES: 'true',
                APPRAISE_BASE_URL: 'http://127.0.0.1:' + address.port,
              },
            })
            if (exitCode === 0)
              await result.catch(async (error: { stdout?: string; stderr?: string; message?: string }) => {
                const report = await readFile(path.join(cwd, 'test-results/report.json'), 'utf8').catch(
                  () => '<report absent>',
                )
                throw Error([error.message, error.stdout, error.stderr, report.slice(0, 12000)].join('\n'))
              })
            else await expect(result).rejects.toMatchObject({ code: 1 })
            const projected = parsePlaywrightNativeResult({
              reportText: await readFile(path.join(cwd, 'test-results/report.json'), 'utf8'),
              exitCode,
              expectedCases: [{ caseId: 'custom-shipping', stepIds: ['open', 'check'] }],
            })
            expect(projected.cases[0].status).toBe(exitCode === 0 ? 'passed' : 'failed')
            expect(projected.cases[0].steps.map(s => s.status)).toEqual([
              'passed',
              exitCode === 0 ? 'passed' : 'failed',
            ])
            for (const file of artifact.files)
              expect(await readFile(path.join(cwd, file.path), 'utf8')).toBe(file.source)
          }
        }
      } finally {
        for (const server of [correct, incorrect])
          if (server.listening)
            await new Promise<void>(resolve => {
              server.closeAllConnections()
              server.close(() => resolve())
            })
        await rm(root, { recursive: true, force: true })
      }
    }, 180000)
  },
)
