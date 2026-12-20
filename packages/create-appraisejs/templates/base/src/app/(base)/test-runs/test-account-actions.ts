'use server'
import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import prisma from '@/config/db-config'
import { accountSchema, saveAutomationAccount, readAutomationAccount } from '@/lib/automation-account'
import { needsAutomationAccount } from '@/lib/test-automation-account'

export async function testAutomationAccount(input: unknown) {
  try {
    const value = z
      .object({
        projectId: z.string().min(1),
        environmentId: z.string().min(1),
        scopeVersion: z.number().int().positive(),
        caseId: z.string().min(1),
        account: accountSchema.optional(),
      })
      .strict()
      .parse(input)
    const { id: targetProjectId } = await requireActiveProjectForMutation(value.projectId)
    if (targetProjectId !== value.projectId) throw new Error()
    const { environmentId, scopeVersion, caseId, account } = value
    const test = await prisma.testCase.findFirstOrThrow({
      where: { id: caseId, targetProjectId, archivedAt: null },
      select: { steps: { select: { invocationJson: true } } },
    })
    if (!test.steps.some(s => needsAutomationAccount(s.invocationJson))) throw new Error()
    const env = await prisma.environment.findFirstOrThrow({
      where: { id: environmentId, targetProjectId, scopeVersion, archivedAt: null },
      select: { baseUrl: true, username: true, credentialState: true, passwordEnvironmentVariable: true },
    })
    if (env.username || env.credentialState !== 'NONE') {
      const reference = env.passwordEnvironmentVariable
      return reference && process.env[reference] ? ('existing' as const) : ('missing_reference' as const)
    }
    const scope = { targetProjectId, environmentId, baseUrl: env.baseUrl }
    if (account) saveAutomationAccount(scope, account)
    return readAutomationAccount(scope) ? ('saved' as const) : ('missing' as const)
  } catch {
    return 'unavailable' as const
  }
}
