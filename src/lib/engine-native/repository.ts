import type { Prisma, PrismaClient } from '@prisma/client'
import {
  nativeArtifactFiles,
  nativeArtifactJson,
  readNativeArtifact,
  sealNativeArtifact,
  type EngineNativePlan,
  type GeneratedNativeArtifact,
  type NativeEngine,
  type SealedNativeArtifact,
} from './artifact'

type Client =
  | Pick<PrismaClient, 'engineNativeArtifact' | 'targetProject'>
  | Pick<Prisma.TransactionClient, 'engineNativeArtifact' | 'targetProject'>

/**
 * Storage boundary only: call prepare inside the owning, approved scenario
 * publication/preparation transaction. This class never grants execution or
 * publication authorization by itself. Existing published source is not edited.
 */
export class EngineNativeArtifactRepository {
  constructor(private readonly client: Client) {}

  private async requireEngine(projectId: string, engine: NativeEngine) {
    const project = await this.client.targetProject.findUnique({
      where: { id: projectId },
      select: { automationFramework: true },
    })
    if (project?.automationFramework !== engine.toUpperCase())
      throw new Error('Retained native artifact requires the selected project engine.')
  }

  async prepare(input: {
    projectId: string
    engine: NativeEngine
    plan: EngineNativePlan
    generated: GeneratedNativeArtifact
  }): Promise<SealedNativeArtifact> {
    await this.requireEngine(input.projectId, input.engine)
    const sealed = sealNativeArtifact(input)
    const { artifactHash, artifact } = sealed
    const identity = {
      targetProjectId: artifact.projectId,
      engine: artifact.engine,
      planHash: artifact.planHash,
    }
    // Idempotent retries return the already approved bytes. A new compiler
    // emitting a different artifact for the same plan cannot silently replace it.
    const existing = await this.client.engineNativeArtifact.findUnique({
      where: { targetProjectId_engine_planHash: identity },
    })
    const read = (row: { artifactHash: string; artifactJson: string; executableHash: string }) => {
      const retained = readNativeArtifact({
        projectId: input.projectId,
        engine: input.engine,
        artifactJson: row.artifactJson,
        artifactHash: row.artifactHash,
      })
      if (retained.artifactHash !== artifactHash || retained.artifact.executableHash !== row.executableHash)
        throw new Error('A native plan already has different retained source. Review a new scenario revision.')
      return retained
    }
    if (existing) return read(existing)
    try {
      const row = await this.client.engineNativeArtifact.create({
        data: {
          ...identity,
          artifactHash,
          executableHash: artifact.executableHash,
          artifactJson: nativeArtifactJson(sealed),
        },
      })
      return read(row)
    } catch (error) {
      if ((error as { code?: string })?.code !== 'P2002') throw error
      const concurrent = await this.client.engineNativeArtifact.findUnique({
        where: { targetProjectId_engine_planHash: identity },
      })
      if (!concurrent) throw error
      return read(concurrent)
    }
  }

  async read(input: { projectId: string; engine: NativeEngine; artifactHash: string }) {
    await this.requireEngine(input.projectId, input.engine)
    const row = await this.client.engineNativeArtifact.findUnique({
      where: { targetProjectId_artifactHash: { targetProjectId: input.projectId, artifactHash: input.artifactHash } },
    })
    if (!row || row.engine !== input.engine)
      throw new Error('No retained native source exists for the selected project and engine.')
    const retained = readNativeArtifact({ ...input, artifactJson: row.artifactJson })
    if (retained.artifact.planHash !== row.planHash || retained.artifact.executableHash !== row.executableHash)
      throw new Error('Retained native artifact metadata differs from its approved source.')
    return retained
  }

  /** Consumer entry point for both Run and Export. No live Action resolution or compiler. */
  async files(input: Parameters<EngineNativeArtifactRepository['read']>[0]) {
    const retained = await this.read(input)
    return nativeArtifactFiles({ ...input, artifactJson: nativeArtifactJson(retained) })
  }
}
