import { constants as flags, promises as fs } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { randomUUID, createHash } from 'node:crypto'
import path from 'node:path'

export const digestBytes = (b: Buffer) => 'sha256:' + createHash('sha256').update(b).digest('hex')
const invalid = () => new Error('Destination changed or unavailable')
const absent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
export const outputFolder = 'appraise-tests'
async function readFile(file: string) {
  const stat = await fs.lstat(file).catch(e => {
    if (!absent(e)) throw e
  })
  if (!stat) return null
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256 * 1024) throw invalid()
  const handle = await fs.open(file, flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK)
  try {
    const opened = await handle.stat()
    if (opened.dev !== stat.dev || opened.ino !== stat.ino) throw invalid()
    const buffer = Buffer.alloc(stat.size + 1)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    if (bytesRead !== stat.size) throw invalid()
    const bytes = buffer.subarray(0, bytesRead)
    return { bytes, hash: digestBytes(bytes), identity: [stat.dev, stat.ino, stat.mtimeMs, stat.mode] }
  } finally {
    await handle.close()
  }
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

// Name the opened directory itself, so a later rename or link swap cannot
// redirect a write. macOS cannot resolve names below /dev/fd, but it opens
// a directory by device and inode, which the open handle keeps in use.
export async function anchorOf(handle: FileHandle, dest: string) {
  if (process.platform !== 'darwin') {
    const anchor = (process.platform === 'linux' ? '/proc/self/fd/' : '/dev/fd/') + handle.fd
    if ((await fs.realpath(anchor)) !== dest) throw invalid()
    return anchor
  }
  const opened = await handle.stat({ bigint: true })
  const anchor = `/.vol/${opened.dev}/${opened.ino}`
  for (const name of [dest, anchor]) {
    const found = await fs.lstat(name, { bigint: true })
    if (!found.isDirectory() || found.dev !== opened.dev || found.ino !== opened.ino) throw invalid()
  }
  if ((await fs.realpath(dest)) !== dest) throw invalid()
  return anchor
}

// Pin the directory during rename and link. Refuse writes where this
// platform does not expose an anchored directory.
export async function withOutput<T>(
  root: string,
  name: string,
  create: boolean,
  fn: (file: string | null) => Promise<T>,
) {
  if (!/^case-(?:[1-9]|1\d|20)\.(playwright|selenium)\.cjs$/.test(name)) throw invalid()
  const dest = await directory(root, create)
  if (!dest) return fn(null)
  const handle = await fs.open(dest, flags.O_DIRECTORY | flags.O_NOFOLLOW | flags.O_RDONLY)
  try {
    return await fn(path.join(await anchorOf(handle, dest), name))
  } finally {
    await handle.close()
  }
}
export async function destination(file: string | null) {
  const found = file ? await readFile(file) : null
  return { before: found?.hash ?? null, identity: found?.identity ?? null, bytes: found?.bytes ?? Buffer.alloc(0) }
}

async function install(file: string, temp: string, before: string | null) {
  // Move the reviewed file aside, check its bytes again and publish only
  // into a vacant path. Never replace an intervening writer's file.
  if (!before) return fs.link(temp, file)
  const saved = temp + '.original'
  await fs.rename(file, saved)
  try {
    if ((await readFile(saved))?.hash !== before) throw invalid()
    await fs.link(temp, file)
  } catch (error) {
    await fs.link(saved, file)
    await fs.unlink(saved)
    throw error
  }
  await fs.unlink(saved)
}

export async function publishSingle(file: string, source: Buffer, before: string | null) {
  const temp = path.join(path.dirname(file), '.export-' + randomUUID())
  await fs.writeFile(temp, source, { flag: 'wx', mode: 0o600 })
  try {
    if ((await readFile(temp))?.hash !== digestBytes(source)) throw invalid()
    await install(file, temp, before)
  } finally {
    await fs.unlink(temp)
  }
  const actual = await readFile(file)
  if (!actual?.bytes.equals(source)) throw invalid()
  return actual
}
