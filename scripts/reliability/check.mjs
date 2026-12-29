// Recompute aggregate timings from retained JSONL without a server, database or browser.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stats } from './measure.mjs'

const rows = path =>
  readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line))
const [production, journeys] = process.argv.slice(2).map(rows)
assert.ok(production && journeys, 'Pass production and Journey events.jsonl paths in order.')
assert.ok(![...production, ...journeys].some(e => e.pressure))
assert.equal(production.filter(e => e.completedCockpit).length, 6)
assert.equal(production.filter(e => e.timing?.group.startsWith('recovery/')).length, 3)
assert.deepEqual(
  production.filter(e => e.counts).map(e => e.counts),
  [
    [2, 4, 16, 32],
    [10, 50, 200, 400],
    [32, 320, 1280, 2560],
  ],
)
const runs = production.filter(e => e.run).map(e => e.run)
assert.equal(runs.length, 30)
for (const key of ['id', 'attempt', 'receipt', 'reportId']) assert.equal(new Set(runs.map(r => r[key])).size, 30)
assert.ok(runs.every(r => r.result === 'PASSED' && r.steps === 8))
assert.equal(production.find(e => e.label === 'stopped').visits, 120)
assert.deepEqual(production.find(e => e.errors).errors, [])
assert.deepEqual(production.find(e => e.recovery).recovery.events, ['OPERATIONAL_PAUSE', 'OPERATIONAL_RESUME'])
const measurements = production.filter(e => e.timing).map(e => e.timing)
const summary = {}
for (const size of ['small', 'medium', 'large']) {
  const series = {}
  for (const round of ['baseline', 'repeat']) {
    const group = round + '/' + size
    for (const name of [
      'modules',
      'test-suites',
      'test-cases',
      'test-runs',
      'reports',
      'sendToResult',
      'report',
      'reload',
    ]) {
      const timings = measurements
        .filter(m => m.name === name && (m.group === group || m.group === group + '/warm'))
        .map(m => m.ms)
      assert.equal(timings.length, 5, group + '/' + name)
      series[name] ??= []
      series[name].push(...timings)
    }
    if (size !== 'medium') {
      const parallel = measurements.filter(m => m.group === round + '/parallel/' + size)
      assert.equal(parallel.length, 30)
    }
  }
  summary[size] = Object.fromEntries(Object.entries(series).map(([name, x]) => [name, stats(x)]))
}
const distribution = filter => stats(measurements.filter(filter).map(m => m.ms))
summary.warmLists = distribution(m => m.group.endsWith('/warm'))
summary.concurrentReads = distribution(m => m.group.includes('/parallel/'))
for (const name of ['sendToResult', 'report', 'reload', 'details']) {
  summary[name] = distribution(m => m.name === name && /^(baseline|repeat)\/\w+$/.test(m.group))
}
const replays = journeys.filter(e => e.runs)
assert.equal(replays.length, 3)
for (const key of ['id', 'reportId', 'receiptHash']) {
  assert.equal(new Set(replays.flatMap(e => e.runs.map(r => r[key]))).size, 6)
}
for (const e of replays) {
  assert.equal(e.journey.status, 'CLOSED')
  assert.ok(e.attempts > 0)
  assert.deepEqual(
    e.runs.map(r => r.result),
    ['FAILED', 'PASSED'],
  )
  assert.ok(e.runs.every(r => r.evidenceHealth === 'valid' && r.receiptHash && r.reportId))
}
for (const key of ['prepareToStartMs', 'runnerMs', 'requests']) summary[key] = stats(runs.map(row => row[key]))
summary.journeyMs = stats(journeys.filter(e => e.timing).map(e => e.timing.ms))
assert.equal(summary.journeyMs.n, 3)
assert.deepEqual(
  journeys.filter(e => 'playwrightExit' in e).map(e => e.playwrightExit),
  [0, 0, 0],
)

function resources(rows) {
  const samples = rows.flatMap(row => (row.resource ? [row.resource] : []))
  const last = samples.at(-1)
  const intervals = []
  // Ignore closely spaced milestone samples when estimating core utilization.
  let prior = samples[0]
  for (const sample of samples) {
    const elapsed = sample.elapsedMs - prior.elapsedMs
    if (elapsed < 800) continue
    intervals.push(Number(((sample.cpuMs - prior.cpuMs) / elapsed).toFixed(2)))
    prior = sample
  }
  return {
    elapsedMs: last.elapsedMs,
    cpuMs: last.cpuMs,
    cores: stats(intervals),
    anonMiB: stats(samples.map(r => r.anonMiB)),
    rssMiB: stats(samples.filter(r => r.rssMiB).map(r => r.rssMiB)),
    minFreeMiB: Math.min(...samples.map(r => r.freeMiB)),
  }
}
summary.resources = { production: resources(production), journeys: resources(journeys) }
const perRunIncrements = []
let previous
for (const row of production.filter(e => e.bytes)) {
  if (/^(baseline|repeat)\/\w+\/\d+$/.test(row.phase)) perRunIncrements.push(row.bytes - previous)
  previous = row.bytes
}
summary.loopGrowthBytes = stats(perRunIncrements)
assert.equal(summary.loopGrowthBytes.n, 30)
console.log(JSON.stringify(summary, null, 2))
