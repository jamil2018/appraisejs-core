import { parsePlaywrightNativeArtifactEvidence } from '@/lib/engine-native/playwright-result'
import { parseSeleniumNativeArtifactEvidence } from '@/lib/engine-native/selenium-result'
import { promises as fs, constants as flags } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { SealedNativeArtifact } from '@/lib/engine-native/artifact'
import { anchorOf } from '@/services/coordinator/project-export-file'
import { hashRuntimeCapsuleValue } from '@/lib/runtime-capsule/contracts'

const maxFile = 16 * 1024 * 1024
const maxCase = 32 * 1024 * 1024
const maxRun = 64 * 1024 * 1024
const basename = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const device = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
const artifactDescriptor = z
  .object({
    caseId: z.string().min(1).max(256),
    stepId: z.string().min(1).max(256),
    artifactId: z.string().uuid(),
    kind: z.enum(['screenshot', 'download']),
    relativePath: z.string().min(1).max(512),
    fileName: z
      .string()
      .regex(basename)
      .refine(value => !value.endsWith('.') && !device.test(value)),
    size: z.number().int().min(1).max(maxFile),
    sha256: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  })
  .strict()
export type NativeArtifactDescriptor = z.infer<typeof artifactDescriptor>
export type RetainedNativeRunArtifact = NativeArtifactDescriptor & { bytes: Buffer }
type NativeResult = { cases: Array<{ caseId: string; steps: Array<{ stepId: string; status: string }> }> }
const invalid = () => Error('Native staged evidence is incomplete, foreign, changed or exceeds the allowed scope.')
const producerKinds = new Map<string, NativeArtifactDescriptor['kind']>([
  ['browser.data.diagnostics.capture.page.screenshot', 'screenshot'],
  ['browser.pointer.capture.element.screenshot', 'screenshot'],
  ['browser.visual.capture.stable', 'screenshot'],
  ['browser.visual.compare.baseline', 'screenshot'],
  ['browser.downloads.click.and.store.download', 'download'],
  ['browser.downloads.click.and.wait.for.download', 'download'],
  ['browser.downloads.wait.for.download.event', 'download'],
  ['browser.downloads.save.download.to.path', 'download'],
])
const key = (caseId: string, stepId: string) => JSON.stringify([caseId, stepId])
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const sha = (bytes: Buffer) => 'sha256:' + createHash('sha256').update(bytes).digest('hex')

export function expectedNativeArtifactSteps(retained: SealedNativeArtifact) {
  return retained.artifact.stepMappings.flatMap(mapping => {
    const kind = mapping.action.version === '1' ? producerKinds.get(mapping.action.id) : undefined
    return kind ? [{ caseId: mapping.caseId, stepId: mapping.stepId, kind }] : []
  })
}

function allowedPath(engine: 'playwright' | 'selenium', receipt: NativeArtifactDescriptor) {
  const parts = receipt.relativePath.split('/')
  if (parts.some(p => !p || p === '.' || p === '..' || !/^[A-Za-z0-9._-]+$/.test(p))) return false
  if (engine === 'playwright')
    return (
      parts.length === 5 &&
      parts[0] === 'test-results' &&
      /^[A-Za-z0-9._-]{1,200}$/.test(parts[1]) &&
      parts[2] === 'native-artifacts' &&
      parts[3] === receipt.artifactId &&
      parts[4] === receipt.fileName
    )
  return (
    parts.length === 3 &&
    /^native-artifacts-[A-Za-z0-9]{6}$/.test(parts[0]) &&
    parts[1] === receipt.artifactId &&
    parts[2] === receipt.fileName
  )
}

/** This is for receipt-capable new source only. Never infer staged files from
 * directory contents or require historical reports to invent a manifest. */
export function validateNativeArtifactManifest(retained: SealedNativeArtifact, result: NativeResult, value: unknown) {
  const receipts = z.array(artifactDescriptor).max(64).parse(value)
  const expected = new Map(expectedNativeArtifactSteps(retained).map(s => [key(s.caseId, s.stepId), s.kind]))
  const passed = new Set(
    result.cases.flatMap(c => c.steps.filter(s => s.status === 'passed').map(s => key(c.caseId, s.stepId))),
  )
  const required = [...expected.keys()].filter(id => passed.has(id))
  const ids = new Set<string>(),
    paths = new Set<string>(),
    steps = new Set<string>()
  const byCase = new Map<string, { count: number; bytes: number }>()
  let aggregate = 0
  for (const receipt of receipts) {
    const step = key(receipt.caseId, receipt.stepId)
    if (
      !passed.has(step) ||
      expected.get(step) !== receipt.kind ||
      ids.has(receipt.artifactId) ||
      paths.has(receipt.relativePath) ||
      steps.has(step) ||
      !allowedPath(retained.artifact.engine, receipt)
    )
      throw invalid()
    if (receipt.kind === 'screenshot' && !/\.png$/i.test(receipt.fileName)) throw invalid()
    ids.add(receipt.artifactId)
    paths.add(receipt.relativePath)
    steps.add(step)
    const c = byCase.get(receipt.caseId) ?? { count: 0, bytes: 0 }
    c.count++
    c.bytes += receipt.size
    aggregate += receipt.size
    byCase.set(receipt.caseId, c)
    if (c.count > 16 || c.bytes > maxCase || aggregate > maxRun) throw invalid()
  }
  if (required.length !== steps.size || required.some(id => !steps.has(id))) throw invalid()
  return receipts.sort(
    (a, b) => compare(a.caseId, b.caseId) || compare(a.stepId, b.stepId) || compare(a.artifactId, b.artifactId),
  )
}

export function nativeArtifactManifestHash(receipts: readonly NativeArtifactDescriptor[]) {
  return hashRuntimeCapsuleValue(
    receipts
      .map(({ caseId, stepId, artifactId, kind, relativePath, fileName, size, sha256 }) => ({
        caseId,
        stepId,
        artifactId,
        kind,
        relativePath,
        fileName,
        size,
        sha256,
      }))
      .sort(
        (a, b) => compare(a.caseId, b.caseId) || compare(a.stepId, b.stepId) || compare(a.artifactId, b.artifactId),
      ),
  )
}

type Pinned = { anchor: string; canonical: string }
async function withDirectory<T>(alias: string, canonical: string, visit: (directory: Pinned) => Promise<T>) {
  const stat = await fs.lstat(alias)
  if (!stat.isDirectory() || (await fs.realpath(alias)) !== canonical) throw invalid()
  const handle = await fs.open(alias, flags.O_DIRECTORY | flags.O_NOFOLLOW | flags.O_RDONLY)
  try {
    const opened = await handle.stat()
    if (opened.ino !== stat.ino || opened.dev !== stat.dev) throw invalid()
    const directory = { anchor: await anchorOf(handle, canonical), canonical }
    const result = await visit(directory)
    if ((await fs.realpath(directory.anchor)) !== canonical) throw invalid()
    return result
  } finally {
    await handle.close()
  }
}

async function readOwnedFile(dir: Pinned, receipt: NativeArtifactDescriptor): Promise<Buffer> {
  const parts = receipt.relativePath.split('/')
  async function descend(current: Pinned, index: number): Promise<Buffer> {
    const name = parts[index]
    const alias = path.join(current.anchor, name)
    if (index < parts.length - 1)
      return withDirectory(alias, path.join(current.canonical, name), sub => descend(sub, index + 1))
    const stat = await fs.lstat(alias)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== receipt.size) throw invalid()
    const handle = await fs.open(alias, flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK)
    try {
      const opened = await handle.stat()
      if (opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size !== receipt.size || opened.nlink !== 1)
        throw invalid()
      const buffer = Buffer.alloc(receipt.size + 1)
      let offset = 0
      while (offset < buffer.length) {
        const next = await handle.read(buffer, offset, buffer.length - offset, offset)
        if (!next.bytesRead) break
        offset += next.bytesRead
      }
      const bytes = buffer.subarray(0, offset)
      const after = await handle.stat()
      const named = await fs.lstat(alias)
      if (
        offset !== receipt.size ||
        after.size !== receipt.size ||
        named.ino !== after.ino ||
        named.dev !== after.dev ||
        after.nlink !== 1 ||
        named.nlink !== 1 ||
        after.mtimeMs !== opened.mtimeMs ||
        sha(bytes) !== receipt.sha256
      )
        throw invalid()
      if (receipt.kind === 'screenshot') {
        if (
          bytes.length < 24 ||
          !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
          bytes.subarray(12, 16).toString('ascii') !== 'IHDR'
        )
          throw invalid()
        const w = bytes.readUInt32BE(16),
          h = bytes.readUInt32BE(20)
        if (!w || !h || w > 16384 || h > 16384 || w * h > 64 * 1024 * 1024) throw invalid()
      }
      return Buffer.from(bytes)
    } finally {
      await handle.close()
    }
  }
  return descend(dir, 0)
}

/** Read ONLY explicitly manifested files after real browser/process closure.
 * Anchor every directory and open the file without following links; stream no
 * unbounded files or paths outside the exact owned native artifact root. */
export async function captureNativeRunArtifacts(
  root: string,
  retained: SealedNativeArtifact,
  result: NativeResult,
  descriptors: unknown,
) {
  const verified = validateNativeArtifactManifest(retained, result, descriptors)
  if (!verified.length)
    return { artifacts: [] as RetainedNativeRunArtifact[], manifestHash: nativeArtifactManifestHash(verified) }
  if (
    process.platform === 'win32' ||
    !path.isAbsolute(root) ||
    root === path.parse(root).root ||
    (await fs.realpath(root)) !== root
  )
    throw invalid()
  const artifacts = await withDirectory(root, root, async dir => {
    const captured: RetainedNativeRunArtifact[] = []
    for (const receipt of verified) captured.push({ ...receipt, bytes: await readOwnedFile(dir, receipt) })
    return captured
  })
  return { artifacts, manifestHash: nativeArtifactManifestHash(verified) }
}

export function hasNativeArtifactCustody(retained: SealedNativeArtifact) {
  return retained.artifact.files.some(
    file => file.path === 'actions.cjs' && file.source.includes('// appraise-native-artifact-custody: v1'),
  )
}

/** The source marker only enables the receipt contract; the native report
 * parser and root byte rehash, never the filename, prove each file. */
export function readNativeArtifactDescriptors(
  retained: SealedNativeArtifact,
  raw: { engine: 'playwright' | 'selenium'; reportText: string; exitCode: number | null },
): NativeArtifactDescriptor[] | undefined {
  if (!hasNativeArtifactCustody(retained)) return undefined
  if (retained.artifact.engine !== raw.engine) throw invalid()
  const payload = {
    reportText: raw.reportText,
    exitCode: raw.exitCode,
    expectedCases: retained.artifact.cases.map(c => ({
      caseId: c.caseId,
      ...(c.flow ? { flow: c.flow } : {}),
      stepIds: retained.artifact.stepMappings.filter(s => s.caseId === c.caseId).map(s => s.stepId),
    })),
    expectedArtifactSteps: expectedNativeArtifactSteps(retained),
  }
  const cases =
    raw.engine === 'playwright'
      ? parsePlaywrightNativeArtifactEvidence(payload).cases
      : parseSeleniumNativeArtifactEvidence(payload)
  return z
    .array(artifactDescriptor)
    .max(64)
    .parse(cases.flatMap(c => c.artifacts))
}
