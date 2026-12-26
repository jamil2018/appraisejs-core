import { lstat, open, opendir, realpath } from 'node:fs/promises'
import path from 'node:path'

import {
  collaborationManifestSchema,
  collaborationRecordSchema,
  MAX_COLLABORATION_RECORD_BYTES,
  MAX_COLLABORATION_RECORDS,
  MAX_COLLABORATION_TOTAL_BYTES,
  type CollaborationManifest,
  type CollaborationRecord,
} from './contracts'
import { collaborationHash } from './canonical'

const expectedDirectoryByKind: Record<CollaborationRecord['kind'], string> = {
  module: 'modules',
  'test-suite': 'test-suites',
  'test-case': 'test-cases',
  template: 'templates',
  'locator-group': 'locator-groups',
  locator: 'locators',
  tag: 'tags',
  'environment-reference': 'environment-references',
  'journey-reuse-asset': 'journey-reuse-assets',
}

function contained(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

async function readBoundedFile(root: string, relativePath: string, limit: number): Promise<Buffer> {
  const candidate = path.resolve(root, relativePath)
  if (!contained(root, candidate)) throw new Error(`Collaboration path escapes root: ${relativePath}`)
  const fileStat = await lstat(candidate, { bigint: false })
  if (fileStat.isSymbolicLink()) throw new Error(`Collaboration symlinks are not allowed: ${relativePath}`)
  if (!fileStat.isFile()) throw new Error(`Collaboration path is not a regular file: ${relativePath}`)
  const resolvedRoot = await realpath(root)
  const resolvedCandidate = await realpath(candidate)
  if (!contained(resolvedRoot, resolvedCandidate)) throw new Error(`Collaboration path escapes root: ${relativePath}`)
  if (fileStat.size > limit) throw new Error(`Collaboration file exceeds ${limit} bytes: ${relativePath}`)

  const handle = await open(resolvedCandidate, 'r')
  try {
    const buffer = Buffer.alloc(fileStat.size)
    const { bytesRead } = await handle.read(buffer, 0, fileStat.size, 0)
    if (bytesRead !== fileStat.size) throw new Error(`Collaboration file changed while reading: ${relativePath}`)
    return buffer
  } finally {
    await handle.close()
  }
}

function parseJson(bytes: Buffer, label: string): unknown {
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new Error(`Invalid collaboration JSON: ${label}`)
  }
}

const allowedSnapshotDirectories = new Set(Object.values(expectedDirectoryByKind))
const maximumRootEntries = 1 + allowedSnapshotDirectories.size
const maximumDirectoryEntries = MAX_COLLABORATION_RECORDS
const maximumSnapshotEntries = maximumRootEntries + MAX_COLLABORATION_RECORDS

async function listedSnapshotFiles(root: string): Promise<string[]> {
  const files: string[] = []
  let totalEntries = 0

  async function enumerate(relative: string, rootDirectory: boolean): Promise<void> {
    const directory = await opendir(path.join(root, relative))
    let directoryEntries = 0
    try {
      for await (const entry of directory) {
        const relativePath = path.posix.join(relative, entry.name)
        directoryEntries += 1
        totalEntries += 1
        const directoryLimit = rootDirectory ? maximumRootEntries : maximumDirectoryEntries
        if (directoryEntries > directoryLimit || totalEntries > maximumSnapshotEntries) {
          throw new Error('Collaboration snapshot filesystem entry limit exceeded')
        }
        if (entry.isSymbolicLink()) throw new Error(`Collaboration symlinks are not allowed: ${relativePath}`)
        if (rootDirectory) {
          if (entry.isFile() && entry.name === 'manifest.json') {
            files.push('manifest.json')
            continue
          }
          if (entry.isDirectory() && allowedSnapshotDirectories.has(entry.name)) {
            await enumerate(entry.name, false)
            continue
          }
          throw new Error(`Unlisted collaboration file: ${relativePath}`)
        }
        if (entry.isFile()) files.push(relativePath)
        else throw new Error(`Unsupported collaboration filesystem entry: ${relativePath}`)
      }
    } finally {
      await directory.close().catch(() => undefined)
    }
  }

  await enumerate('', true)
  return files.sort((left, right) => left.localeCompare(right))
}

export interface ReadCollaborationSnapshotResult {
  manifest: CollaborationManifest
  records: CollaborationRecord[]
  sourceBytes: number
  snapshotHash: string
}

export const missingManifestGuidance =
  'No collaboration manifest found. Publish a snapshot to the tracked branch before receiving changes.'

export async function readCollaborationSnapshot(root: string): Promise<ReadCollaborationSnapshotResult> {
  const manifestBytes = await readBoundedFile(root, 'manifest.json', MAX_COLLABORATION_RECORD_BYTES).catch(
    (error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new Error(missingManifestGuidance)
      throw error
    },
  )
  const manifest = collaborationManifestSchema.parse(parseJson(manifestBytes, 'manifest.json'))
  for (const entry of manifest.records) {
    if (path.posix.dirname(entry.path) !== expectedDirectoryByKind[entry.kind]) {
      throw new Error(`Unexpected directory for ${entry.kind}: ${entry.path}`)
    }
  }
  const expectedFiles = new Set(['manifest.json', ...manifest.records.map(record => record.path)])
  const actualFiles = await listedSnapshotFiles(root)
  const unexpected = actualFiles.find(file => !expectedFiles.has(file))
  if (unexpected) throw new Error(`Unlisted collaboration file: ${unexpected}`)
  const missing = [...expectedFiles].find(file => !actualFiles.includes(file))
  if (missing) throw new Error(`Missing collaboration file: ${missing}`)
  let totalBytes = manifestBytes.length
  const records: CollaborationRecord[] = []

  for (const entry of manifest.records) {
    const bytes = await readBoundedFile(root, entry.path, MAX_COLLABORATION_RECORD_BYTES)
    totalBytes += bytes.length
    if (totalBytes > MAX_COLLABORATION_TOTAL_BYTES) throw new Error('Collaboration snapshot exceeds total byte limit')
    // Git for Windows checks text out with CRLF by default. Canonical JSON escapes carriage returns
    // inside values, so a CRLF here is only ever a checkout line ending.
    if (collaborationHash(bytes.toString('utf8').replaceAll('\r\n', '\n')) !== entry.hash) throw new Error(`Hash mismatch for ${entry.path}`)
    const record = collaborationRecordSchema.parse(parseJson(bytes, entry.path))
    if (record.kind !== entry.kind || record.portableId !== entry.portableId) {
      throw new Error(`Manifest identity mismatch for ${entry.path}`)
    }
    if (record.portableProjectId !== manifest.portableProjectId) {
      throw new Error(`Portable project mismatch for ${entry.path}`)
    }
    records.push(record)
  }

  return {
    manifest,
    records,
    sourceBytes: totalBytes,
    snapshotHash: collaborationHash({ manifest, records }),
  }
}
