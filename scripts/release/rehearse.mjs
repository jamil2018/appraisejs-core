// This module only models transitions in a disposable directory. No remote clients.
import assert from 'node:assert/strict'
import { mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { json, save, readPair } from './pair.mjs'

export const stages = [
  'approval-A',
  'publish-cli',
  'publish-installer',
  'verify-registry',
  'approval-B',
  'tag',
  'draft',
  'latest-cli',
  'latest-installer',
  'verify-defaults',
  'github-release',
  'docs-promotion',
]

export function simulate(directory, record, stopAfter) {
  assert.equal(record.mode, 'rehearsal-only')
  assert([undefined, ...stages].includes(stopAfter), 'Unknown simulated interruption')
  const path = join(directory, 'simulation')
  mkdirSync(path, { recursive: true })
  save(join(path, 'identity.json'), record)
  const [cli, installer] = record.packages
  const effects = {
    'publish-cli': cli.integrity,
    'publish-installer': installer.integrity,
    tag: record.pins.core,
    'latest-cli': record.pins.version,
    'latest-installer': record.pins.version,
    'docs-promotion': record.pins.docs,
  }
  const pending = pendingStages(path)
  for (const stage of stages) {
    const file = join(path, stage + '.json')
    save(file, { stage, simulated: true, manifest: record.pins.manifestSha256, value: simulatedValue(effects, stage) })
    if (stage === stopAfter && pending.includes(stage)) throw new Error('Simulated interruption after ' + stage)
  }
  return pending.length
}

function simulatedValue(effects, stage) {
  return effects[stage] ?? 'fixture-only'
}

function pendingStages(path) {
  const missing = stage => !existsSync(join(path, stage + '.json'))
  const first = stages.findIndex(missing)
  if (first === -1) return []
  const pending = stages.slice(first)
  assert(pending.every(missing), 'Non-contiguous simulation receipts')
  return pending
}

export function acceptance(directory, record) {
  const checks = ['starter', 'blank'].map(flavor => {
    const result = json(join(directory, flavor + '.json'))
    assert.equal(result.flavor, flavor)
    assert.equal(result.manifestSha256, record.pins.manifestSha256)
    assert.equal(result.reportReopened, true)
    assert.equal(result.cli, record.pins.version)
    assert.equal(result.mcp, record.pins.version)
    return result
  })
  const pending = ['product QA', 'native macOS', 'native Windows', 'owner approval A', 'owner approval B']
  if (record.docs.preview.state !== 'reviewed') pending.unshift('docs preview review')
  else {
    const { preview } = checks[0]
    assert.equal(preview.docs, record.pins.docs)
    assert.equal(preview.guide, new URL('/getting-started/installation/', record.docs.preview.url).href)
    assert.equal(preview.checkout, 'git switch --detach ' + record.pins.core)
    assert.equal(preview.installer, 'npx create-appraisejs@' + record.pins.version)
  }
  return {
    mode: record.mode,
    pins: record.pins,
    installedConsumers: checks,
    simulation: stages,
    technicalRehearsal: 'passed',
    pending,
    acceptedForPublication: false,
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [directory, dir, stopAfter] = process.argv.slice(2)
  const record = json(join(directory, 'candidate.json'))
  const { manifest } = readPair(dir, record.pins.manifestSha256)
  assert.equal(record.pins.core, manifest.core)
  assert.equal(record.pins.version, manifest.version)
  assert.deepEqual(
    record.packages,
    manifest.packages.map(({ name, filename, integrity, sha256 }) => ({ name, filename, integrity, sha256 })),
  )
  const result = acceptance(directory, record)
  console.log('New simulated transitions:', simulate(directory, record, stopAfter))
  save(join(directory, 'acceptance.json'), result)
  console.log('Rehearsal complete. Publication disabled. Pending:', result.pending.join(', '))
}
