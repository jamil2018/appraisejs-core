import fs from 'fs-extra'
import path from 'path'
import os from 'os'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi } from 'vitest'
import { getInstallCommand, getPlaywrightInstallCommand, patchPackageJsonScripts, runSetup } from './install.js'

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
      const { scripts, appraiseNativeReviewOnly } = await fs.readJson(manifest)
      const run = `${manager} run`
      const setup = `${run} install-dependencies && ${run} setup:db && ${run} build:local && ${run} protect-seeded-files`
      expect(scripts).toMatchObject({
        'install-dependencies': install,
        setup,
        'setup:full': setup,
        'appraisejs:setup': `${run} setup`,
        'appraisejs:sync': `${run} sync-step-definitions`,
        'build:local': appraiseNativeReviewOnly
          ? `node scripts/check-native-review-readiness.mjs && ${run} generate-db-client && ${run} build:locator-picker-companion && next build`
          : `${run} generate-db-client && ${run} build:cucumber-runtime && ${run} build:locator-picker-companion && next build`,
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

it('isolates setup from the parent database and npm exec package without changing the shell', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-setup-'))
  try {
    await fs.writeJson(path.join(dir, 'package.json'), {
      scripts: { setup: 'node check.cjs' },
    })
    await fs.writeFile(
      path.join(dir, 'check.cjs'),
      'if (Object.keys(process.env).some(key => /^(DATABASE_URL|npm_config_package)$/i.test(key))) process.exit(1)',
    )
    vi.stubEnv('DATABASE_URL', 'file:./other-app.db')
    vi.stubEnv('npm_config_package', './create-appraisejs-1.0.0.tgz')
    await runSetup(dir, 'npm', [])
    expect(process.env.DATABASE_URL).toBe('file:./other-app.db')
    expect(process.env.npm_config_package).toBe('./create-appraisejs-1.0.0.tgz')
  } finally {
    vi.unstubAllEnvs()
    await fs.remove(dir)
  }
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
