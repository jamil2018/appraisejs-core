import { createHash } from 'node:crypto'
import { prepareNativeFlow, renderNativeFlow } from './native-scenario-flow'
import type { PlaywrightArtifactInput, PlaywrightArtifactStep } from './playwright'
import type { PlaywrightNativeFunction } from './playwright-coverage'
import {
  isNativeSessionOperation,
  nativeSessionInputSchema,
  nativeSessionOperation,
  sessionIdentityRefs,
  validateNativeSessionCases,
} from './native-session-contract'
import { nativeSessionRuntimeSource } from './native-session-runtime'
import {
  playwrightSessionFixtureSource,
  playwrightSessionReporterSource,
  playwrightSessionResourceSource,
} from './playwright-session-resources'
import { playwrightLifecycleSource } from './playwright-lifecycle'
import { sessionManifest, sessionManifestPath } from './native-session-artifact-support'
import playwrightPackageLock from './playwright-package-lock.json' with { type: 'json' }

const json = JSON.stringify
const directNames = {
  [nativeSessionOperation.open]: 'open',
  [nativeSessionOperation.switch]: 'switch',
  [nativeSessionOperation.authenticate]: 'authenticate',
  [nativeSessionOperation.close]: 'close',
}
type Resolved = { implementation: PlaywrightNativeFunction; inputs: unknown }
export function preparePlaywrightSessionArtifact(
  input: PlaywrightArtifactInput,
  resolve: (step: PlaywrightArtifactStep) => Resolved,
) {
  validateNativeSessionCases(input.cases)
  if (input.changesData !== true || input.reviewedExtensions?.length)
    throw Error('Native session resources require explicit data-change review and no custom code.')
  const refs = sessionIdentityRefs(input.cases)
  const functions = new Map<string, PlaywrightNativeFunction>()
  const mappings = []
  const cases = []
  const seenCases = new Set<string>()
  for (const c of input.cases) {
    if (!c.caseId || !c.scenarioRevisionId || seenCases.has(c.caseId) || !c.steps.length || c.steps.length > 128)
      throw Error('Invalid native session case identity.')
    seenCases.add(c.caseId)
    const seenSteps = new Set<string>()
    const lines = []
    const prepared = prepareNativeFlow(c)
    for (const s of prepared.steps) {
      if (
        s.version !== '1' ||
        !s.stepId ||
        seenSteps.has(s.stepId) ||
        !s.action?.id ||
        !s.action.version ||
        !s.action.definitionHash
      )
        throw Error('Invalid native session Action identity.')
      seenSteps.add(s.stepId)
      mappings.push({
        caseId: c.caseId,
        scenarioRevisionId: c.scenarioRevisionId,
        stepId: s.stepId,
        action: { ...s.action },
      })
      let call: string
      if (isNativeSessionOperation(s.operationId)) {
        const value = nativeSessionInputSchema.parse(s.inputs)
        call = 'activePage = await sessions.' + directNames[s.operationId] + '(' + json(value) + ')'
      } else {
        const { implementation, inputs } = resolve(s)
        if (implementation.returnsPage)
          throw Error('Native session stock Action cannot replace the selected browser resource.')
        const previous = functions.get(implementation.name)
        if (previous && previous.body !== implementation.body) throw Error('Conflicting native session function.')
        functions.set(implementation.name, implementation)
        call =
          'sessions.check(); await actions.' +
          implementation.name +
          '(activePage,baseURL,' +
          json(inputs) +
          '); sessions.check()'
      }
      lines.push(`    await test.step(${json(s.stepId)},async()=>{
      try{ ${call} }
      catch(error){
        if(error?.constructor?.name==='ExpectError'&&typeof error.matcherResult?.pass==='boolean')
          test.info().annotations.push({type:'appraise.assertionFailure',description:${json(s.stepId)}})
        throw Error(custody.SAFE)
      }
    })`)
    }
    cases.push(`test(${json(c.caseId + ': ' + c.title)}, { annotation:{type:'appraise.caseId',description:${json(c.caseId)}} },async({browser})=>{
  test.skip(process.env.APPRAISE_ALLOW_CHANGES!=='true','Explicit native session approval required.')
  const baseURL=custody.targetURL().href
  const sessions=createSessions(browser,${json(c.sessions)},test.info(),${json(refs)})
  let activePage
  ${prepared.evidence ? 'const state={variables:new Map()}' : ''}
  try{
${prepared.evidence ? renderNativeFlow(prepared, lines, 'playwright') : lines.join('\n')}
  }finally{await sessions.finish()}
})`)
  }
  const definitions = [...functions.values()].sort((a, b) => a.name.localeCompare(b.name))
  const actionsSource = `const {expect}=require('@playwright/test')
${definitions.map(({ name, body }) => `async function ${name}(page,baseURL,input){\n  ${body}\n}`).join('\n\n')}
module.exports={${definitions.map(f => f.name).join(',')}}
`
  const files = [
    { path: 'actions.cjs', source: actionsSource },
    { path: 'lifecycle.cjs', source: playwrightLifecycleSource },
    { path: 'native-session-runtime.cjs', source: nativeSessionRuntimeSource },
    { path: 'native-session-resources.cjs', source: playwrightSessionResourceSource },
    { path: 'session-fixtures.cjs', source: playwrightSessionFixtureSource },
    { path: 'session-reporter.cjs', source: playwrightSessionReporterSource },
    { path: sessionManifestPath, source: json(sessionManifest(input.cases), null, 2) + '\n' },
    {
      path: 'tests/session-suite.spec.cjs',
      source: `const {test}=require('../session-fixtures.cjs')
const custody=require('../native-session-runtime.cjs')
const {createSessions}=require('../native-session-resources.cjs')
const actions=require('../actions.cjs')
${cases.join('\n\n')}
`,
    },
    {
      path: 'playwright.config.cjs',
      source: `const {defineConfig}=require('@playwright/test')
process.env.PLAYWRIGHT_NO_COPY_PROMPT='1'
module.exports=defineConfig({testDir:'./tests',workers:1,retries:0,timeout:120000,use:{browserName:'chromium',headless:true,trace:'off',screenshot:'off',video:'off'},reporter:[['./session-reporter.cjs']]})
`,
    },
    {
      path: 'package.json',
      source:
        json(
          {
            name: 'appraise-playwright-tests',
            private: true,
            type: 'commonjs',
            scripts: { test: 'playwright test' },
            dependencies: { '@playwright/test': '1.61.1' },
          },
          null,
          2,
        ) + '\n',
    },
    { path: 'package-lock.json', source: json(playwrightPackageLock, null, 2) + '\n' },
  ].sort((a, b) => a.path.localeCompare(b.path))
  const sourceHash = 'sha256:' + createHash('sha256').update(json(files)).digest('hex')
  return {
    engine: 'playwright' as const,
    files,
    stepMappings: mappings,
    entrypoint: ['playwright', 'test'],
    sourceHash,
  }
}
