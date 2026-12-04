import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { inspect } from './inspect.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const usage =
  'Usage: node scripts/first-scenario-review/check.mjs --db <SQLite file> --build <.next directory> --project <exact ID> [--manifest <file> (--manifest-pin <sha256> | --manifest-signature <file>)] [--artifact-export <directory>]'

try {
  const { values, tokens } = parseArgs({
    options: {
      db: { type: 'string' },
      build: { type: 'string' },
      project: { type: 'string' },
      manifest: { type: 'string' },
      'manifest-pin': { type: 'string' },
      'manifest-signature': { type: 'string' },
      'artifact-export': { type: 'string' },
      help: { type: 'boolean' },
    },
    tokens: true,
  })
  if (new Set(tokens.map(token => token.name)).size !== tokens.length) throw new Error(usage)
  if (values.help) {
    console.log(usage)
  } else {
    if (!values.db || !values.build || !/^[A-Za-z0-9_-]{1,128}$/u.test(values.project ?? '')) throw new Error(usage)
    const pin = values['manifest-pin']
    const signatureFile = values['manifest-signature']
    if (
      Boolean(values.manifest) !== Boolean(pin || signatureFile) ||
      (pin && signatureFile) ||
      (pin && !/^[a-f0-9]{64}$/u.test(pin))
    )
      throw new Error(usage)
    const inventory = readFileSync(new URL('./reviewed-inventory.json', import.meta.url))
    let manifest
    if (values.manifest) {
      const file = statSync(values.manifest)
      if (!file.isFile() || file.size > 65536) throw new Error(usage)
      manifest = { bytes: readFileSync(values.manifest), pin }
      if (signatureFile) {
        const signature = statSync(signatureFile)
        if (!signature.isFile() || signature.size !== 64) throw new Error(usage)
        manifest.signature = readFileSync(signatureFile)
      }
    }
    console.log(
      JSON.stringify(
        inspect({
          root,
          build: resolve(values.build),
          database: resolve(values.db),
          projectId: values.project,
          reviewed: JSON.parse(inventory.toString('utf8')),
          inventory,
          manifest,
          artifactExport: values['artifact-export'] ? resolve(values['artifact-export']) : undefined,
        }),
        null,
        2,
      ),
    )
    process.exitCode = 2
  }
} catch {
  console.error(usage)
  process.exitCode = 1
}
