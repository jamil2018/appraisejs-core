import type { PrismaClient, QualityJourneyRole } from '@prisma/client'
import { expect, vi } from 'vitest'
import {
  endedRequestHash,
  readRequestedRetry,
  retryEndedRequest,
} from '@/services/coordinator/app-managed-ended-request'

type Fixture = { client: PrismaClient; scope: { journeyId: string; targetProjectId: string } }

export function chatGptTransport(model: string, respond: () => Response | Promise<Response>) {
  return vi
    .fn<typeof fetch>()
    .mockImplementation(async url =>
      String(url).endsWith('/models') ? Response.json({ data: [{ id: model }] }) : respond(),
    )
}

/** Let OpenAI refuse one role, ask for a retry after its lease ran out, and leave it ready to send again. */
export async function refuseThenRetry(f: Fixture, role: string, start: () => Promise<unknown>, model = 'gpt-6.1-sol') {
  const refusal = () => Response.json({ error: { code: 'rate_limit_exceeded' } }, { status: 429 })
  vi.stubGlobal('fetch', chatGptTransport(model, refusal))
  await expect(start()).rejects.toThrow('UNKNOWN')
  expect(await f.client.qualityJourneyManagedWorkerSlot.count({ where: { reservationId: { not: null } } })).toBe(0)
  const attempt = await f.client.qualityJourneyWorkAttempt.findFirstOrThrow({
    where: { workItem: { ...f.scope, role: role as QualityJourneyRole }, status: 'IN_PROGRESS' },
  })
  const failureHash = endedRequestHash(attempt.failureJson)!
  expect(failureHash).toBeDefined()
  await f.client.qualityJourneyWorkAttempt.update({ where: { id: attempt.id }, data: { leaseExpiresAt: new Date(0) } })
  const journey = await f.client.qualityJourney.findUniqueOrThrow({ where: { id: f.scope.journeyId } })
  const input = { ...f.scope, expectedStateHash: journey.stateHash, attemptId: attempt.id, failureHash }
  await retryEndedRequest(input, f.client)
  await expect(retryEndedRequest(input, f.client)).rejects.toThrow('This request changed')
  expect(await readRequestedRetry(journey, f.client)).toEqual({ attemptId: attempt.id, role })
  return attempt.id
}
