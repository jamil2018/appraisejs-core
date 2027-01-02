import { createHash } from 'node:crypto'
import { prepareNativeFlow, renderNativeFlow } from './native-scenario-flow'
import {
  isNativeSessionOperation,
  nativeSessionOperation,
  nativeSessionInputSchema,
  sessionIdentityRefs,
  validateNativeSessionCases,
  type SessionCaseForPreparation,
} from './native-session-contract'
import { nativeSessionRuntimeSource } from './native-session-runtime'
import { seleniumSessionResourceSource, seleniumSessionReporterSource } from './selenium-session-resources'
import { seleniumLifecycleSource } from './selenium-lifecycle'
import { sessionManifest, sessionManifestPath } from './native-session-artifact-support'
import seleniumPackageLock from './selenium-lock.json' with { type: 'json' }

const json = JSON.stringify
const directNames = {
  [nativeSessionOperation.open]: 'open',
  [nativeSessionOperation.switch]: 'switch',
  [nativeSessionOperation.authenticate]: 'authenticate',
  [nativeSessionOperation.close]: 'close',
}
type Step = SessionCaseForPreparation['steps'][number] & {
  version: '1'
  action: { id: string; version: string; definitionHash: string }
}
type Case = Omit<SessionCaseForPreparation, 'steps'> & { scenarioRevisionId: string; title: string; steps: Step[] }
export function prepareSeleniumSessionArtifact(
  cases: Case[],
  changesData: boolean,
  actionsSource: string,
  resolve: (s: Step) => { name: string; inputs: unknown },
) {
  validateNativeSessionCases(cases)
  if (!changesData) throw Error('Native session resources require explicit data-change review.')
  const refs = sessionIdentityRefs(cases)
  const mappings = []
  const specs = []
  const seenCases = new Set<string>()
  for (const c of cases) {
    if (seenCases.has(c.caseId)) throw Error('Duplicate native session case identity.')
    seenCases.add(c.caseId)
    const seenSteps = new Set<string>()
    const calls = []
    const prepared = prepareNativeFlow(c)
    for (const [i, s] of prepared.steps.entries()) {
      if (
        seenSteps.has(s.stepId) ||
        s.version !== '1' ||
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
      let invoke: string
      if (isNativeSessionOperation(s.operationId)) {
        const value = nativeSessionInputSchema.parse(s.inputs)
        // Opening/closing must await the actual lifecycle operation even when
        // a cancellation request races with ChromeDriver creation/cleanup.
        const wait =
          s.operationId === nativeSessionOperation.open || s.operationId === nativeSessionOperation.close
            ? 'context=await sessions.' + directNames[s.operationId] + '(' + json(value) + ')'
            : 'context=await cancellation.step(()=>sessions.' + directNames[s.operationId] + '(' + json(value) + '))'
        invoke = wait + (i === 0 ? "; launched=true; recordLifecycle('session-created')" : '')
      } else {
        const { inputs, name } = resolve(s)
        invoke =
          'await cancellation.step(async()=>{await sessions.check(); await actions.' +
          name +
          '(context,' +
          json(inputs) +
          '); await sessions.check()})'
      }
      calls.push(`    {
      const identity=${json({ caseId: c.caseId, stepId: s.stepId })}
      const started=performance.now()
      try {
        cancellation.check()
        ${invoke}
        cancellation.check()
        record({...identity,status:'passed',durationMs:performance.now()-started})
      }catch(error){
        const failed=error?.code==='ERR_ASSERTION'
        record({...identity,status:failed?'failed':'error',durationMs:performance.now()-started,error:custody.SAFE})
        throw Error('Step '+identity.stepId+' failed: '+custody.SAFE)
      }
    }`)
    }
    specs.push(`test(${json(c.caseId + ': ' + c.title)},{skip:process.env.APPRAISE_ALLOW_CHANGES!=='true'},async t=>{
  const record=value=>t.diagnostic('APPRAISE_SELENIUM_STEP '+JSON.stringify(value))
  const recordLifecycle=event=>t.diagnostic('APPRAISE_SELENIUM_LIFECYCLE '+JSON.stringify({caseId:${json(c.caseId)},event}))
  const cancellation=createCancellation()
  let sessions,context,launched=false
  try{
    cancellation.check()
    sessions=createSessions(${json(c.sessions)},cancellation,${json(refs)})
    recordLifecycle('launch-intent')
${prepared.evidence ? renderNativeFlow(prepared, calls, 'selenium', { caseId: c.caseId }) : calls.join('\n')}
  }finally{
    try{if(sessions)await sessions.finish();if(launched)recordLifecycle('driver-quit-completed');cancellation.check()}
    catch{throw Error(custody.SAFE)}
    finally{cancellation.stop()}
  }
})`)
  }
  const files = [
    { path: 'actions.cjs', source: actionsSource },
    { path: 'lifecycle.cjs', source: seleniumLifecycleSource },
    { path: 'native-session-runtime.cjs', source: nativeSessionRuntimeSource },
    { path: 'native-session-resources.cjs', source: seleniumSessionResourceSource },
    { path: 'reporter.cjs', source: seleniumSessionReporterSource },
    { path: sessionManifestPath, source: json(sessionManifest(cases), null, 2) + '\n' },
    {
      path: 'tests/session-suite.test.cjs',
      source: `const {test}=require('node:test')
const {createCancellation}=require('../lifecycle.cjs')
const custody=require('../native-session-runtime.cjs')
const {createSessions}=require('../native-session-resources.cjs')
const actions=require('../actions.cjs')
${specs.join('\n\n')}
`,
    },
    {
      path: 'package.json',
      source:
        json(
          {
            name: 'appraise-selenium-native',
            version: '1.0.0',
            private: true,
            type: 'commonjs',
            engines: { node: '>=22' },
            scripts: { test: 'node --test --test-concurrency=1 --test-reporter=./reporter.cjs tests/*.test.cjs' },
            devDependencies: { 'selenium-webdriver': '4.55.0' },
          },
          null,
          2,
        ) + '\n',
    },
    { path: 'package-lock.json', source: json(seleniumPackageLock, null, 2) + '\n' },
  ].sort((a, b) => a.path.localeCompare(b.path))
  const sha = (value: string) => 'sha256:' + createHash('sha256').update(value).digest('hex')
  return {
    engine: 'selenium' as const,
    files,
    stepMappings: mappings,
    entrypoint: [
      'node',
      '--test',
      '--test-concurrency=1',
      '--test-reporter=./reporter.cjs',
      'tests/session-suite.test.cjs',
    ],
    sourceHash: sha(json(files.map(f => [f.path, sha(f.source)]))),
  }
}
