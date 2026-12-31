import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { parsePlaywrightNativeResult } from './playwright-result'

type FixtureAnnotation = { type: string; description?: string }
type FixtureAttempt = { annotations: FixtureAnnotation[]; steps: Array<{ title: string }> }
type FixtureTest = { annotations: FixtureAnnotation[]; results: FixtureAttempt[] }
type FixtureReport = { errors: Array<{ message: string }>; suites: Array<{ specs: Array<{ tests: FixtureTest[] }> }> }

const exec = promisify(execFile)
const expectedCases = [
  { caseId: 'case: passed', stepIds: ['open', 'check'] },
  { caseId: 'case-fail', stepIds: ['open', 'check', 'after'] },
  { caseId: 'case-error', stepIds: ['open', 'after'] },
  { caseId: 'case-negated', stepIds: ['check'] },
  { caseId: 'case-skip', stepIds: ['open'] },
]

describe('Playwright native result projection from actual native JSON reporter', () => {
  it('retains stable case and step IDs, distinguishes native assertion failures from driver errors, rejects contradictions', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'appraise-native-result-'))
    try {
      await writeFile(
        path.join(root, 'playwright.config.cjs'),
        "module.exports={testDir:'.', workers:1, retries:0, reporter:[['json',{outputFile:'result.json'}]]}\n",
      )
      // Actual native Playwright runner proof with no browser. Match the emitted
      // annotations/step wrapper; this fixture exercises reporter behavior only.
      await writeFile(
        path.join(root, 'evidence.spec.cjs'),
        `
const {test,expect} = require('@playwright/test')
const action = (id,fn) => test.step(id,async () => {
  try { await fn() } catch(error) {
    if(error?.constructor?.name === 'ExpectError' && typeof error.matcherResult?.pass === 'boolean') test.info().annotations.push({type:'appraise.assertionFailure',description:id})
    throw error
  }
})
test('case: passed: ordinary',{annotation:{type:'appraise.caseId',description:'case: passed'}},async()=>{
  await action('open',()=>expect(1).toBe(1))
  await action('check',()=>expect(2).toBe(2))
})
test('case-fail: ordinary',{annotation:{type:'appraise.caseId',description:'case-fail'}},async()=>{
  await action('open',()=>expect(1).toBe(1))
  await action('check',()=>expect.poll(()=>1,{timeout:100}).toBe(2))
  await action('after',()=>expect(2).toBe(2))
})
test('case-error: ordinary',{annotation:{type:'appraise.caseId',description:'case-error'}},async()=>{
  await action('open',()=>{throw Error('Browser unavailable')})
  await action('after',()=>expect(2).toBe(2))
})
test('case-negated: ordinary',{annotation:{type:'appraise.caseId',description:'case-negated'}},async()=>{
  await action('check',()=>expect.poll(()=>1,{timeout:100}).not.toBe(1))
})
test('case-skip: ordinary',{annotation:{type:'appraise.caseId',description:'case-skip'}},async()=>{
  test.skip(true,'mutation policy')
  await action('open',()=>expect(1).toBe(1))
})
`,
      )
      await expect(
        exec(process.execPath, [path.resolve('node_modules/@playwright/test/cli.js'), 'test'], {
          cwd: root,
          env: { ...process.env, NODE_PATH: path.resolve('node_modules') },
        }),
      ).rejects.toMatchObject({ code: 1 })
      const reportText = await readFile(path.join(root, 'result.json'), 'utf8')
      const projected = parsePlaywrightNativeResult({ reportText, exitCode: 1, expectedCases })
      expect(
        projected.cases.map(c => ({ id: c.caseId, status: c.status, steps: c.steps.map(s => [s.stepId, s.status]) })),
      ).toEqual([
        {
          id: 'case: passed',
          status: 'passed',
          steps: [
            ['open', 'passed'],
            ['check', 'passed'],
          ],
        },
        {
          id: 'case-fail',
          status: 'failed',
          steps: [
            ['open', 'passed'],
            ['check', 'failed'],
            ['after', 'skipped'],
          ],
        },
        {
          id: 'case-error',
          status: 'error',
          steps: [
            ['open', 'error'],
            ['after', 'skipped'],
          ],
        },
        { id: 'case-negated', status: 'failed', steps: [['check', 'failed']] },
        { id: 'case-skip', status: 'skipped', steps: [['open', 'skipped']] },
      ])
      expect(projected.cases[1].steps[1].error).toContain('Expected: 2')
      expect(projected.cases[2].steps[0].error).toContain('Browser unavailable')
      expect(projected.cases[1].steps[2].durationMs).toBeUndefined()
      const change = (fn: (report: FixtureReport) => void) => {
        const parsed = JSON.parse(reportText)
        fn(parsed)
        return JSON.stringify(parsed)
      }
      const cases = (r: FixtureReport) => r.suites.flatMap(s => s.specs).map(s => s.tests[0])
      for (const invalid of [
        change(r => {
          cases(r)[0].results[0].steps.pop()
        }),
        change(r => {
          cases(r)[0].results[0].steps[1].title = 'unreviewed'
        }),
        change(r => {
          cases(r)[1].annotations.find(a => a.type === 'appraise.assertionFailure')!.description = 'open'
        }),
        change(r => {
          cases(r)[0].annotations.find(a => a.type === 'appraise.caseId')!.description = 'other'
        }),
        change(r => {
          r.suites[0].specs.push(r.suites[0].specs[0])
        }),
        change(r => {
          r.suites[0].specs.pop()
        }),
        change(r => {
          r.errors.push({ message: 'runner setup failed' })
        }),
      ])
        expect(() => parsePlaywrightNativeResult({ reportText: invalid, exitCode: 1, expectedCases })).toThrow()
      expect(() => parsePlaywrightNativeResult({ reportText, exitCode: 0, expectedCases })).toThrow('exit code')
      const noMarker = change(r => {
        const t = cases(r)[1]
        for (const target of [t, t.results[0]])
          target.annotations = target.annotations.filter(a => a.type !== 'appraise.assertionFailure')
      })
      expect(parsePlaywrightNativeResult({ reportText: noMarker, exitCode: 1, expectedCases }).cases[1].status).toBe(
        'error',
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 30000)
  it('refuses missing and malformed reporter evidence', () => {
    for (const reportText of ['', '{}', '{', JSON.stringify({ errors: [], suites: [] })])
      expect(() => parsePlaywrightNativeResult({ reportText, exitCode: 1, expectedCases })).toThrow()
  })
})
