import { execFileSync, spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, realpathSync, rmdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { launchLock, probeWorkspace, stopRequest, workspaceBinding } from './lib/launcher.mjs'
import { powershell, shortcut } from './lib/shortcut.mjs'

const root = realpathSync.native(fileURLToPath(new URL('../', import.meta.url)))
process.chdir(root)
const [action = 'open', expected] = process.argv.slice(process.argv[2] === '--' ? 3 : 2)
const log = '.appraisejs/launcher.log'

function start(url) {
  const fd = openSync(log, 'a', 0o600)
  try {
    const child = spawn(process.execPath, ['scripts/start-local.mjs', 'launch', '-p', '3000'], {
      cwd: root,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', fd, fd],
      env: {
        ...process.env,
        DATABASE_URL: url,
        PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH,
      },
    })
    child.unref()
    return child
  } finally {
    closeSync(fd)
  }
}

function claimStartup() {
  try {
    mkdirSync(launchLock)
    return true
  } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  }
}

async function startOnce(workspace, url) {
  if (!claimStartup()) return
  try {
    if (await probeWorkspace(workspace)) {
      rmdirSync(launchLock)
      return
    }
    const child = start(url)
    await new Promise((resolve, reject) => child.once('spawn', resolve).once('error', reject))
    return child
  } catch (error) {
    rmdirSync(launchLock)
    throw error
  }
}

function startupEnded(child) {
  return !existsSync(launchLock) || (child && (child.exitCode !== null || child.signalCode !== null))
}

async function startAndWait(workspace, url) {
  const child = await startOnce(workspace, url)
  const deadline = Date.now() + 60000
  while (Date.now() < deadline) {
    await delay(250)
    // Next can bind the port well before its first request finishes loading.
    if (await probeWorkspace(workspace, 3000, Math.max(1, deadline - Date.now()))) return
    if (startupEnded(child)) break
  }
  throw new Error(
    `Startup failed or timed out. Check ${log}. After a crash, confirm startup and the server have ended before clearing ${launchLock} and retrying.`,
  )
}

function browse(workspace) {
  const target = `http://127.0.0.1:3000/api/launcher?workspace=${workspace}`
  try {
    if (process.platform === 'win32') powershell(`Start-Process '${target}'`)
    else execFileSync(process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', [target])
  } catch {
    throw new Error(`Could not open the default browser. Open ${target} manually.`)
  }
  console.log(target)
}

function requestStop() {
  if (!existsSync(launchLock)) throw new Error('No launcher server here. Use Ctrl+C in the terminal for manual starts.')
  writeFileSync(stopRequest, '', { flag: 'wx' })
  console.log('Requested shutdown of the launcher server.')
}

function checkInstallation() {
  const binding = workspaceBinding(root, {})
  if (expected && expected !== binding.workspace)
    throw new Error('Project or database changed. Check the original workspace before repairing.')
  if (!existsSync('.next/BUILD_ID'))
    throw new Error('Missing production build. Complete setup or run npm run build first.')
  mkdirSync('.appraisejs', { recursive: true })
  return binding
}

async function openWorkspace() {
  const { workspace, url } = checkInstallation()
  if (!(await probeWorkspace(workspace))) await startAndWait(workspace, url)
  browse(workspace)
}

async function main() {
  const commands = {
    open: openWorkspace,
    stop: requestStop,
    install: () => shortcut('install', root, checkInstallation().workspace),
    remove: () => shortcut('remove', root),
  }
  if (!Object.hasOwn(commands, action)) throw new Error('Use launcher install, remove, open or stop.')
  await commands[action]()
}

main().catch(error => {
  console.error(`AppraiseJS: ${error.message}\nCheck the project and database at ${root}. Preserve your data.`)
  process.exitCode = 1
})
