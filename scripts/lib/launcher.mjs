import { createHash } from 'node:crypto'
import { existsSync, realpathSync, statSync, watch, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import path from 'node:path'
import { databaseCompatibilityUrl } from './database-compatibility.mjs'

export const launchLock = '.appraisejs/launcher.lock'
export const stopRequest = path.join(launchLock, 'stop')

// Fingerprint the actual installation and SQLite file, not a package name,
// port, coordinator credential or reusable value copied with the directory.
export function workspaceBinding(cwd, env) {
  const { databasePath, url } = databaseCompatibilityUrl(cwd, env)
  const identity = [cwd, databasePath].map(file => {
    const stat = statSync(file, { bigint: true })
    return [realpathSync.native(file), String(stat.dev), String(stat.ino)]
  })
  return { url, workspace: createHash('sha256').update(JSON.stringify(identity)).digest('hex') }
}

// Only the supervisor that claimed this lock can handle a local stop request.
// Signal its live child handle, never a PID read from disk or inferred from a port.
export function attachLauncher() {
  const owner = path.join(launchLock, 'owner')
  writeFileSync(owner, '', { flag: 'wx' })
  process.once('exit', () => {
    rmSync(stopRequest, { force: true })
    rmSync(owner, { force: true })
    rmdirSync(launchLock)
  })
  let server
  const stop = () => {
    if (server && !server.killed && existsSync(stopRequest)) server.kill('SIGTERM')
  }
  const watcher = watch(launchLock, { persistent: false }, stop)
  watcher.on('error', error => console.error('Launcher stop unavailable:', error.message))
  return child => {
    server = child
    child.once('exit', () => watcher.close())
    stop()
  }
}

// Only a refused connection permits startup. No redirects, proxies or credentials.
export function probeWorkspace(workspace, port = 3000, timeout = 30_000) {
  return new Promise((resolve, reject) => {
    const occupied = new Error(
      `Cannot verify this workspace on 127.0.0.1:${port}. Check which app owns the port, close it if appropriate and retry. Nothing was stopped.`,
    )
    const req = request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/api/launcher',
        method: 'HEAD',
        agent: false,
        signal: AbortSignal.timeout(timeout),
      },
      response => {
        response.resume()
        if (response.statusCode === 204 && response.headers['x-appraise-workspace'] === workspace) resolve(true)
        else reject(occupied)
      },
    )
    req.once('error', error => {
      if (error.code === 'ECONNREFUSED') resolve(false)
      else reject(occupied)
    })
    req.end()
  })
}
