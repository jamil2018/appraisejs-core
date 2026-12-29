import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, statfsSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { release, homedir } from 'node:os'
import { createServer } from 'node:net'
import { once } from 'node:events'

export const host = '127.0.0.1'
export async function freePort() {
  const server = createServer().listen(0, host)
  await once(server, 'listening')
  const { port } = server.address()
  await new Promise(done => server.close(done))
  return port
}

const cgroup = file => readFileSync('/sys/fs/cgroup/' + file, 'utf8').trim()
const metric = (file, key) => Number(cgroup(file).match(new RegExp('^' + key + ' (\\d+)', 'm'))[1])
const now = () => Math.round(performance.now())

function residentMiB(pid) {
  return pid
    ? Math.round(Number(readFileSync('/proc/' + pid + '/status', 'utf8').match(/VmRSS:\s+(\d+)/)[1]) / 1024)
    : undefined
}

export function stats(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const rank = p => sorted[Math.ceil(p * sorted.length) - 1]
  return { n: sorted.length, p50: rank(0.5), p95: rank(0.95), max: rank(1) }
}

export function experiment(lane) {
  const base = resolve('.appraisejs')
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, 'soak-' + lane + '-'))
  console.log(dir)
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    CODEX_HOME: join(dir, 'codex'),
    ENVIRONMENT: 'local',
    NEXT_TELEMETRY_DISABLED: '1',
    APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED: 'false',
    PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), '.cache', 'ms-playwright'),
  }
  const start = now()
  const baselineCpu = metric('cpu.stat', 'usage_usec')
  const samples = []
  const measures = []
  function record(event) {
    appendFileSync(join(dir, 'events.jsonl'), JSON.stringify({ t: now() - start, ...event }) + '\n')
  }
  const metadata = {
    lane,
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    node: process.version,
    kernel: release(),
    cpu: cgroup('cpu.max'),
    memory: cgroup('memory.max'),
    next: JSON.parse(readFileSync('node_modules/next/package.json')).version,
    playwright: JSON.parse(readFileSync('node_modules/playwright/package.json')).version,
  }
  const limitMiB = metadata.memory === 'max' ? Infinity : Number(metadata.memory) / 2 ** 20
  record({ metadata })
  function sample(phase, pid) {
    const fs = statfsSync(dir)
    const freeMiB = Math.floor((fs.bavail * fs.bsize) / 2 ** 20)
    const anonMiB = Math.round(metric('memory.stat', 'anon') / 2 ** 20)
    const rssMiB = residentMiB(pid)
    const cpuMs = Math.round((metric('cpu.stat', 'usage_usec') - baselineCpu) / 1000)
    const row = { phase, elapsedMs: now() - start, cpuMs, anonMiB, rssMiB, freeMiB }
    samples.push(row)
    record({ resource: row })
    if (freeMiB < 4096 || anonMiB > Math.min(8192, limitMiB * 0.75) || row.elapsedMs > 1200000) {
      throw Error('Soak safety budget reached: ' + JSON.stringify(row))
    }
  }
  async function time(name, group, action) {
    const before = now()
    const result = await action()
    const timing = { group, name, ms: now() - before }
    measures.push(timing)
    record({ timing })
    return result
  }
  function checkpoint(phase, pid) {
    sample(phase, pid)
    const bytes = Number(execFileSync('du', ['-sb', dir], { encoding: 'utf8' }).split(/\s/)[0])
    record({ phase, bytes })
    console.log(phase, bytes)
    if (bytes > 2 ** 30) throw Error('Disposable data exceeds 1 GiB')
  }
  function finish(pass) {
    const grouped = Object.groupBy(measures, m => m.group + '/' + m.name)
    const timings = Object.fromEntries(Object.entries(grouped).map(([key, rows]) => [key, stats(rows.map(m => m.ms))]))
    const summary = {
      metadata,
      pass,
      elapsedMs: now() - start,
      cpuMs: samples.at(-1)?.cpuMs,
      anonMiB: stats(samples.map(s => s.anonMiB)),
      rssMiB: stats(samples.flatMap(s => (s.rssMiB ? [s.rssMiB] : []))),
      timings,
    }
    writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n')
  }
  return { dir, env, record, time, sample, checkpoint, finish }
}
