import type { PrismaClient, ProjectAutomationFramework } from '@prisma/client'
import prisma from '@/config/db-config'
import { ServiceError } from '@/services/shared/errors'

/** Existing unconfigured projects may adopt one native engine. Historical test
 * and report records stay untouched. Changing an already selected engine needs a
 * separate migration and review; never mingle active native source revisions. */
export async function selectUnconfiguredProjectEngine(
  projectId: string,
  framework: ProjectAutomationFramework,
  client: PrismaClient = prisma,
) {
  if (framework !== 'PLAYWRIGHT' && framework !== 'SELENIUM')
    throw new ServiceError('Choose Playwright or Selenium.', 'VALIDATION', 400)
  return client.$transaction(async tx => {
    const project = await tx.targetProject.findUnique({ where: { id: projectId } })
    if (!project) throw new ServiceError('Project not found.', 'NOT_FOUND', 404)
    if (project.automationFramework !== null) {
      if (project.automationFramework === framework) return project
      throw new ServiceError(
        'This project already has an engine. Switching requires a separate reviewed migration.',
        'CONFLICT',
        409,
      )
    }
    const [activeRun, activeJourney, retained] = await Promise.all([
      tx.testRun.count({ where: { targetProjectId: projectId, status: { in: ['QUEUED', 'RUNNING', 'CANCELLING'] } } }),
      tx.qualityJourney.count({ where: { targetProjectId: projectId, status: 'ACTIVE' } }),
      tx.engineNativeArtifact.count({ where: { targetProjectId: projectId } }),
    ])
    if (activeRun || activeJourney || retained)
      throw new ServiceError(
        'Finish active runs or Journeys before choosing an engine. Existing reviewed native source requires an explicit migration.',
        'CONFLICT',
        409,
      )
    const changed = await tx.targetProject.updateMany({
      where: { id: projectId, automationFramework: null },
      data: { automationFramework: framework },
    })
    if (changed.count !== 1)
      throw new ServiceError('Project engine changed; reload and review it again.', 'CONFLICT', 409)
    return tx.targetProject.findUniqueOrThrow({ where: { id: projectId } })
  })
}
