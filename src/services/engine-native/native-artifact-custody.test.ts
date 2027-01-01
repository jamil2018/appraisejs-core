import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { sealNativeArtifact, type EngineNativePlan, type NativeEngine } from '@/lib/engine-native/artifact'
import { preparePlaywrightArtifact } from '@/lib/engine-native/playwright'
import { prepareSeleniumArtifact } from '@/lib/engine-native/selenium'
import {
  captureNativeRunArtifacts,
  expectedNativeArtifactSteps,
  nativeArtifactManifestHash,
  validateNativeArtifactManifest,
} from './native-artifact-custody'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3n8AAAAASUVORK5CYII=',
  'base64',
)
const digest = (value: Buffer) => 'sha256:' + createHash('sha256').update(value).digest('hex')
const action = (id: string) => ({ id, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) })
const plan: EngineNativePlan = {
  cases: [
    {
      caseId: 'case',
      scenarioRevisionId: 'rev',
      title: 'Owned evidence',
      steps: [
        {
          stepId: 'open',
          operationId: 'browser.navigation.goto',
          version: '1',
          inputs: { url: '/owned' },
          action: action('browser.navigation.goto'),
        },
        {
          stepId: 'screen',
          operationId: 'browser.data.diagnostics.capture.page.screenshot',
          version: '1',
          inputs: { variableName: 'picture' },
          action: action('browser.data.diagnostics.capture.page.screenshot'),
        },
      ],
    },
  ],
}
const result = {
  cases: [
    {
      caseId: 'case',
      steps: [
        { stepId: 'open', status: 'passed' },
        { stepId: 'screen', status: 'passed' },
      ],
    },
  ],
}
function fixture(engine: NativeEngine) {
  const artifact = sealNativeArtifact({
    projectId: 'project',
    engine,
    plan,
    generated: engine === 'playwright' ? preparePlaywrightArtifact(plan) : prepareSeleniumArtifact(plan),
  })
  const artifactId = randomUUID()
  const fileName = 'capture.png'
  const relativePath =
    engine === 'playwright'
      ? 'test-results/case-owned/native-artifacts/' + artifactId + '/' + fileName
      : 'native-artifacts-aB12cD/' + artifactId + '/' + fileName
  const receipt = {
    caseId: 'case',
    stepId: 'screen',
    artifactId,
    kind: 'screenshot' as const,
    relativePath,
    fileName,
    size: png.length,
    sha256: digest(png),
  }
  return { artifact, receipt }
}

describe('native staged artifact custody', () => {
  it('requires a unique receipt for each actual passed reviewed producer; rejects forged paths and foreign/nonproducer steps', () => {
    const f = fixture('playwright')
    expect(expectedNativeArtifactSteps(f.artifact)).toEqual([{ caseId: 'case', stepId: 'screen', kind: 'screenshot' }])
    expect(validateNativeArtifactManifest(f.artifact, result, [f.receipt])).toEqual([f.receipt])
    for (const invalid of [
      [],
      [f.receipt, f.receipt],
      [{ ...f.receipt, stepId: 'open' }],
      [{ ...f.receipt, caseId: 'foreign' }],
      [{ ...f.receipt, relativePath: '../capture.png' }],
      [{ ...f.receipt, relativePath: f.receipt.relativePath.replace(f.receipt.artifactId, 'other') }],
      [{ ...f.receipt, fileName: 'CON.png' }],
      [{ ...f.receipt, kind: 'download' }],
      [{ ...f.receipt, size: 17 * 1024 * 1024 }],
    ])
      expect(() => validateNativeArtifactManifest(f.artifact, result, invalid)).toThrow()
    expect(
      validateNativeArtifactManifest(
        f.artifact,
        {
          cases: [
            {
              caseId: 'case',
              steps: [
                { stepId: 'open', status: 'passed' },
                { stepId: 'screen', status: 'error' },
              ],
            },
          ],
        },
        [],
      ),
    ).toEqual([])
  })
  it.skipIf(process.platform === 'win32').each(['playwright', 'selenium'] as const)(
    'reads exact %s staged bytes and does not enumerate unmanifested files',
    async engine => {
      const f = fixture(engine),
        root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'native-custody-')))
      try {
        const location = path.join(root, f.receipt.relativePath)
        await fs.mkdir(path.dirname(location), { recursive: true })
        await fs.writeFile(location, png)
        await fs.writeFile(path.join(root, 'unmanifested-secret-test.txt'), 'not part of receipt')
        const captured = await captureNativeRunArtifacts(root, f.artifact, result, [f.receipt])
        expect(captured.artifacts).toEqual([{ ...f.receipt, bytes: png }])
        expect(captured.manifestHash).toBe(nativeArtifactManifestHash([f.receipt]))
        await fs.appendFile(location, 'changed')
        await expect(captureNativeRunArtifacts(root, f.artifact, result, [f.receipt])).rejects.toThrow()
        await fs.unlink(location)
        const outside = path.join(root, 'outside')
        await fs.writeFile(outside, png)
        await fs.symlink(outside, location)
        await expect(captureNativeRunArtifacts(root, f.artifact, result, [f.receipt])).rejects.toThrow()
        await fs.unlink(location)
        await fs.link(outside, location)
        await expect(captureNativeRunArtifacts(root, f.artifact, result, [f.receipt])).rejects.toThrow()
      } finally {
        await fs.rm(root, { recursive: true, force: true })
      }
    },
  )
})
