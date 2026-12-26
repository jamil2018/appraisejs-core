import { lstat } from 'node:fs/promises'

import { createWindowsPrivateDirectory, isWindowsPrivate } from '@/lib/windows/private-storage'

async function isPrivate(filename: string, kind: 'directory' | 'file') {
  const entry = await lstat(filename)
  return !entry.isSymbolicLink() && isWindowsPrivate(filename, kind)
}

/**
 * Without files, create the per-run directory. Never rewrite the access list of existing data: files
 * inherit the owner-only rule of their directory, and anything else is refused.
 */
export async function checkWindowsCapsuleAccess(root: string, files?: string[]) {
  if (!files) createWindowsPrivateDirectory(root)
  const checks = await Promise.all([
    isPrivate(root, 'directory'),
    ...(files ?? []).map(filename => isPrivate(filename, 'file')),
  ])
  if (!checks.every(Boolean)) throw new Error('Private Windows capsule ACL required.')
}
