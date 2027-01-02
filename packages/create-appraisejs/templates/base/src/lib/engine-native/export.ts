import { zipBuffer } from '@/lib/zip-buffer'
import type { EngineNativeArtifactRepository } from './repository'
import type { NativeEngine } from './artifact'

/** Export is a copy of a specific retained native artifact; no compiler or live
 * Action lookup. Any README/workflow addition belongs outside executable bytes. */
export async function exportRetainedNativeArtifact(input: {
  repository: EngineNativeArtifactRepository
  projectId: string
  engine: NativeEngine
  artifactHash: string
}) {
  const files = await input.repository.files(input)
  return zipBuffer(
    files.map(({ path, bytes }) => ({
      name: path,
      bytes,
      date: new Date('2000-01-01T00:00:00Z'),
    })),
    { store: true, forceLocalTime: false },
  )
}
