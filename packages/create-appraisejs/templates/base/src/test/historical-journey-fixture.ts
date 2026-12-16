import type { PrismaClient } from '@prisma/client'
import { createQualityJourneyInTransaction } from '@/services/coordinator/quality-journey-service'

/** Seed a disposable, pre-exploration record for tests that resume saved work. */
export function seedHistoricalJourney(
  input: Parameters<typeof createQualityJourneyInTransaction>[0],
  client: PrismaClient,
) {
  return client.$transaction(async tx => {
    if (input.hostingMode !== 'APP_SERVER_LOCAL_V1') return createQualityJourneyInTransaction(input, tx)
    const created = await createQualityJourneyInTransaction({ ...input, hostingMode: undefined }, tx)
    if (created.replayed) return created
    const { journeyId, targetProjectId } = created.journey
    const row = await tx.qualityJourney.update({
      where: { id: journeyId },
      data: { hostingMode: input.hostingMode, hostingProvenance: 'EXPLICIT_INTERNAL_V1' },
    })
    await tx.journeyDesign.create({ data: { journeyId, targetProjectId } })
    return {
      ...created,
      journey: { ...created.journey, hostingMode: row.hostingMode, hostingProvenance: row.hostingProvenance },
    }
  })
}
