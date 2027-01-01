import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { sealNativeArtifact, type EngineNativePlan, type NativeEngine } from '@/lib/engine-native/artifact'
import { preparePlaywrightArtifact } from '@/lib/engine-native/playwright'
import { prepareSeleniumArtifact } from '@/lib/engine-native/selenium'
import {
  inspectNativeProjectPackage,
  nativeProjectPackagePath,
  publishNativeProjectPackage,
} from './native-project-export-files'

const plan: EngineNativePlan = {
  cases: [
    {
      caseId: 'case',
      scenarioRevisionId: 'approved',
      title: 'Owned',
      steps: [
        {
          stepId: 'open',
          operationId: 'browser.navigation.goto',
          version: '1',
          inputs: { url: '/checkout' },
          action: { id: 'browser.navigation.goto', version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
        },
      ],
    },
  ],
}
const artifact = (engine: NativeEngine) =>
  sealNativeArtifact({
    projectId: 'project',
    engine,
    plan,
    generated: engine === 'playwright' ? preparePlaywrightArtifact(plan) : prepareSeleniumArtifact(plan),
  })
async function fixture(body: (root: string) => Promise<void>) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'native-project-export-')))
  try {
    await body(root)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}
describe.skipIf(process.platform === 'win32')('native reviewed project folder export', () => {
  it.each(['playwright', 'selenium'] as const)(
    'copies the exact %s files with no regeneration or replacement',
    async engine => {
      await fixture(async root => {
        const a = artifact(engine)
        const state = await inspectNativeProjectPackage(root, a)
        expect(state.before).toBeNull()
        expect(await fs.readdir(root)).toEqual([])
        const result = await publishNativeProjectPackage(root, a, state.before, state.rootIdentity)
        expect(result).toEqual({ result: 'Added', after: a.artifact.executableHash })
        const dir = path.join(root, nativeProjectPackagePath(a))
        for (const f of a.artifact.files)
          expect(await fs.readFile(path.join(dir, f.path))).toEqual(Buffer.from(f.source))
        const existing = await inspectNativeProjectPackage(root, a)
        expect(await publishNativeProjectPackage(root, a, existing.before, existing.rootIdentity)).toEqual({
          result: 'Unchanged',
          after: a.artifact.executableHash,
        })
        // An edited test must not get silently restored or re-exported into the same path.
        const target = path.join(dir, a.artifact.files.find(f => f.path.startsWith('tests/'))!.path)
        await fs.appendFile(target, '\n// user edit')
        await expect(inspectNativeProjectPackage(root, a)).rejects.toThrow()
        await expect(publishNativeProjectPackage(root, a, existing.before, existing.rootIdentity)).rejects.toThrow()
        expect(await fs.readFile(target, 'utf8')).toContain('// user edit')
      })
    },
  )
  it('refuses changed project inode, symlink output root and intervening package directories', async () => {
    await fixture(async root => {
      const a = artifact('playwright')
      const baseline = await inspectNativeProjectPackage(root, a)
      const outside = await fs.mkdtemp(path.join(root, 'outside-'))
      await fs.symlink(outside, path.join(root, 'appraise-tests'))
      await expect(publishNativeProjectPackage(root, a, null, baseline.rootIdentity)).rejects.toThrow()
      expect(await fs.readdir(outside)).toEqual([])
      await fs.unlink(path.join(root, 'appraise-tests'))
      await fs.mkdir(path.join(root, nativeProjectPackagePath(a)), { recursive: true })
      await fs.writeFile(path.join(root, nativeProjectPackagePath(a), 'untouched'), 'user')
      await expect(publishNativeProjectPackage(root, a, null, baseline.rootIdentity)).rejects.toThrow()
      expect(await fs.readFile(path.join(root, nativeProjectPackagePath(a), 'untouched'), 'utf8')).toBe('user')
      await expect(publishNativeProjectPackage(root, a, null, ['wrong', 'inode'])).rejects.toThrow()
    })
  })
  it('never overwrites edited path or follows a symlink/hardlink in an existing package', async () => {
    await fixture(async root => {
      const a = artifact('selenium')
      const baseline = await inspectNativeProjectPackage(root, a)
      await publishNativeProjectPackage(root, a, null, baseline.rootIdentity)
      const dir = path.join(root, nativeProjectPackagePath(a))
      const target = path.join(dir, a.artifact.files[0].path)
      const bytes = await fs.readFile(target)
      const outside = path.join(root, 'outside')
      await fs.writeFile(outside, bytes)
      await fs.unlink(target)
      await fs.symlink(outside, target)
      await expect(inspectNativeProjectPackage(root, a)).rejects.toThrow()
      expect(await fs.readFile(outside)).toEqual(bytes)
      await fs.unlink(target)
      await fs.link(outside, target)
      await expect(inspectNativeProjectPackage(root, a)).rejects.toThrow()
      expect(await fs.readFile(outside)).toEqual(bytes)
    })
  })
})
