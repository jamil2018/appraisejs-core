#!/usr/bin/env node
import { createRequire } from 'node:module'
import path from 'path'
import { spawnSync } from 'node:child_process'
import { confirm } from '@inquirer/prompts'
import { runPrompts, type PlaywrightBrowser } from './prompts.js'
import { createProject } from './create-project.js'
import { getInstallCommand } from './install.js'
import { parseCliArgs } from './cli-args.js'
import type { TemplateId } from './template-catalog.js'

function formatBrowserInstallStep(packageManager: string, browsers: PlaywrightBrowser[]): string | null {
  if (browsers.length === 0) {
    return null
  }

  return `${packageManager} run install-playwright -- ${browsers.join(' ')}`
}

export function getSuccessMessageLines(
  targetDir: string,
  template: TemplateId,
  packageManager: string,
  didInstall: boolean,
  playwrightBrowsers: PlaywrightBrowser[],
): string[] {
  const relativePath = path.relative(process.cwd(), targetDir)
  const location = relativePath.startsWith('..') ? targetDir : `./${relativePath}`
  const cdPath = /\s/.test(location) ? `"${location}"` : location
  const browserInstallStep = formatBrowserInstallStep(packageManager, playwrightBrowsers)
  const lines = [
    '\n\u2713 Appraise app created successfully!\n',
    `  Location: ${targetDir}\n`,
    `  Template: ${template}\n`,
    '  Next steps:\n',
  ]

  if (process.env.DATABASE_URL !== undefined) {
    lines.push('  Clear DATABASE_URL in your shell before running project commands to use this project’s database.\n')
  }
  const pm = packageManager as 'npm' | 'pnpm' | 'yarn' | 'bun'
  if (!didInstall) {
    const { command, args } = getInstallCommand(pm)
    lines.push(`  1. cd ${cdPath}`)
    lines.push(`  2. ${command} ${args.join(' ')}`)
    if (browserInstallStep) {
      lines.push(`  3. ${browserInstallStep}`)
      lines.push(`  4. ${pm} run start\n`)
    } else {
      lines.push(`  3. ${pm} run start\n`)
    }
  } else {
    lines.push(`  1. cd ${cdPath}`)
    lines.push(`  2. ${pm} run start\n`)
  }
  if (packageManager === 'npm' && !process.argv.some(arg => arg.startsWith('--with-agent')))
    lines.push('  Optional local CLI and MCP configuration: npm run setup:agent -- --install')
  lines.push('  See README.md in the project for more details.\n')
  return lines
}

function printSuccessMessage(
  targetDir: string,
  template: TemplateId,
  packageManager: string,
  didInstall: boolean,
  playwrightBrowsers: PlaywrightBrowser[],
): void {
  for (const line of getSuccessMessageLines(targetDir, template, packageManager, didInstall, playwrightBrowsers)) {
    console.log(line)
  }
}

function installAgent(choice: true | string, directory: string, automatic: boolean, manager: string) {
  if (!automatic || manager !== 'npm') {
    console.log('Agent installation needs automatic npm setup. See README.md for optional local CLI setup.')
    return
  }
  const archive = choice === true ? [] : [path.resolve(choice)]
  const result = spawnSync(
    process.execPath,
    ['scripts/print-agent-config.mjs', '--scaffold', '--install', ...archive],
    {
      cwd: directory,
      stdio: 'inherit',
      env: Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !/^(DATABASE_URL|npm_config_package)$/i.test(key)),
      ),
    },
  )
  if (result.status !== 0) {
    console.error('Web setup completed. Optional CLI setup failed. See README.md to retry.')
    process.exitCode = 1
  }
}

async function main(): Promise<void> {
  if (process.argv.includes('--version') || process.argv.includes('-V')) {
    const { version } = createRequire(import.meta.url)('../package.json') as { version: string }
    console.log(version)
    return
  }
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('Usage: create-appraisejs [--template starter|blank] [--with-agent[=local-cli.tgz]] [--version]')
    return
  }

  console.log('\n  Create Appraise\n')
  const cwd = process.cwd()

  let cliOptions
  let answers
  try {
    cliOptions = parseCliArgs(process.argv.slice(2))
    answers = await runPrompts(cwd, cliOptions)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('\n\u2717', message)
    process.exit(1)
  }

  const { directory, template, packageManager, runInstall: shouldRunInstall, playwrightBrowsers } = answers

  try {
    await createProject({ directory, template, packageManager, runInstall: shouldRunInstall, playwrightBrowsers })
    if (cliOptions.withAgent) installAgent(cliOptions.withAgent, directory, shouldRunInstall, packageManager)
    printSuccessMessage(directory, template, packageManager, shouldRunInstall, playwrightBrowsers)
    if (process.platform === 'darwin' || process.platform === 'win32') {
      console.log(
        `  Use ${packageManager} run launcher -- install to add or repair a shortcut, or replace install with remove to delete it.\n`,
      )
      if (
        shouldRunInstall &&
        (await confirm({
          message: `Add an AppraiseJS shortcut to your ${process.platform === 'darwin' ? 'Applications folder' : 'Start menu'} to start this project and open it in your browser?`,
          default: false,
        }))
      ) {
        const result = spawnSync(process.execPath, ['scripts/launcher.mjs', 'install'], {
          cwd: directory,
          stdio: 'inherit',
        })
        if (result.status !== 0)
          console.warn('Shortcut setup failed. Your project is ready. Use the start command above.')
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('\n\u2717', message)
    process.exit(1)
  }
}

main()
