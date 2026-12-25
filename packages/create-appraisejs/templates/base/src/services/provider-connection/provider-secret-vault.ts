import { execFile } from 'node:child_process'
import { timingSafeEqual } from 'node:crypto'
import { Entry } from '@napi-rs/keyring'

export type ProviderSecretVault = {
  checkDefaultKeychain?(): Promise<void>
  read(id: string): Promise<Buffer | undefined>
  create(id: string, secret: Buffer): Promise<void>
  remove(id: string): Promise<void>
}

const service = 'com.appraisejs.provider-secret'
const macSecurity = '/usr/bin/security'
const linuxSecretTool = '/usr/bin/secret-tool'
const secretPattern = /^[0-9a-f]{64}$/
const identifierPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function unavailable() {
  return new Error('The operating system credential vault is unavailable.')
}

function invoke(tool: string, args: string[], input?: string) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'production', PATH: '/usr/bin:/bin', LC_ALL: 'C' }
    if (tool === linuxSecretTool) {
      env.HOME = process.env.HOME
      env.DBUS_SESSION_BUS_ADDRESS = process.env.DBUS_SESSION_BUS_ADDRESS
      env.XDG_RUNTIME_DIR = process.env.XDG_RUNTIME_DIR
    }
    const child = execFile(
      tool,
      args,
      { env, encoding: 'utf8', timeout: 12_000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 },
      (error, stdout, stderr) => {
        if (!error) resolve({ code: 0, stdout, stderr })
        else if (typeof error.code === 'number' && !error.killed) resolve({ code: error.code, stdout, stderr })
        else reject(unavailable())
      },
    )
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(input)
  })
}

// Windows Credential Manager encrypts each entry for the signed-in Windows account.
// The key goes straight to the system API, so no child process ever sees it.
function windowsEntry<T>(id: string, run: (entry: Entry) => T): T {
  try {
    return run(new Entry(service, id))
  } catch {
    throw unavailable()
  }
}

function validateId(id: string) {
  if (!identifierPattern.test(id)) throw unavailable()
}

function readWindows(id: string) {
  const stored = windowsEntry(id, entry => entry.getPassword())
  if (stored === null) return undefined
  if (!secretPattern.test(stored)) throw unavailable()
  return Buffer.from(stored, 'hex')
}

async function read(id: string) {
  validateId(id)
  return process.platform === 'win32' ? readWindows(id) : readUnix(id)
}

async function readUnix(id: string) {
  const mac = process.platform === 'darwin'
  if (!mac && process.platform !== 'linux') throw unavailable()
  const reply = mac
    ? await invoke(macSecurity, ['find-generic-password', '-s', service, '-a', id, '-w'])
    : await invoke(linuxSecretTool, ['lookup', 'service', service, 'account', id])
  if (mac ? reply.code === 44 : reply.code === 1 && reply.stderr.trim() === '') return undefined
  const secret = reply.stdout.trim()
  if (reply.code !== 0 || !secretPattern.test(secret)) throw unavailable()
  return Buffer.from(secret, 'hex')
}

async function create(id: string, secret: Buffer) {
  validateId(id)
  if (secret.length !== 32) throw unavailable()
  const existing = await read(id)
  if (existing) {
    existing.fill(0)
    throw unavailable()
  }
  const encoded = secret.toString('hex')
  if (process.platform === 'win32') windowsEntry(id, entry => entry.setPassword(encoded))
  else {
    // security's interactive command mode reads its arguments from stdin.
    // The key never appears in the child process arguments or environment.
    const reply =
      process.platform === 'darwin'
        ? await invoke(macSecurity, ['-q', '-i'], `add-generic-password -s ${service} -a ${id} -w ${encoded}\n`)
        : await invoke(
            linuxSecretTool,
            ['store', '--label=AppraiseJS provider key', 'service', service, 'account', id],
            encoded,
          )
    if (reply.code !== 0) throw unavailable()
  }
  const stored = await read(id)
  if (!stored) throw unavailable()
  try {
    if (!timingSafeEqual(stored, secret)) throw unavailable()
  } finally {
    stored.fill(0)
  }
}

async function remove(id: string) {
  validateId(id)
  if (process.platform === 'win32') {
    windowsEntry(id, entry => entry.getPassword() !== null && entry.deletePassword())
    return
  }
  const mac = process.platform === 'darwin'
  if (!mac && process.platform !== 'linux') throw unavailable()
  const reply = mac
    ? await invoke(macSecurity, ['delete-generic-password', '-s', service, '-a', id])
    : await invoke(linuxSecretTool, ['clear', 'service', service, 'account', id])
  if (reply.code !== 0 && !(mac ? reply.code === 44 : reply.code === 1 && reply.stderr.trim() === ''))
    throw unavailable()
}

// A default path may be discoverable even when the process cannot open the
// keychain. Query settings only. Success does not imply permission to add an item.
async function checkDefaultKeychain() {
  const reply = await invoke(macSecurity, ['show-keychain-info'])
  if (reply.code !== 0) throw unavailable()
}

export const providerSecretVault: ProviderSecretVault = {
  read,
  create,
  remove,
  ...(process.platform === 'darwin' ? { checkDefaultKeychain } : {}),
}
