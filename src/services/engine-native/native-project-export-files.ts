import { constants as flags, promises as fs } from 'node:fs'
import path from 'node:path'
import type { NativeArtifact, SealedNativeArtifact } from '@/lib/engine-native/artifact'
import { anchorOf, digestBytes, outputFolder } from '@/services/coordinator/project-export-file'

type Pinned = { anchor: string; dest: string }
type File = NativeArtifact['files'][number]
type Tree = Map<string, File | Tree>
const invalid = () => Error('Native project destination changed or contains unreviewed files.')
const absent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'

function contentTree(artifact: SealedNativeArtifact): Tree {
  const root: Tree = new Map()
  for (const file of artifact.artifact.files) {
    const parts = file.path.split('/')
    let current = root
    for (const part of parts.slice(0, -1)) {
      const found = current.get(part)
      if (found && !(found instanceof Map)) throw invalid()
      const next = found ?? new Map<string, File | Tree>()
      current.set(part, next)
      current = next
    }
    const name = parts.at(-1)!
    if (current.has(name)) throw invalid()
    current.set(name, file)
  }
  return root
}
export function nativeProjectPackageName(artifact: SealedNativeArtifact) {
  const name = 'native-' + artifact.artifact.engine + '-' + artifact.artifactHash.slice(7)
  if (!/^native-(playwright|selenium)-[a-f0-9]{64}$/.test(name)) throw invalid()
  return name
}
export function nativeProjectPackagePath(artifact: SealedNativeArtifact) {
  return outputFolder + '/' + nativeProjectPackageName(artifact)
}

async function withRoot<T>(root: string, visit: (dir: Pinned, identity: string[]) => Promise<T>) {
  if (!path.isAbsolute(root) || root === path.parse(root).root || (await fs.realpath(root)) !== root) throw invalid()
  const initial = await fs.lstat(root, { bigint: true })
  if (!initial.isDirectory()) throw invalid()
  const handle = await fs.open(root, flags.O_DIRECTORY | flags.O_NOFOLLOW | flags.O_RDONLY)
  try {
    const opened = await handle.stat({ bigint: true })
    if (opened.ino !== initial.ino || opened.dev !== initial.dev) throw invalid()
    const dir = { anchor: await anchorOf(handle, root), dest: root }
    const result = await visit(dir, [String(opened.dev), String(opened.ino)])
    if ((await fs.realpath(dir.anchor)) !== root) throw invalid()
    return result
  } finally {
    await handle.close()
  }
}

async function child<T>(parent: Pinned, name: string, create: boolean, visit: (dir: Pinned | null) => Promise<T>) {
  if (!/^[A-Za-z0-9._-]+$/.test(name) || ['.', '..'].includes(name)) throw invalid()
  const alias = path.join(parent.anchor, name)
  const dest = path.join(parent.dest, name)
  // No recursive mkdir and no EEXIST fallback: a concurrently created
  // destination is not the directory this export owns.
  if (create) await fs.mkdir(alias, { mode: 0o700 })
  const stat = await fs.lstat(alias).catch(e => {
    if (!absent(e)) throw e
  })
  if (!stat) return visit(null)
  if (!stat.isDirectory() || (await fs.realpath(alias)) !== dest) throw invalid()
  const handle = await fs.open(alias, flags.O_DIRECTORY | flags.O_NOFOLLOW | flags.O_RDONLY)
  try {
    const opened = await handle.stat()
    if (opened.ino !== stat.ino || opened.dev !== stat.dev) throw invalid()
    return await visit({ anchor: await anchorOf(handle, dest), dest })
  } finally {
    await handle.close()
  }
}

async function verifyFile(dir: Pinned, name: string, expected: File) {
  const alias = path.join(dir.anchor, name)
  const stat = await fs.lstat(alias)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size !== expected.size) throw invalid()
  const handle = await fs.open(alias, flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK)
  try {
    const opened = await handle.stat()
    if (opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size !== expected.size) throw invalid()
    const bytes = Buffer.alloc(expected.size + 1)
    let offset = 0
    do {
      const read = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (!read.bytesRead) break
      offset += read.bytesRead
    } while (offset < bytes.length)
    const actual = await handle.stat()
    if (
      offset !== expected.size ||
      actual.size !== expected.size ||
      digestBytes(bytes.subarray(0, offset)) !== expected.hash
    )
      throw invalid()
    const current = await fs.lstat(alias)
    if (
      current.ino !== actual.ino ||
      current.dev !== actual.dev ||
      current.nlink !== 1 ||
      current.mtimeMs !== actual.mtimeMs
    )
      throw invalid()
  } finally {
    await handle.close()
  }
}

async function verifyTree(dir: Pinned, tree: Tree) {
  const first = (await fs.readdir(dir.anchor)).sort()
  const wanted = [...tree.keys()].sort()
  if (JSON.stringify(first) !== JSON.stringify(wanted)) throw invalid()
  for (const [name, item] of tree) {
    if (item instanceof Map)
      await child(dir, name, false, async sub => {
        if (!sub) throw invalid()
        await verifyTree(sub, item)
      })
    else await verifyFile(dir, name, item)
  }
  if (
    JSON.stringify((await fs.readdir(dir.anchor)).sort()) !== JSON.stringify(wanted) ||
    (await fs.realpath(dir.anchor)) !== dir.dest
  )
    throw invalid()
}

async function writeTree(dir: Pinned, tree: Tree) {
  for (const [name, item] of tree) {
    if (item instanceof Map)
      await child(dir, name, true, async sub => {
        if (!sub) throw invalid()
        await writeTree(sub, item)
      })
    else {
      const file = path.join(dir.anchor, name)
      const bytes = Buffer.from(item.source)
      if (bytes.length !== item.size || digestBytes(bytes) !== item.hash) throw invalid()
      // Exclusive, no-follow publication. A conflicting writer is never overwritten.
      const handle = await fs.open(file, flags.O_WRONLY | flags.O_CREAT | flags.O_EXCL | flags.O_NOFOLLOW, 0o600)
      try {
        await handle.writeFile(bytes)
        await handle.sync()
      } finally {
        await handle.close()
      }
      await verifyFile(dir, name, item)
    }
  }
}

/** No filesystem writes. A partial/modified same-name package is not an
 * idempotent export, and must never be silently replaced. */
export async function inspectNativeProjectPackage(root: string, artifact: SealedNativeArtifact) {
  const tree = contentTree(artifact)
  return withRoot(root, (project, rootIdentity) =>
    child(project, outputFolder, false, async parent => {
      if (!parent) return { before: null, rootIdentity }
      return child(parent, nativeProjectPackageName(artifact), false, async dir => {
        if (!dir) return { before: null, rootIdentity }
        await verifyTree(dir, tree)
        return { before: artifact.artifact.executableHash, rootIdentity }
      })
    }),
  )
}

/** Publish only a new immutable native source package, or re-verify an
 * unchanged existing one. On any failure retain partial content for diagnosis;
 * no automated deletion/replacement can remove a user's intervening edits. */
export async function publishNativeProjectPackage(
  root: string,
  artifact: SealedNativeArtifact,
  before: string | null,
  expectedRootIdentity: string[],
) {
  const tree = contentTree(artifact)
  return withRoot(root, async (project, rootIdentity) => {
    if (JSON.stringify(rootIdentity) !== JSON.stringify(expectedRootIdentity)) throw invalid()
    async function publish(parent: Pinned) {
      if (before !== null)
        return child(parent, nativeProjectPackageName(artifact), false, async dir => {
          if (!dir || before !== artifact.artifact.executableHash) throw invalid()
          await verifyTree(dir, tree)
          return { result: 'Unchanged' as const, after: before }
        })
      return child(parent, nativeProjectPackageName(artifact), true, async dir => {
        if (!dir) throw invalid()
        await writeTree(dir, tree)
        await verifyTree(dir, tree)
        return { result: 'Added' as const, after: artifact.artifact.executableHash }
      })
    }
    const existing = await child(project, outputFolder, false, async parent => (parent ? publish(parent) : null))
    if (existing) return existing
    if (before !== null) throw invalid()
    return child(project, outputFolder, true, async parent => {
      if (!parent) throw invalid()
      return publish(parent)
    })
  })
}
