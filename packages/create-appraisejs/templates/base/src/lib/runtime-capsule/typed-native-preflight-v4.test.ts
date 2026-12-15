import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { canonicalRuntimeCapsuleJson, hashRuntimeCapsuleValue } from './contracts'
import { verifyTypedNativeSelection as verifyCurrentSelection } from './typed-native-preflight'
import { retainedNativePreflight } from '@/test/retained-native-preflight'

const verifyTypedNativeSelection = await retainedNativePreflight()

type Target = 'playwright' | 'selenium'
type Scope = Parameters<typeof verifyTypedNativeSelection>[0]

// Persisted TestRun and RuntimeCapsule scope, loadJourneyCapsuleSource output and the original sealed files
// from review/m03-locators/evidence/result-{playwright,selenium}.json. Rehydrate Prisma's Date on read.
function fixture(target: Target) {
  const raw = JSON.parse(
    gunzipSync(readFileSync(new URL('./fixtures/native-v4-' + target + '.json.gz', import.meta.url))).toString('utf8'),
  )
  const scope: Scope = raw.scope
  for (const locator of scope.journey.supplementalLocators!) locator.updatedAt = new Date(locator.updatedAt)
  return {
    scope,
    files: {
      manifestJson: String(raw.files.manifestJson),
      commandReceiptJson: String(raw.files.commandReceiptJson),
      expectedCases: Buffer.from(raw.files.expectedCases),
      script: Buffer.from(raw.files.script),
    },
  }
}

it.each(['playwright', 'selenium'] as const)(
  'recompiles the real retained %s locator plan and matches the exact source and expectation',
  target => {
    const { scope, files } = fixture(target)
    const receipt = JSON.parse(files.commandReceiptJson).nativeExecution
    const verified = verifyTypedNativeSelection(scope, files)
    expect(verified).toMatchObject({
      target,
      compiler: { id: 'appraise.native', version: '4' },
      sourceHash: receipt.sourceHash,
      planHash: receipt.planHash,
      approvedStepIds: ['m10-step-0', 'm10-step-1', 'm10-step-2'],
      selectedStepIds: ['qjstep_0', 'qjstep_1', 'qjstep_2'],
    })
    expect(receipt.steps[2].expected).toBe('Order confirmed')
    expect(scope.journey.supplementalLocators).toHaveLength(1)
  },
)

it('requires the independently captured project, selector, provenance, scope and unique locator identity', () => {
  const { scope, files } = fixture('playwright')
  const [locator] = scope.journey.supplementalLocators!
  for (const replacement of [
    undefined,
    [],
    [locator!, locator!],
    ...[
      { id: 'changed-id' },
      { targetProjectId: 'elsewhere' },
      { name: 'changed reason' },
      { value: 'css=#other' },
      { locatorGroupId: 'another-preparation' },
      { updatedAt: new Date(1) },
      { updatedAt: new Date(0).toISOString() },
    ].map(change => [{ ...locator!, ...change }]),
  ]) {
    const altered = { ...scope, journey: { ...scope.journey, supplementalLocators: replacement } } as Scope
    expect(() => verifyTypedNativeSelection(altered, files)).toThrow(/supplemental locator/)
  }
})

it('rejects a rehashed receipt which labels a locator assertion with another expectation', () => {
  const { scope, files } = fixture('selenium')
  const receipt = JSON.parse(files.commandReceiptJson)
  receipt.nativeExecution.steps[2].expected = 'Another order'
  files.commandReceiptJson = canonicalRuntimeCapsuleJson(receipt)
  const manifest = JSON.parse(files.manifestJson)
  const ref = manifest.files.find((file: { role: string }) => file.role === 'command-receipt')
  ref.hash = manifest.commandReceipt.hash = hashRuntimeCapsuleValue(receipt)
  ref.size = Buffer.byteLength(files.commandReceiptJson)
  files.manifestJson = canonicalRuntimeCapsuleJson(manifest)
  scope.manifestHash = hashRuntimeCapsuleValue(manifest)
  expect(() => verifyTypedNativeSelection(scope, files)).toThrow(/expectation mapping/)
})

it.each(['playwright', 'selenium'] as const)(
  'refuses the retained %s capsule with the current handler registry',
  target => {
    const { scope, files } = fixture(target)
    expect(() => verifyCurrentSelection(scope, files)).toThrow(/handler or version has not qualified/)
  },
)
