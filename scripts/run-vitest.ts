#!/usr/bin/env tsx

import fs from 'node:fs'
import os from 'node:os'
import process from 'node:process'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { cucumberRuntimeReceiptIsCurrent } from './lib/cucumber-runtime-fingerprint.mjs'

function isUsableDirectory(directory: string | undefined): directory is string {
  if (!directory) {
    return false
  }

  try {
    fs.mkdirSync(directory, { recursive: true })
    fs.accessSync(directory, fs.constants.R_OK | fs.constants.W_OK)
    return true
  } catch {
    return false
  }
}

function getTempDirectory(): string | undefined {
  const envCandidates = [process.env.TMPDIR, process.env.TMP, process.env.TEMP]
  const fallbackCandidates =
    process.platform === 'win32' ? [os.tmpdir()] : ['/tmp', os.tmpdir(), '/var/tmp', '/usr/tmp']

  return [...envCandidates, ...fallbackCandidates].find(isUsableDirectory)
}

function getRequiredTempDirectory(): string {
  const tempDirectory = getTempDirectory()
  if (!tempDirectory) {
    console.error('Unable to find a writable temporary directory for Vitest.')
    process.exit(1)
  }
  return tempDirectory
}

function buildCucumberRuntime(env: NodeJS.ProcessEnv): void {
  const result = spawnSync('npm', ['run', 'build:cucumber-runtime'], {
    stdio: 'inherit',
    env,
    shell: process.platform === 'win32',
  })
  if (result.error) {
    console.error(result.error)
    process.exit(1)
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

function hasFreshCucumberRuntimeReceipt(env: NodeJS.ProcessEnv): boolean {
  const receiptPath = env.APPRAISE_CUCUMBER_RUNTIME_RECEIPT
  const repoRoot = fileURLToPath(new URL('../', import.meta.url))
  return cucumberRuntimeReceiptIsCurrent(repoRoot, receiptPath)
}

function runVitest(vitestEntry: string, env: NodeJS.ProcessEnv): number {
  const args = process.argv.slice(2)
  const reporter = fileURLToPath(new URL('./lib/validation-reporter.mjs', import.meta.url))
  if (!args.some(arg => arg === '--reporter' || arg.startsWith('--reporter='))) args.push('--reporter=default')
  const result = spawnSync(process.execPath, [vitestEntry, 'run', ...args, '--reporter=' + reporter], {
    stdio: 'inherit',
    env,
  })

  if (result.error) {
    console.error(result.error)
    process.exit(1)
  }

  return result.status ?? 1
}

function isUtilityOnly(env: NodeJS.ProcessEnv): boolean {
  // Only exact audited utility paths can omit runtime preparation. Broad filters,
  // options, custom configs and runtime suites retain the normal prerequisite.
  const utilities = new Set(['src/lib/pagination.test.ts', 'src/lib/test-run/log-tail-reader.test.ts'])
  const filters = process.argv.slice(2)
  return filters.length > 0 && filters.every(file => utilities.has(file)) && env.APPRAISE_PINNED_SOURCE_CUSTODY !== '1'
}

function main(): void {
  const tempDirectory = getRequiredTempDirectory()
  const vitestEntry = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url))
  const env = {
    ...process.env,
    TMPDIR: tempDirectory,
    TMP: tempDirectory,
    TEMP: tempDirectory,
  }

  if (isUtilityOnly(env)) {
    console.log('Focused utility validation: no Cucumber prerequisite.')
  } else if (!hasFreshCucumberRuntimeReceipt(env)) {
    buildCucumberRuntime(env)
  }
  process.exit(runVitest(vitestEntry, env))
}

main()
