import { dispatchAgentTurn } from '@/services/provider-connection/agent-control-bus'
import { z } from 'zod'
import { requireActiveProject } from '@/lib/active-project'
import { readCoordinatorJson } from '@/lib/coordinator-api/request-guard'
import { evaluateLocalRequestBoundary } from '@/lib/local-request-boundary'
import { qualityJourneyIdentifierSchema as id } from '@/lib/quality-journey/contracts'
import { assertChatGptJourneyAccount, bindChatGptJourneySender } from '@/services/coordinator/chatgpt-journey-sender'
import { readJourneyStageAdvisoryContext } from '@/services/coordinator/journey-stage-gate'
import { ServiceError } from '@/services/shared/errors'

const requestFields = z.object({ journeyId: id, executionCycleId: id, stageVersionId: id }).strict()
const advisory = z
  .object({
    context: z.string(),
    summary: z.string().trim().min(1).max(480),
    followUp: z.array(z.string().trim().min(1).max(240)).max(3),
  })
  .strict()
const active = new Set<string>()
const headers = { 'Cache-Control': 'no-store' }

export async function POST(request: Request) {
  const url = new URL(request.url)
  const origin = request.headers.get('origin')
  const boundary = evaluateLocalRequestBoundary({
    method: 'POST',
    host: request.headers.get('host') ?? url.host,
    origin,
    forwardedFor: request.headers.get('x-forwarded-for'),
  })
  if (!origin || !boundary.allowed) return new Response(null, { status: 403, headers })
  const requestedProject = id.safeParse(url.searchParams.get('project'))
  if (!requestedProject.success || request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json')
    return new Response(null, { status: 400, headers })
  let claimed: string | undefined
  try {
    const { journeyId, executionCycleId, stageVersionId } = requestFields.parse(
      await readCoordinatorJson(request, 4096),
    )
    const project = await requireActiveProject(requestedProject.data)
    if (project.id !== requestedProject.data) return new Response(null, { status: 403, headers })
    const scope = { targetProjectId: project.id, journeyId, executionCycleId }
    const snapshot = await readJourneyStageAdvisoryContext(scope)
    if (stageVersionId !== snapshot.stageVersionId)
      throw new ServiceError('The configured stage changed. Reopen Results before reviewing.', 'CONFLICT')
    if (snapshot.managedWorkerProvider !== 'CHATGPT' || !snapshot.managedChatGptAccountKey)
      throw new ServiceError('Connected stage review requires the ChatGPT account bound to this Journey.', 'CONFLICT')
    if (active.has(snapshot.context))
      throw new ServiceError('An advisory review is already running for this evidence.', 'CONFLICT')
    claimed = snapshot.context
    active.add(claimed)
    const sender = await bindChatGptJourneySender(snapshot.managedChatGptAccountKey, snapshot.managedWorkerModel)
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(35_000)])
    const schema = {
      type: 'object',
      additionalProperties: false,
      required: ['context', 'summary', 'followUp'],
      properties: {
        context: { type: 'string', enum: [snapshot.context] },
        summary: { type: 'string' },
        followUp: { type: 'array', items: { type: 'string' } },
      },
    }
    const response = await dispatchAgentTurn(
      { kind: 'stage-review', project: project.id, conversation: journeyId, generation: snapshot.context, signal },
      activeSignal =>
        sender.run(
          JSON.stringify({
            task: 'Offer a short human follow-up for this recorded aggregate. Do not make an approval, verdict, or claim about unavailable evidence.',
            context: snapshot.context,
            evidence: snapshot.aggregate,
          }),
          schema,
          activeSignal,
        ),
    )
    const result = advisory.safeParse(JSON.parse(response))
    if (!result.success || result.data.context !== snapshot.context)
      throw new ServiceError('The provider returned an invalid review for this run cycle.', 'CONFLICT')
    signal.throwIfAborted()
    await sender.assertCurrentAccount()
    const current = await readJourneyStageAdvisoryContext(scope)
    if (
      current.context !== snapshot.context ||
      current.managedChatGptAccountKey !== snapshot.managedChatGptAccountKey ||
      current.managedWorkerModel !== snapshot.managedWorkerModel
    )
      throw new ServiceError('Results or connection changed. Reopen Results before reviewing.', 'CONFLICT')
    await assertChatGptJourneyAccount(snapshot.managedChatGptAccountKey)
    signal.throwIfAborted()
    return Response.json({ summary: result.data.summary, followUp: result.data.followUp }, { headers })
  } catch (error) {
    if (error instanceof z.ZodError)
      return Response.json({ error: 'Choose the current Journey stage and run cycle.' }, { status: 400, headers })
    return Response.json(
      {
        error:
          error instanceof ServiceError ? error.message : 'The advisory review could not be confirmed. You can retry.',
      },
      { status: 409, headers },
    )
  } finally {
    if (claimed) active.delete(claimed)
  }
}
