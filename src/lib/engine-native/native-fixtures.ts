import { createHash } from 'node:crypto'
import { z } from 'zod'

export const nativeFixtureMaxBytes = 1024 * 1024
export const nativeFixtureTotalBytes = 4 * nativeFixtureMaxBytes
export const nativeFixtureMaxCount = 16
export const nativeFixtureUploadOperation = 'browser.forms.upload.file'
const portable = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
export const nativeFixtureName = z
  .string()
  .regex(portable)
  .refine(name => !name.endsWith('.') && !reserved.test(name))
const fixtureHash = z.string().regex(/^sha256:[a-f0-9]{64}$/)
export const nativeFixtureBinding = z
  .object({
    name: nativeFixtureName,
    sha256: fixtureHash,
    base64: z.string().max(4 * Math.ceil(nativeFixtureMaxBytes / 3)),
  })
  .strict()
export type NativeFixtureBinding = z.infer<typeof nativeFixtureBinding>
export const fixtureDigest = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
export function nativeFixtureReference(name: string, sha256: string) {
  return `fixture:${nativeFixtureName.parse(name)}:${fixtureHash.parse(sha256)}`
}
export function parseNativeFixtureReference(value: unknown) {
  if (typeof value !== 'string') throw Error('Choose an explicitly registered test fixture file.')
  const match = /^fixture:([^:]+):(sha256:[a-f0-9]{64})$/.exec(value)
  if (!match) throw Error('Choose an explicitly registered test fixture file; arbitrary local paths are not supported.')
  return { name: nativeFixtureName.parse(match[1]), sha256: fixtureHash.parse(match[2]) }
}
export function nativeFixtureBytes(binding: NativeFixtureBinding) {
  const checked = nativeFixtureBinding.parse(binding)
  const bytes = Buffer.from(checked.base64, 'base64')
  if (
    bytes.length > nativeFixtureMaxBytes ||
    bytes.toString('base64') !== checked.base64 ||
    fixtureDigest(bytes) !== checked.sha256
  )
    throw Error('The reviewed test fixture bytes do not match the bound digest.')
  return bytes
}
export function orderNativeFixtures(bindings: NativeFixtureBinding[]) {
  if (bindings.length > nativeFixtureMaxCount) throw Error('Too many test fixtures in a native source revision.')
  const seen = new Set<string>()
  let total = 0
  for (const binding of bindings) {
    const name = binding.name.toLowerCase()
    if (seen.has(name)) throw Error('Native test fixtures cannot have conflicting file names in one source revision.')
    seen.add(name)
    total += nativeFixtureBytes(binding).byteLength
  }
  if (total > nativeFixtureTotalBytes) throw Error('Native test fixture bytes exceed the revision limit.')
  return [...bindings].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}
export function nativeFixtureReferences(
  steps: readonly { operationId: string; inputs: Record<string, unknown>; reviewedExtension?: boolean }[],
) {
  const refs = new Map<string, { name: string; sha256: string }>()
  for (const step of steps) {
    if (step.reviewedExtension) continue
    let values: unknown[]
    if (step.operationId === nativeFixtureUploadOperation) values = [step.inputs.filePath]
    else if (step.operationId === 'browser.visual.compare.baseline') values = [step.inputs.baselineRef]
    else if (
      step.operationId === 'browser.structured.operations.run.structured.locator.operation' &&
      step.inputs.operation === 'setInputFiles'
    ) {
      if (typeof step.inputs.argumentsJson !== 'string')
        throw Error('Structured file inputs require reviewed fixture references.')
      const args: unknown = JSON.parse(step.inputs.argumentsJson)
      if (!Array.isArray(args) || args.length !== 1)
        throw Error('Structured file inputs require one reviewed fixture reference or array.')
      values = Array.isArray(args[0]) ? args[0] : [args[0]]
      if (values.length > nativeFixtureMaxCount) throw Error('Too many structured file inputs.')
    } else continue
    for (const value of values) {
      const ref = parseNativeFixtureReference(value)
      refs.set(nativeFixtureReference(ref.name, ref.sha256), ref)
    }
  }
  return [...refs.values()]
}
