import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readlinkSync,
  readSync,
  realpathSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const maxFiles = 150000
const maxBytes = 4 * 1024 * 1024 * 1024

export function measureInstalledDependencies(root) {
  if (!lstatSync(root).isDirectory() || realpathSync(root) !== root) throw new Error('Unqualified installation root')
  const parts = [
    'node_modules',
    '.next/node_modules',
    'packages/appraisejs/node_modules',
    'packages/cucumber-runtime/node_modules',
    'packages/locator-picker-companion/node_modules',
  ]
  const inventory = createHash('sha256')
  const buffer = Buffer.alloc(128 * 1024)
  let fileCount = 0
  let bytes = 0
  const add = record => inventory.update(JSON.stringify(record) + '\n')
  const inDependencies = path => parts.some(part => path === part || path.startsWith(part + sep))
  function fileHash(path) {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || (bytes += stat.size) > maxBytes) throw new Error('Unqualified dependency file')
      const current = createHash('sha256')
      let offset = 0
      while (offset < stat.size) {
        const length = readSync(fd, buffer, 0, Math.min(buffer.length, stat.size - offset), offset)
        if (!length) throw new Error('Dependency changed while reading')
        current.update(buffer.subarray(0, length))
        offset += length
      }
      const last = fstatSync(fd)
      if (last.size !== stat.size || last.mtimeMs !== stat.mtimeMs || last.ctimeMs !== stat.ctimeMs)
        throw new Error('Dependency changed while reading')
      return current.digest('hex')
    } finally {
      closeSync(fd)
    }
  }
  function visit(path) {
    const absolute = join(root, path)
    const stat = lstatSync(absolute)
    if (++fileCount > maxFiles) throw new Error('Dependency inventory exceeds its bound')
    if (stat.isDirectory()) {
      add([path, 'directory'])
      for (const child of readdirSync(absolute).sort()) visit(join(path, child))
    } else if (stat.isSymbolicLink()) {
      const link = readlinkSync(absolute)
      const finalPath = relative(root, realpathSync(absolute))
      if (
        isAbsolute(link) ||
        !inDependencies(relative(root, resolve(dirname(absolute), link))) ||
        !inDependencies(finalPath)
      )
        throw new Error('Dependency link is outside approved roots')
      add([path, 'link', link])
    } else {
      add([path, 'file', stat.mode & 0o777, fileHash(absolute)])
    }
  }
  for (const part of parts) {
    const absolute = join(/* turbopackIgnore: true */ root, part)
    try {
      if (realpathSync(dirname(absolute)) !== dirname(absolute) || !lstatSync(absolute).isDirectory())
        throw new Error('Dependency root must be a real directory')
    } catch (error) {
      if (error.code !== 'ENOENT' || part === 'node_modules') throw error
      add([part, 'absent'])
      continue
    }
    visit(part)
  }
  add(['node-executable', process.platform, process.arch, process.version, fileHash(realpathSync(process.execPath))])
  return { sha256: inventory.digest('hex'), fileCount }
}
