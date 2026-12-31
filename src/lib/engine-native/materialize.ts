import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { EngineNativeArtifactRepository } from './repository'
import type { NativeEngine } from './artifact'

/** Creates a private execution directory using only the already retained source.
 * Callers must reserve an owned TestRun attempt and bind its environment before
 * launch. This function neither launches anything nor resolves current Actions. */
export async function materializeRetainedNativeArtifact(input: {
  repository: EngineNativeArtifactRepository
  projectId: string
  engine: NativeEngine
  artifactHash: string
  managedRoot: string
}) {
  const files = await input.repository.files(input)
  const reviewed = await input.repository.read(input)
  await mkdir(input.managedRoot, { recursive: true, mode: 0o700 })
  const root = await mkdtemp(path.join(await realpath(input.managedRoot), 'engine-native-'))
  try {
    for (const f of files) {
      const destination = path.resolve(root, f.path)
      if (!destination.startsWith(root + path.sep))
        throw new Error('Retained executable path is outside the owned directory.')
      await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 })
      await writeFile(destination, f.bytes, { flag: 'wx', mode: 0o600 })
      const actual =
        'sha256:' +
        createHash('sha256')
          .update(await readFile(destination))
          .digest('hex')
      if (actual !== f.hash) throw new Error('Materialized native source is not identical to retained source.')
    }
    return {
      root,
      engine: reviewed.artifact.engine,
      artifactHash: reviewed.artifactHash,
      executableHash: reviewed.artifact.executableHash,
      entrypoint: reviewed.artifact.entrypoint,
    }
  } catch (error) {
    await rm(root, { recursive: true, force: true })
    throw error
  }
}
