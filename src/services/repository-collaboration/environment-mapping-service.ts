import type { PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import { collaborationHash } from '@/lib/repository-collaboration'
import { ServiceError } from '@/services/shared/errors'

export async function mapCollaborationEnvironment(
  input: {
    bindingId: string
    portableId: string
    localEnvironmentId: string
    expectedScopeVersion: number
  },
  client: PrismaClient = prisma,
) {
  return client.$transaction(async transaction => {
    const binding = await transaction.collaborationBinding.findUnique({ where: { id: input.bindingId } })
    if (!binding) throw new ServiceError('Collaboration binding was not found.', 'NOT_FOUND', 404)
    const environment = await transaction.environment.findFirst({
      where: { id: input.localEnvironmentId, targetProjectId: binding.targetProjectId, archivedAt: null },
    })
    if (!environment) throw new ServiceError('Active local environment was not found.', 'NOT_FOUND', 404)
    if (environment.scopeVersion !== input.expectedScopeVersion) {
      throw new ServiceError('Environment changed before collaboration mapping.', 'CONFLICT', 409)
    }
    // Preparing a review gives every local environment its own identity. Matching replaces that unshared one.
    const own = await transaction.collaborationEntityMap.findFirst({
      where: { bindingId: binding.id, kind: 'ENVIRONMENT_REFERENCE', localEntityId: environment.id },
      select: { id: true, portableId: true, baseline: { select: { id: true } } },
    })
    if (own && own.portableId !== input.portableId) {
      if (own.baseline) {
        throw new ServiceError(
          `${environment.name} already matches another shared environment. Choose a different one.`,
          'CONFLICT',
          409,
        )
      }
      await transaction.collaborationEntityMap.delete({ where: { id: own.id } })
    }
    await transaction.collaborationEntityMap.upsert({
      where: {
        bindingId_kind_portableId: {
          bindingId: binding.id,
          kind: 'ENVIRONMENT_REFERENCE',
          portableId: input.portableId,
        },
      },
      create: {
        bindingId: binding.id,
        kind: 'ENVIRONMENT_REFERENCE',
        portableId: input.portableId,
        localEntityId: environment.id,
      },
      update: { localEntityId: environment.id },
    })
    const mappingHash = collaborationHash({
      bindingId: binding.id,
      portableId: input.portableId,
      localEnvironmentId: environment.id,
      localScopeVersion: environment.scopeVersion,
    })
    return transaction.collaborationEnvironmentMapping.upsert({
      where: { bindingId_portableId: { bindingId: binding.id, portableId: input.portableId } },
      create: {
        bindingId: binding.id,
        portableId: input.portableId,
        localEnvironmentId: environment.id,
        localScopeVersion: environment.scopeVersion,
        mappingHash,
      },
      update: {
        localEnvironmentId: environment.id,
        localScopeVersion: environment.scopeVersion,
        mappingHash,
      },
    })
  })
}
