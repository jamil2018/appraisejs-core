import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { canonicalRuntimeCapsuleJson, hashRuntimeCapsuleValue } from './contracts'
import { parseAndReconcileCucumberDryRun } from './cucumber-dry-run-report'
import { verifyTypedNativeSelection as verifyCurrentSelection } from './typed-native-preflight'
import { retainedNativePreflight } from '@/test/retained-native-preflight'

const verifyTypedNativeSelection = await retainedNativePreflight()

type Scope = Parameters<typeof verifyTypedNativeSelection>[0]
// The archived bytes are the original Playwright run in review/m03-families/evidence/replay-playwright.json.
// These expected identities come from its persisted TestRun / RuntimeCapsule rows.
function fixture() {
  const path = new URL('./fixtures/native-v3-selection.json.gz', import.meta.url)
  const raw = JSON.parse(gunzipSync(readFileSync(path)).toString('utf8'))
  const manifest = JSON.parse(raw.manifestJson)
  const receipt = JSON.parse(raw.commandReceiptJson)
  const { journey: identity, selection } = manifest.source.snapshot
  const scope: Scope = {
    projectId: 'm04-target',
    testRunId: 'qjtr_d65de4c7775ce6f2fdce5844',
    runId: 'b54782de-d3ac-43c3-bbb9-dad6a8ba1df4',
    environmentId: 'm10-environment',
    environmentSnapshotHash: 'sha256:97e15b0bd2e06982a129a92d9c1e49e8535925f702e247d74239e9f971635783',
    manifestHash: 'sha256:1892c6baefd88f97f254a16b7e063c6416af2e16fe7cf14f5d7ea376b3862ff3',
    baseUrl: 'http://127.0.0.1:36019/checkout',
    hasCredentials: false,
    browserEngine: 'CHROMIUM',
    journey: { identity, selection },
  }
  const files = {
    manifestJson: raw.manifestJson as string,
    commandReceiptJson: raw.commandReceiptJson as string,
    expectedCases: Buffer.from(raw.expectedCases),
    script: Buffer.from(raw.script),
  }
  return { scope, files, manifest, receipt, dryRun: Buffer.from(raw.dryRunJson) }
}

it('reconciles a real eleven-step v3 selection with the recorded case, plan and source digests', () => {
  const { scope, files, receipt, dryRun } = fixture()
  const result = verifyTypedNativeSelection(scope, files)
  expect(
    parseAndReconcileCucumberDryRun(dryRun, receipt.selection, receipt.outputs.preflight.maxBytes)
      .selectedScenarioCount,
  ).toBe(1)
  expect(result).toMatchObject({
    expectedCase: receipt.selection.expectedCases[0],
    target: 'playwright',
    compiler: { id: 'appraise.native', version: '3' },
    planHash: 'sha256:eb7e89bcbccf45d47749aba040f3c527204c81e6cef26d917d545cb899301780',
    sourceHash: 'sha256:e12c53c24e615f8902f9c3ec8bc43525ffaea616d3f56df70e4a0244d177c582',
  })
  expect(result.selectedStepIds).toEqual(Array.from({ length: 11 }, (_, i) => 'qjstep_' + i))
  expect(result.approvedStepIds).toEqual(Array.from({ length: 11 }, (_, i) => 'm10-step-' + i))
})

it('rejects cross-project, cross-run, changed environment, selection, manifest, script and expected-case input', () => {
  const { scope, files } = fixture()
  for (const change of [
    { projectId: 'another-project' },
    { runId: 'another-run' },
    { testRunId: 'another-row' },
    { environmentId: 'another-env' },
    { baseUrl: scope.baseUrl + '/changed' },
    { hasCredentials: true },
    { browserEngine: 'WEBKIT' },
    { manifestHash: 'sha256:' + '0'.repeat(64) },
    { environmentSnapshotHash: 'sha256:' + '0'.repeat(64) },
  ]) {
    expect(() => verifyTypedNativeSelection({ ...scope, ...change }, files)).toThrow()
  }
  for (const change of [
    { expectedCases: Buffer.from('[]') },
    { script: Buffer.concat([files.script, Buffer.from('\n')]) },
  ]) {
    expect(() => verifyTypedNativeSelection(scope, { ...files, ...change })).toThrow()
  }
  scope.journey.selection[0]!.testCase.steps.reverse()
  expect(() => verifyTypedNativeSelection(scope, files)).toThrow(/frozen selection/)
})

it.each(['approval', 'expectation', 'plan', 'selection', 'compiler'] as const)(
  'rejects internally resealed %s substitution',
  kind => {
    const { scope, files, manifest, receipt } = fixture()
    if (kind === 'approval') receipt.nativeExecution.steps[1].approvedStepId = 'other'
    if (kind === 'expectation') receipt.nativeExecution.steps.at(-1).expected = 'invented'
    if (kind === 'plan') receipt.nativeExecution.planHash = 'sha256:' + 'a'.repeat(64)
    if (kind === 'selection') receipt.selection.tagExpression = '@unrelated'
    if (kind === 'compiler') receipt.nativeExecution.compiler.version = '2'
    if (kind === 'selection') {
      const i = receipt.command.preflightArgv.indexOf('--tags')
      receipt.command.preflightArgv[i + 1] = receipt.selection.tagExpression
    }
    files.commandReceiptJson = canonicalRuntimeCapsuleJson(receipt)
    const ref = manifest.files.find((entry: { role: string }) => entry.role === 'command-receipt')
    ref.hash = manifest.commandReceipt.hash = hashRuntimeCapsuleValue(receipt)
    ref.size = Buffer.byteLength(files.commandReceiptJson)
    files.manifestJson = canonicalRuntimeCapsuleJson(manifest)
    scope.manifestHash = hashRuntimeCapsuleValue(manifest)
    expect(() => verifyTypedNativeSelection(scope, files)).toThrow(/case set|recompiled|mapping/)
  },
)

it('refuses the retained v3 capsule with the current handler registry', () => {
  const { scope, files } = fixture()
  expect(() => verifyCurrentSelection(scope, files)).toThrow(/handler or version has not qualified/)
})
