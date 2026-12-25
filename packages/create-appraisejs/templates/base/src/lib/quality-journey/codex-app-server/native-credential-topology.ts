import { lstatSync, readlinkSync, realpathSync, symlinkSync, unlinkSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

function requireMetadata(condition: unknown): asserts condition {
  if (!condition) throw new Error('Native credential topology refused')
}
/** Metadata only. No credential bytes are opened, read, hashed, copied, repaired or restored. */
export function describeNativeCredential(path: string) {
  const metadata = lstatSync(path, { bigint: true })
  requireMetadata(metadata.isFile() && !metadata.isSymbolicLink())
  requireMetadata(
    metadata.uid === BigInt(process.getuid!()) &&
      (metadata.mode & BigInt(0o7777)) === BigInt(0o600) &&
      metadata.nlink === BigInt(1),
  )
  return Object.freeze({
    path,
    canonicalPath: realpathSync(path),
    ...Object.fromEntries(
      ['uid', 'dev', 'ino', 'nlink', 'size', 'mtimeNs', 'ctimeNs'].map(key => [
        key,
        String(metadata[key as keyof typeof metadata]),
      ]),
    ),
    mode: String(metadata.mode & BigInt(0o7777)),
  }) as Readonly<{
    path: string
    canonicalPath: string
    uid: string
    dev: string
    ino: string
    nlink: '1'
    size: string
    mtimeNs: string
    ctimeNs: string
    mode: '384'
  }>
}
type NativeCredentialDescriptor = ReturnType<typeof describeNativeCredential>
function verifyNativeCredential(expected: NativeCredentialDescriptor) {
  requireMetadata(isDeepStrictEqual(describeNativeCredential(expected.path), expected))
}
function describeLink(path: string) {
  const metadata = lstatSync(path, { bigint: true })
  requireMetadata(
    metadata.isSymbolicLink() && metadata.uid === BigInt(process.getuid!()) && metadata.nlink === BigInt(1),
  )
  return Object.freeze({
    path,
    target: readlinkSync(path),
    dev: String(metadata.dev),
    ino: String(metadata.ino),
    uid: String(metadata.uid),
  })
}
export function linkNativeCredential(source: NativeCredentialDescriptor, path: string) {
  verifyNativeCredential(source)
  symlinkSync(source.path, path, 'file')
  const original = describeLink(path)
  requireMetadata(original.target === source.path)
  verifyNativeCredential(source)
  return original
}
export function unlinkNativeCredential(original: ReturnType<typeof linkNativeCredential>) {
  requireMetadata(isDeepStrictEqual(describeLink(original.path), original))
  unlinkSync(original.path)
}
