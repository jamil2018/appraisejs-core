import fs from 'fs-extra'
import path from 'path'
import os from 'os'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'
import {
  formatDirectoryArgument,
  getInstallCommand,
  getPlaywrightInstallCommand,
  patchPackageJsonScripts,
} from './install.js'

const template = fileURLToPath(new URL('../templates/base/package.json', import.meta.url))

describe('patchPackageJsonScripts', () => {
  it.each([
    ['npm', 'npm install --legacy-peer-deps', 'npx'],
    ['pnpm', 'pnpm install', 'pnpm exec'],
    ['yarn', 'yarn install', 'yarn run'],
    ['bun', 'bun install', 'bunx'],
  ] as const)('rewrites the bundled project scripts for %s', async (manager, install, exec) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'create-appraisejs-patch-'))
    const manifest = path.join(dir, 'package.json')
    try {
      await fs.copyFile(template, manifest)
      await patchPackageJsonScripts(dir, manager)
      const { scripts } = await fs.readJson(manifest)
      const run = `${manager} run`
      const setup = `${run} install-dependencies && ${run} setup:db && ${run} build:local && ${run} protect-seeded-files`
      expect(scripts).toMatchObject({
        'install-dependencies': install,
        setup,
        'setup:full': setup,
        'appraisejs:setup': `${run} setup`,
        'appraisejs:sync': `${run} sync-step-definitions`,
        'build:local': `${run} generate-db-client && ${run} build:cucumber-runtime && ${run} build:locator-picker-companion && next build`,
        'protect-seeded-files': `${exec} tsx scripts/protect-seeded-files.ts`,
        'setup-env': `${exec} tsx scripts/setup-env.ts`,
        'generate-db-client': `${exec} prisma generate --schema prisma/schema.prisma`,
        'migrate-db': 'node scripts/migrate-compatible.mjs',
        'install-playwright': `${exec} playwright install`,
        'setup:db': `${run} setup-env && ${run} generate-db-client && ${run} migrate-db && ${run} sync-step-definitions`,
        'sync-step-definitions': 'node --import tsx scripts/sync-step-definitions.ts',
      })
    } finally {
      await fs.remove(dir)
    }
  })

  it('no-ops when package.json does not exist', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'create-appraisejs-noop-'))
    try {
      await patchPackageJsonScripts(dir, 'yarn')
      await expect(fs.pathExists(path.join(dir, 'package.json'))).resolves.toBe(false)
    } finally {
      await fs.remove(dir).catch(() => {})
    }
  })
})

describe('getInstallCommand', () => {
  it.each(['npm', 'pnpm', 'yarn', 'bun'] as const)('returns the setup invocation for %s', manager => {
    expect(getInstallCommand(manager)).toEqual({ command: manager, args: ['run', 'setup'] })
  })

  it('returns package-manager specific playwright install commands', () => {
    expect(getPlaywrightInstallCommand('npm', ['chromium', 'firefox'])).toEqual({
      command: 'npm',
      args: ['run', 'install-playwright', '--', 'chromium', 'firefox'],
    })
    expect(getPlaywrightInstallCommand('pnpm', [])).toEqual({
      command: 'pnpm',
      args: ['run', 'install-playwright', '--'],
    })
  })
})

it('prints one literal directory argument for the generated project', () => {
  expect(formatDirectoryArgument('./my-app')).toBe('./my-app')
  expect(formatDirectoryArgument('./starter with spaces')).toBe("'./starter with spaces'")
  expect(formatDirectoryArgument("./user's app", 'darwin')).toBe(`'./user'"'"'s app'`)
  expect(formatDirectoryArgument("./user's app", 'win32')).toBe("'./user''s app'")
})
