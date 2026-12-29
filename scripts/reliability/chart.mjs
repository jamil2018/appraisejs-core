// node scripts/reliability/chart.mjs < production.jsonl > production.svg
import { readFileSync } from 'node:fs'
const rows = readFileSync(0, 'utf8').trim().split('\n').map(JSON.parse)
const samples = rows.flatMap(r => (r.resource ? [r.resource] : []))
const end = samples.at(-1).elapsedMs
const x = t => (70 + (880 * t) / end).toFixed(1)
const y = memory => Math.round(307 - memory / 9)
const line = (series, coordinate, color) =>
  '<polyline stroke="' +
  color +
  '" stroke-width="1.6" fill="none" points="' +
  series.map(s => x(s.elapsedMs) + ',' + coordinate(s)).join(' ') +
  '"/>'
const svg = [
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 985 488" role="img" aria-labelledby="title desc">
<title id="title">Memory and retained data during the production soak</title>
<desc id="desc">Sampled anonymous cgroup memory and server RSS, with a server restart between two passes. Disk checkpoints include test data, reports, logs and measurements.</desc>
<rect width="985" height="488" fill="#f8fafc"/>
<g font-family="system-ui, sans-serif" font-size="14" fill="#26374a">
<text x="70" y="28" font-size="19" font-weight="bold">Memory (MiB)</text>
<text x="260" y="28" fill="#006f77">Cgroup anonymous</text>
<text x="432" y="28" fill="#6039b3">Server RSS</text>
<text x="70" y="346" font-size="19" font-weight="bold">Experiment directory (MiB)</text>`,
]
const disk = bytes => Math.round(451 - (bytes / 2 ** 20) * 8)
function guide(label, py) {
  svg.push(`<path d="M70 ${py}H950" stroke="#d4dce3"/><text x="58" y="${py + 5}" text-anchor="end">${label}</text>`)
}
for (const m of [0, 500, 1000, 1500, 2000]) guide(m, y(m))
for (const m of [0, 5, 10]) guide(m, disk(m * 2 ** 20))
for (let t = 0; t < end; t += 120000) svg.push(`<text x="${x(t)}" y="475" text-anchor="middle">${t / 60000}</text>`)
const restartTiming = rows.find(r => r.timing?.name === 'restart')
const restart = { elapsedMs: restartTiming.t - restartTiming.timing.ms }
svg.push(`<text x="950" y="475" text-anchor="end">Minutes</text>
<path d="M${x(restart.elapsedMs)} 48V451" stroke="#6c7689" stroke-dasharray="4 5"/>
<text x="${x(restart.elapsedMs)}" y="44" text-anchor="middle">Restart</text>`)
svg.push(line(samples, s => y(s.anonMiB), '#006f77'))
for (const before of [true, false])
  svg.push(
    line(
      samples.filter(s => s.rssMiB && s.elapsedMs < restart.elapsedMs === before),
      s => y(s.rssMiB),
      '#6039b3',
    ),
  )
for (const row of rows.filter(r => r.bytes))
  svg.push(`<circle cx="${x(row.t)}" cy="${disk(row.bytes)}" r="3" fill="#bd4e14"/>`)
svg.push('</g></svg>')
console.log(svg.join('\n'))
