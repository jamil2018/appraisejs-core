import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { openSync, symlinkSync, statSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, expect } from '@playwright/test'
import { experiment, freePort, host } from './measure.mjs'

const { dir, env, checkpoint, record, time, sample, finish } = experiment('production')
record({ buildId: readFileSync('.next/BUILD_ID', 'utf8').trim() })
const database = join(dir, 'soak.db')
process.env.DATABASE_URL = env.DATABASE_URL = 'file:' + database
execFileSync(process.execPath, ['e2e/apply-migrations.mjs'], { env })
const { default: db } = await import('../../src/config/db-config.ts')
const { createQualityJourney } = await import('../../src/services/coordinator/quality-journey-service.ts')
const { seed } = await import('./catalog.mjs')

const visits = []
const site = createServer((req, res) => {
  const match = req.url.match(/^\/catalog\/(small|medium|large)\/(\d+-\d+-\d+)$/)
  if (!match || req.method !== 'GET') return res.writeHead(404).end()
  visits.push(req.url)
  res
    .writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
    .end('<main><h1>' + match[1] + ' product ' + match[2] + '</h1></main>')
})
const port = await freePort()
const baseURL = 'http://' + host + ':' + port
for (const f of ['.next', 'packages', 'scripts', 'node_modules', 'public', 'package.json', 'config', 'prisma'])
  symlinkSync(resolve(f), join(dir, f))
const log = openSync(join(dir, 'server.log'), 'a')
let hub, browser, guard, pressure
const errors = []
const poll = {}
let phase = 'setup'
async function start() {
  const offset = statSync(join(dir, 'server.log')).size
  hub = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', host, '-p', String(port)], {
    env,
    cwd: dir,
    stdio: ['ignore', log, log],
  })
  for (let i = 0; i < 100; i++) {
    assert.equal(hub.exitCode, null, 'See server.log')
    if (
      readFileSync(join(dir, 'server.log')).subarray(offset).includes('Ready') &&
      (await fetch(baseURL + '/favicon.ico', { redirect: 'manual' }).catch(() => null))
    )
      return
    await delay(100)
  }
  throw Error('Hub did not start')
}
async function stop() {
  if (hub && hub.exitCode === null && !hub.signalCode) {
    const child = hub
    hub = undefined
    const done = once(child, 'exit')
    child.kill('SIGTERM')
    await done
  }
  hub = undefined
}
function snapshot(label) {
  record({ label, dbBytes: statSync(database).size, visits: visits.length })
  checkpoint(label, hub?.pid)
}
function measuredRequest(r) {
  return r.method() === 'POST' || new URL(r.url()).pathname.startsWith('/api/')
}
async function open(project) {
  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } })
  await context.addCookies([{ name: 'appraise-active-project', value: project.targetProjectId, url: baseURL }])
  const page = await context.newPage()
  page.setDefaultTimeout(20000)
  page.on('pageerror', e => errors.push(e.message))
  page.on('response', r => {
    if (r.status() >= 400) errors.push([r.status(), new URL(r.url()).pathname])
  })
  page.on('requestfailed', r => {
    if (r.failure()?.errorText !== 'net::ERR_ABORTED') errors.push([r.failure()?.errorText, new URL(r.url()).pathname])
  })
  page.on('request', r => {
    const url = new URL(r.url())
    if (url.origin !== baseURL) errors.push('unexpected origin')
    if (measuredRequest(r)) {
      const key = r.method() + ' ' + url.pathname.replace(/[a-f0-9-]{32,}/g, ':id').replace(/qjy_\w+/g, ':journey')
      poll[key] = (poll[key] ?? 0) + 1
    }
  })
  return page
}
const scoped = (p, path) => path + '?project=' + p.targetProjectId
async function navigate(page, p, group) {
  for (const [route, title] of [
    ['modules', 'Modules'],
    ['test-suites', 'Test Suites'],
    ['test-cases', 'Test scenarios'],
    ['test-runs', 'Test Runs'],
    ['reports', 'Reports'],
  ]) {
    await time(route, group, async () => {
      const response = await page.goto(scoped(p, '/' + route))
      assert.equal(response.status(), 200)
      await page.getByText(title, { exact: true }).first().waitFor()
      if (route === 'modules' || route === 'test-cases')
        await page
          .getByText(new RegExp(p.size + ' (section|product) '))
          .filter({ visible: true })
          .first()
          .waitFor()
      if (route === 'test-suites')
        await page
          .getByText(new RegExp('^(' + p.size + ' category |Browsing)'))
          .filter({ visible: true })
          .first()
          .waitFor()
      assert.equal(new URL(page.url()).searchParams.get('project'), p.targetProjectId)
    })
  }
}
async function report(page, p, id, group, reload = false) {
  await time(reload ? 'reload' : 'report', group, async () => {
    if (reload) await page.reload()
    else await page.goto(scoped(p, '/reports/' + id))
    await page.getByRole('heading', { name: /Test Run Report/ }).waitFor()
    await expect(page.getByRole('row', { name: new RegExp(p.size + ' product 1-1-') })).toHaveCount(4)
  })
}
async function run(page, p, group) {
  await page.goto(scoped(p, '/conversations/new'))
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  await composer.fill('Run the browsing suite')
  const status = page
    .getByRole('list', { name: 'Messages' })
    .locator('li[data-role="APPRAISE"]')
    .last()
    .getByRole('status')
  const before = visits.length
  const timeline = []
  const sent = performance.now()
  const track = r => {
    if (measuredRequest(r)) timeline.push(Math.round(performance.now() - sent))
  }
  page.on('request', track)
  await time('sendToResult', group, async () => {
    await composer.press('Enter')
    await expect(status).toHaveText('4 passed on Staging', { timeout: 60000 })
  })
  page.off('request', track)
  const requests = timeline.length
  const runs = await db.testRun.findMany({
    where: { targetProjectId: p.targetProjectId },
    orderBy: { startedAt: 'desc' },
    include: { testCases: true, reports: true, runtimeCapsuleExecutionAttempt: true },
  })
  assert.equal(runs.length, p.reports.length + 1)
  const r = runs[0],
    attempt = r.runtimeCapsuleExecutionAttempt
  assert.ok(attempt.startedAt && attempt.completedAt)
  assert.equal(r.result, 'PASSED')
  assert.equal(r.status, 'COMPLETED')
  assert.equal(r.evidenceHealth, 'valid')
  assert.equal(attempt.state, 'COMPLETED')
  assert.equal(r.reports.length, 1)
  assert.deepEqual(r.testCases.map(c => c.testCaseId).sort(), p.ids)
  assert.ok(r.testCases.every(c => c.result === 'PASSED'))
  assert.deepEqual(
    visits.slice(before).sort(),
    [1, 2, 3, 4].map(i => '/catalog/' + p.size + '/1-1-' + i),
  )
  const reportId = r.reports[0].id
  const steps = await db.reportStep.findMany({ where: { reportScenario: { reportFeature: { reportId } } } })
  assert.equal(steps.length, 8)
  assert.ok(steps.every(s => s.status === 'PASSED'))
  const run = {
    group,
    id: r.id,
    reportId,
    attempt: attempt.id,
    receipt: attempt.receiptHash,
    result: r.result,
    steps: steps.length,
    requests,
    timeline,
    workers: r.testWorkersCount,
    prepareToStartMs: attempt.startedAt - attempt.createdAt,
    runnerMs: attempt.completedAt - attempt.startedAt,
  }
  record({ run })
  p.reports.push(reportId)
  await report(page, p, reportId, group)
  await report(page, p, reportId, group, true)
  // Observe a completed cockpit for more than two 1.6 s refresh intervals.
  if (p.reports.length % 5 === 0) {
    const progress = []
    const trackProgress = req => {
      if (new URL(req.url()).pathname.endsWith('/progress')) progress.push(Math.round(performance.now()))
    }
    page.on('request', trackProgress)
    await time('details', group, async () => {
      await page.goto(scoped(p, '/test-runs/' + r.id))
      await page.getByRole('region', { name: 'Run cockpit' }).getByText('4 of 4 tests finished').waitFor()
    })
    const ready = Math.round(performance.now())
    await delay(3600)
    page.off('request', trackProgress)
    record({ group, completedCockpit: { windowMs: 3600, progressOffsetsMs: progress.map(t => t - ready) } })
  }
}

async function recover(p) {
  const targetProjectId = p.targetProjectId
  const created = await createQualityJourney({
    targetProjectId,
    idempotencyKey: 'soak-recovery',
    requirement: { objective: 'Check that a visitor can read the catalog heading.' },
  })
  const where = { id: created.journey.journeyId }
  const initial = await db.qualityJourney.findUniqueOrThrow({ where })
  const page = await open(p)
  await page.goto(scoped(p, '/quality-journeys/' + initial.id))
  const pause = page.getByRole('button', { name: 'Pause', exact: true })
  const resume = page.getByRole('button', { name: 'Resume', exact: true })
  await pause.click()
  await resume.waitFor()
  await page.context().close()
  await stop()
  await time('restart', 'recovery', start)
  const fresh = await open(p)
  await fresh.goto(scoped(p, '/quality-journeys/' + initial.id))
  await fresh.getByRole('button', { name: 'Resume', exact: true }).click()
  await fresh.getByRole('button', { name: 'Pause', exact: true }).waitFor()
  const final = await db.qualityJourney.findUniqueOrThrow({ where })
  assert.equal(final.status, 'ACTIVE')
  assert.equal(final.stage, initial.stage)
  assert.equal(final.stateHash, initial.stateHash)
  assert.equal(final.version, initial.version + 2)
  const events = await db.qualityJourneyEvent.findMany({
    where: { journeyId: initial.id, eventType: { in: ['OPERATIONAL_PAUSE', 'OPERATIONAL_RESUME'] } },
    orderBy: { createdAt: 'asc' },
  })
  assert.deepEqual(
    events.map(e => e.eventType),
    ['OPERATIONAL_PAUSE', 'OPERATIONAL_RESUME'],
  )
  record({
    recovery: {
      id: initial.id,
      stage: initial.stage,
      versions: [initial.version, final.version],
      events: events.map(e => e.eventType),
    },
  })
  await fresh.context().close()
}

let pass = false
const pilot = process.argv.includes('--pilot')
try {
  site.listen(0, host)
  await once(site, 'listening')
  snapshot('empty')
  const projects = await seed(db, dir, 'http://' + host + ':' + site.address().port, record)
  for (const p of projects) p.reports = []
  snapshot('seeded')
  await time('startup', 'cold', start)
  browser = await chromium.launch()
  record({ chromium: browser.version(), pilot })
  guard = setInterval(() => {
    try {
      sample(phase, hub?.pid)
    } catch (e) {
      pressure = e
      clearInterval(guard)
      record({ pressure: String(e) })
      void browser.close()
    }
  }, 1000)
  for (const round of pilot ? ['pilot'] : ['baseline', 'repeat']) {
    for (const p of round === 'repeat' ? [...projects].reverse() : projects) {
      phase = round + '/' + p.size
      const page = await open(p)
      await navigate(page, p, phase + '/first')
      for (let i = 0; i < (pilot ? 1 : 5); i++) {
        await navigate(page, p, phase + '/warm')
        await run(page, p, phase)
        snapshot(phase + '/' + (i + 1))
      }
      await page.context().close()
    }
    phase = round + '/parallel'
    await Promise.all(
      [projects[0], projects[2]].map(async p => {
        const page = await open(p)
        for (let i = 0; i < (pilot ? 1 : 5); i++) {
          await navigate(page, p, phase + '/' + p.size)
          await report(page, p, p.reports[i], phase + '/' + p.size)
        }
        await page.context().close()
      }),
    )
    snapshot(phase)
    if (round !== 'repeat') {
      phase = 'recovery'
      await recover(projects[1])
      for (const p of projects) {
        const page = await open(p)
        await report(page, p, p.reports[0], phase + '/' + p.size)
        await page.context().close()
      }
      snapshot(phase)
    }
  }
  if (pressure) throw pressure
  assert.deepEqual(errors, [])
  assert.equal(await db.report.count(), pilot ? 3 : 30)
  assert.equal(await db.testRun.count(), pilot ? 3 : 30)
  pass = true
} finally {
  clearInterval(guard)
  record({ errors, poll })
  if (!pass && browser?.isConnected())
    for (const context of browser.contexts())
      for (const page of context.pages())
        console.log(
          (
            await page
              .locator('body')
              .innerText({ timeout: 1500 })
              .catch(() => '')
          ).slice(-1200),
        )
  await browser?.close()
  await stop()
  site.close()
  await db.$disconnect()
  snapshot('stopped')
  finish(pass)
}
