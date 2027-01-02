import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { it, expect } from 'vitest'
import { compilePortablePlaywrightPlan, type NativePlan } from './compiler'
import { journeyOperation as op } from './journey-steps'

type Step = NativePlan['steps'][number]
const step = (operationId: string, inputs: Step['inputs']) =>
  ({ version: '1', locatorMode: 'journey', operationId, inputs }) as const
const first = 'css=#items a[href="/items/old"]'
const heading = first + ' article h3'
const wait = (elementName: string) => step(op.wait, { state: 'visible', elementName })
const visible = (target: string) => step(op.visible, { target })
const open = step(op.goto, { url: '/list' })
const numbered = (rows: Omit<Step, 'stepId'>[]) => rows.map((row, i) => ({ ...row, stepId: 'step' + i }))
const inventory = numbered([
  open,
  wait(heading),
  visible(heading),
  visible(first),
  visible('css=#items a[href="/items/other"]'),
  step(op.orderedTexts, { target: 'css=#items a[href^="/items/"] article h3', expectedTexts: ['Old', 'Other'] }),
])
const field = 'css=input[aria-label="Search"]'
const button = 'css=form:has(input[aria-label="Search"]) button[type=submit]'
const check = (target: string) => step(op.orderedTexts, { target, expectedTexts: ['Old'] })
const search = numbered([
  open,
  wait(field),
  visible(field),
  visible(button),
  wait(heading),
  check(heading),
  step(op.fill, { target: field, value: 'Old' }),
  step(op.click, { target: button }),
  wait('css=#items:not(:has(a[href^="/items/"]:not([href="/items/old"]))) a[href="/items/old"] article h3'),
  check(heading),
  step(op.click, { target: first }),
  wait('css=article'),
  check('css=article header h1'),
  visible('css=article'),
])
it('keeps snapshots for ordinary exports and incomplete patterns', () => {
  for (const steps of [inventory, search]) {
    expect(compilePortablePlaywrightPlan(steps).source).toContain('Old')
    expect(compilePortablePlaywrightPlan(steps, false, false, '/list').runtimeCollection).toBeUndefined()
    expect(compilePortablePlaywrightPlan(steps.slice(0, -1), false, false, '/').runtimeCollection).toBeUndefined()
  }
})
it('uses fresh links and titles, requires an independent reference and rejects listing regressions', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'live-list-'))
  let defect = ''
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost')
    const source = url.pathname === '/'
    const second = url.searchParams.has('page')
    const rows: Record<string, string[]> = {
      missing: ['b'],
      extra: ['b', 'c', 'd'],
      duplicate: ['b', 'b', 'c'],
      order: ['c', 'b'],
      search: ['b', 'c'],
    }
    let ids = second ? ['c'] : ['a', 'b']
    if (source) {
      if (defect === 'unavailable') res.statusCode = 503
      if (!second) ids.push('a')
    } else if (defect) ids = rows[defect] ?? ['a', 'b', 'c']
    const cards = ids.map(id => '<a href="/items/' + id + '"><article><h3>New ' + id + '</h3></article></a>').join('')
    const paging = source || !defect ? '<p>Page ' + (second ? 2 : 1) + ' of 2</p>' : ''
    res.setHeader('Content-Type', 'text/html')
    if (url.pathname === '/items/b') return res.end('<article><header><h1>New b</h1></header></article>')
    const form = '<form><input name="q" aria-label="Search"><button type=submit>Search</button></form>'
    res.end(
      '<main>' +
        form +
        '<section id="items">' +
        (url.searchParams.get('q') === 'New b' ? cards.split('</a>')[0] + '</a>' : cards) +
        paging +
        '</section></main>',
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const file = path.join(directory, 'case.cjs')
    const env = {
      ...process.env,
      NODE_PATH: path.resolve('node_modules'),
      APPRAISE_BASE_URL: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    }
    for (const steps of [inventory, search]) {
      const output = compilePortablePlaywrightPlan(steps, false, false, '/')
      expect(output.source).not.toContain('Old')
      await writeFile(file, output.source)
      for (defect of steps === inventory ? ['', 'missing', 'extra', 'duplicate', 'order', 'unavailable'] : ['search']) {
        const report = await new Promise<string>(resolve =>
          execFile(process.execPath, [file], { env, timeout: 30000 }, (_, stdout) => resolve(stdout)),
        )
        const result = JSON.parse(report)
        expect(result.status, defect + report).toBe(!defect || defect === 'search' ? 'PASSED' : 'FAILED')
        expect(result.steps.map((row: Step) => row.stepId)).toEqual(output.reviewSteps.map(row => row.stepId))
      }
    }
  } finally {
    server.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 120000)
