import { execFileSync } from 'node:child_process'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import path from 'path'
import fs from 'fs-extra'
import os from 'os'
import { copyTemplate } from './copy-template.js'
import { patchPackageJsonScripts } from './install.js'

describe('CLI E2E', () => {
  let tempDir: string
  let destDir: string

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'create-appraisejs-e2e-'))
    destDir = path.join(tempDir, 'my-app')
  })

  afterEach(async () => {
    await fs.remove(tempDir)
  })

  it('reports the installed version without prompting and keeps npm project locks in sync', async () => {
    const { version } = await fs.readJson('package.json')
    const cli = path.resolve('dist/cli.js')
    const output = execFileSync(process.execPath, [cli, '--version'], { cwd: tempDir, encoding: 'utf8' })
    expect(output.trim()).toBe(version)
    expect(await fs.readdir(tempDir)).toEqual([])

    await copyTemplate(destDir, undefined, undefined, 'npm', 'starter')
    for (const directory of ['.', '../appraisejs', '../..', destDir]) {
      const manifest = await fs.readJson(path.join(directory, 'package.json'))
      const lock = await fs.readJson(path.join(directory, 'package-lock.json'))
      expect(manifest.version).toBe(version)
      expect(lock.version).toBe(version)
      expect(lock.packages['']).toMatchObject({ name: manifest.name, version })
      expect(lock.packages[''].dependencies).toEqual(manifest.dependencies)
      expect(lock.packages[''].devDependencies).toEqual(manifest.devDependencies)
    }
    for (const name of ['cucumber-runtime', 'locator-picker-companion']) {
      expect((await fs.readJson(path.join(destDir, 'packages', name, 'package.json'))).version).toBe(version)
    }
  })

  it.each([
    { flavor: 'starter', manager: 'pnpm', exec: 'pnpm exec ' },
    { flavor: 'blank', manager: 'bun', exec: 'bunx ' },
  ] as const)(
    'composes a usable $flavor project and rewrites its scripts for $manager',
    async ({ flavor, manager, exec }) => {
      await copyTemplate(destDir, undefined, undefined, manager, flavor)
      await patchPackageJsonScripts(destDir, manager)
      const exists = (file: string) => fs.pathExists(path.join(destDir, file))
      expect(await exists('.gitignore')).toBe(true)
      expect(await exists('prisma/dev.db')).toBe(true)
      expect(await exists('prisma/prisma/dev.db')).toBe(false)
      expect(await exists('automation/config/environments/environments.json')).toBe(true)
      expect(await exists('automation/mapping/locator-map.json')).toBe(true)
      if (flavor === 'starter') {
        expect(await exists('automation/steps/actions/generated/click.step.ts')).toBe(true)
      } else {
        expect(await exists('automation/steps')).toBe(false)
      }
      const { scripts } = await fs.readJson(path.join(destDir, 'package.json'))
      expect(scripts.launcher).toBe('node scripts/launcher.mjs')
      for (const file of [
        'scripts/launcher.mjs',
        'scripts/lib/launcher.mjs',
        'scripts/lib/shortcut.mjs',
        'scripts/start-local.mjs',
        'src/app/api/launcher/route.ts',
      ]) {
        expect(await fs.readFile(path.join(destDir, file), 'utf8')).toBe(
          await fs.readFile(path.resolve('../../', file), 'utf8'),
        )
      }
      expect(await exists('.appraisejs/launcher.id')).toBe(false)
      expect(scripts.setup).toContain(`${manager} run setup:db`)
      expect(scripts['generate-db-client']).toContain(`${exec}prisma generate`)
      expect(scripts['install-playwright']).toContain(`${exec}playwright install`)
      execFileSync(process.execPath, ['scripts/check-agent-harness.mjs'], { cwd: destDir })
    },
  )
})
