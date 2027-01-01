import { existsSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

/** Ensure the local managed-execution package exists before the web and MCP
 * servers accept work. Published packages already include this build output. */
export function ensureCucumberRuntimeReadiness(npmCommand, options = {}) {
  const cwd = options.cwd ?? process.cwd()
  const requiredFiles = ['index.js', 'hooks.js'].map(file =>
    path.join(cwd, 'packages', 'cucumber-runtime', 'dist', file),
  )
  const filesExist = () => requiredFiles.every(options.existsSync ?? existsSync)
  if (filesExist()) return { built: false, requiredFiles }

  const result = (options.spawnSync ?? spawnSync)(npmCommand, ['run', 'build:cucumber-runtime'], {
    cwd,
    env: options.env ?? process.env,
    stdio: options.stdio ?? 'inherit',
    // Windows only runs npm.cmd through a shell. The arguments are fixed strings.
    shell: process.platform === 'win32',
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Cucumber runtime readiness failed with code ${result.status ?? 1}.`)
  if (!filesExist()) throw new Error(`Cucumber runtime readiness did not produce ${requiredFiles.join(' and ')}.`)
  return { built: true, requiredFiles }
}

/** Native preview is explicitly opted in. Do not build a legacy executable merely
 * to serve the native source review, native execution or historical report reader. */
export function ensureSelectedRuntimeReadiness(npmCommand, options = {}) {
  const env = options.env ?? process.env
  if (env.APPRAISE_ENGINE_NATIVE_REVIEW !== '1')
    return { mode: 'legacy', ...ensureCucumberRuntimeReadiness(npmCommand, options) }
  const cwd = options.cwd ?? process.cwd()
  const requiredFiles = [
    'scripts/engine-native-browser-bridge.mjs',
    'scripts/owned-process-supervisor.mjs',
    'src/lib/engine-native/artifact.ts',
    'src/lib/engine-native/playwright.ts',
    'src/lib/engine-native/selenium.ts',
  ].map(file => path.join(cwd, file))
  if (!requiredFiles.every(options.existsSync ?? existsSync))
    throw new Error('The native engine source or owned browser lifecycle helper is missing.')
  return { mode: 'native', built: false, requiredFiles }
}
