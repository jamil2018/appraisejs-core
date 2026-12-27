import { fork } from 'node:child_process'
import { constants as flags, promises as fs } from 'node:fs'
import path from 'node:path'
import * as io from './project-export-io.mjs'

export { digestBytes } from './project-export-io.mjs'
export const outputFolder = 'appraise-tests'
const invalid = () => new Error('Destination changed or unavailable')
const absent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
type MacFile = { directory: string; name: string; fd: number }
type Output = string | MacFile
type Write = { source: Buffer; before: string | null }

// Darwin's /dev/fd entries cannot be traversed as directories. Inherit the
// open directory and compare it to a private cwd before touching any file.
function macFile(file: MacFile): ReturnType<typeof io.destination>
function macFile(file: MacFile, write: Write): ReturnType<typeof io.publishSingle>
function macFile({ directory, name, fd }: MacFile, write?: Write) {
  type Result = Awaited<ReturnType<typeof io.destination | typeof io.publishSingle>>
  return new Promise<Result>((resolve, reject) => {
    const helper = path.join(
      /* turbopackIgnore: true */ process.cwd(),
      'src/services/coordinator/project-export-macos.mjs',
    )
    const child = fork(/* turbopackIgnore: true */ helper, [], {
      cwd: directory,
      env: { NODE_ENV: 'production' },
      execArgv: [],
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc', fd],
      timeout: 3000,
    })
    let result: Result | undefined
    child.once('message', (value: Result) => {
      result = value
    })
    child.once('error', reject)
    child.once('close', code => (code === 0 && result ? resolve(result) : reject(invalid())))
    child.send({ directory, name, write })
  })
}

export function destination(file: Output | null) {
  return file && typeof file !== 'string' ? macFile(file) : io.destination(file)
}

export function publishSingle(file: Output, source: Buffer, before: string | null) {
  return typeof file === 'string' ? io.publishSingle(file, source, before) : macFile(file, { source, before })
}

async function directory(root: string, create: boolean) {
  if (!path.isAbsolute(root) || root === path.parse(root).root || (await fs.realpath(root)) !== root) throw invalid()
  const dest = path.join(root, outputFolder)
  if (create)
    await fs.mkdir(dest, { mode: 0o700 }).catch(e => {
      if (e.code !== 'EEXIST') throw e
    })
  const stat = await fs.lstat(dest).catch(e => {
    if (!absent(e)) throw e
  })
  if (!stat) return null
  if (!stat.isDirectory() || (await fs.realpath(dest)) !== dest) throw invalid()
  return dest
}

// Pin the directory during rename and link. Refuse writes where this
// platform does not expose an anchored directory descriptor.
export async function withOutput<T>(
  root: string,
  name: string,
  create: boolean,
  fn: (file: Output | null) => Promise<T>,
) {
  if (!io.isOutputName(name)) throw invalid()
  const dest = await directory(root, create)
  if (!dest) return fn(null)
  const handle = await fs.open(dest, flags.O_DIRECTORY | flags.O_NOFOLLOW | flags.O_RDONLY)
  try {
    if (process.platform === 'darwin') return await fn({ directory: dest, name, fd: handle.fd })
    const anchor = process.platform === 'linux' ? '/proc/self/fd/' + handle.fd : '/dev/fd/' + handle.fd
    if ((await fs.realpath(anchor)) !== dest) throw invalid()
    return await fn(path.join(anchor, name))
  } finally {
    await handle.close()
  }
}
