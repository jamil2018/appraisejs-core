#!/usr/bin/env node

import { spawn } from 'node:child_process'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { attachLauncher, workspaceBinding } from './lib/launcher.mjs'

import { resolveLocalNextArgs } from './lib/local-startup.mjs'
import { ensureBuiltInStepDefinitionReadiness } from './lib/built-in-readiness.mjs'
import { ensureSelectedRuntimeReadiness } from './lib/runtime-readiness.mjs'
import { ensureOperationHandlerSourceCurrent } from './lib/operation-handler-source-readiness.mjs'
import { assertDatabaseCompatibility } from './lib/database-compatibility.mjs'

const [mode = '', ...args] = process.argv.slice(2)
const nextBin = path.join(process.cwd(), 'node_modules', 'next', 'dist', 'bin', 'next')

const launched = mode === 'launch'
try {
  const observeStop = launched ? attachLauncher() : undefined
  const manifest = JSON.parse(readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'))
  if (manifest.appraiseNativeReviewOnly === true) {
    process.env.APPRAISE_ENGINE_NATIVE_REVIEW = '1'
    process.env.APPRAISE_ENGINE_NATIVE_INDEPENDENT_TARGETS = '1'
    process.env.APPRAISE_NATIVE_PACKAGE_NO_CUCUMBER = '1'
    if (process.platform === 'win32') process.env.APPRAISE_NATIVE_WINDOWS_QUALIFICATION = '1'
  }
  await assertDatabaseCompatibility()
  ensureOperationHandlerSourceCurrent()
  ensureSelectedRuntimeReadiness(process.platform === 'win32' ? 'npm.cmd' : 'npm')
  ensureBuiltInStepDefinitionReadiness(process.platform === 'win32' ? 'npm.cmd' : 'npm')
  // Keep Next bound to the SQLite file that passed the startup guard.
  const { workspace, url } = workspaceBinding(process.cwd(), process.env)
  const child = spawn(process.execPath, [nextBin, ...resolveLocalNextArgs(launched ? 'start' : mode, args)], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      DATABASE_URL: url,
      APPRAISE_LAUNCH_WORKSPACE: workspace,
      ENVIRONMENT: process.env.ENVIRONMENT ?? 'local',
    },
    stdio: 'inherit',
  })
  observeStop?.(child)
  const forward = signal => child.kill(signal)
  process.once('SIGINT', forward)
  process.once('SIGTERM', forward)
  child.once('error', error => {
    console.error(error.message)
    process.exitCode = 1
  })
  child.once('exit', (code, signal) => {
    process.exitCode = code ?? (signal ? 1 : 0)
  })
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
