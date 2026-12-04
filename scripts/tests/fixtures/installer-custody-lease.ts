import type { BigIntStats } from 'node:fs'
import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  realpathSync,
  rmdirSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'

/** Linux fixture boundary for a future installer-held lease. It supplies no signing or publication authority. */
export async function withFixtureInstallerLease<T>(
  root: string,
  operation: (lease: { assertCurrent(): void }) => T | Promise<T>,
): Promise<T> {
  if (
    process.platform !== 'linux' ||
    !basename(root).startsWith('installer-custody-fixture-') ||
    !root.startsWith(realpathSync(tmpdir()) + '/') ||
    realpathSync(root) !== root
  )
    throw new Error('Disposable Linux installer custody fixture required')
  const leasePath = join(root, 'publish.lease')
  mkdirSync(leasePath, { mode: 0o700 })
  const descriptors: number[] = []
  const identity = (stat: BigIntStats) => [stat.dev, stat.ino]
  const sameIdentity = (a: BigIntStats, b: BigIntStats) =>
    identity(a).every((part, index) => part === identity(b)[index])
  const leaseIdentity = lstatSync(leasePath, { bigint: true })
  const pin = (path: string, kind: 'directory' | 'file', immutableContents = false) => {
    if (realpathSync(path) !== path) throw new Error('Installer fixture path is not canonical')
    const fd = openSync(
      path,
      constants.O_RDONLY |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK |
        (kind === 'directory' ? constants.O_DIRECTORY : 0),
    )
    descriptors.push(fd)
    const original = fstatSync(fd, { bigint: true })
    if (kind === 'directory' ? !original.isDirectory() : !original.isFile())
      throw new Error('Installer fixture path kind changed')
    return () => {
      const held = fstatSync(fd, { bigint: true })
      const seen = lstatSync(path, { bigint: true })
      if (
        realpathSync(path) !== path ||
        !sameIdentity(original, seen) ||
        !sameIdentity(original, held) ||
        held.mode !== original.mode ||
        (immutableContents &&
          (held.size !== original.size || held.mtimeNs !== original.mtimeNs || held.ctimeNs !== original.ctimeNs))
      )
        throw new Error('Installer fixture custody lost')
    }
  }
  try {
    const installation = join(root, 'installation')
    const artifacts = join(installation, '.appraise')
    const states = [
      pin(root, 'directory'),
      pin(leasePath, 'directory'),
      pin(installation, 'directory'),
      pin(join(installation, 'runtime.bin'), 'file', true),
      pin(join(root, 'project.db'), 'file'),
      pin(artifacts, 'directory'),
    ]
    const assertCurrent = () => {
      for (const verify of states) verify()
      if (readdirSync(artifacts).length) throw new Error('Installer fixture artifact destination is occupied')
    }
    assertCurrent()
    return await operation({ assertCurrent })
  } finally {
    for (const fd of descriptors.reverse()) closeSync(fd)
    try {
      // Release only the lease this holder acquired. A different inode is a separate owner.
      if (sameIdentity(leaseIdentity, lstatSync(leasePath, { bigint: true }))) rmdirSync(leasePath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
}
