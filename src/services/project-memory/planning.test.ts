import type { Prisma } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import { reviewedPlan, verifyMemoryStart, validatePlanningPage } from './planning'
import type { Entry } from './types'

const read = vi.hoisted(() => vi.fn())
vi.mock('./ledger', () => ({ snapshot: read }))
const browserGrant = { environmentId: 'env', scopeVersion: 1, baseUrl: 'http://127.0.0.1:3421/' }
const objective = 'Review access at ' + browserGrant.baseUrl + 'staff'
const selection = { browserGrant, objective, accountKey: 'alice', projectId: 'topology', model: 'gpt-6.1-sol' }
const source = {
  id: 'b'.repeat(64),
  kind: 'REQUIREMENT',
  status: 'ESTABLISHED',
  mode: 'DIRECT',
  route: '/staff',
  environmentId: 'env',
  shareable: true,
  fresh: true,
} as Entry
const checks = { basis: [source.id], checks: ['Restrict access to members'] }
it('limits Journey reuse to a single approved page and the exact reviewed checks, source version and account', async () => {
  const request = {
    planning: { objective, browserGrant },
    ids: [source.id],
    binding: 'bound',
    route: '/staff',
    environmentId: 'env',
    question: 'Review access at /staff',
  }
  expect(() => validatePlanningPage(request)).not.toThrow()
  expect(() =>
    validatePlanningPage({ ...request, planning: { browserGrant, objective: objective + ' and /login' } }),
  ).toThrow()
  for (const change of [
    { mode: 'DELEGATED' },
    { status: 'DISPUTED' },
    { fresh: false },
    { kind: 'ASSERTION' },
    { route: '/other' },
  ]) {
    expect(reviewedPlan(selection, [{ ...source, ...change } as Entry], checks, 'v1')).toBeUndefined()
  }
  const plan = reviewedPlan(selection, [source], checks, 'v1')!
  const start = {
    draftId: 'd',
    targetProjectId: selection.projectId,
    autonomy: 'ASK',
    managedChatGptAccountKey: selection.accountKey,
    browserGrant,
    memoryToken: plan.token,
  }
  const draft = { managedWorkerProvider: 'CHATGPT', managedWorkerModel: selection.model }
  const brief = { objective, includedScope: plan.scope, environmentIds: ['env'] }
  const verify = (input = start, worker = draft, requirement = brief) =>
    verifyMemoryStart({} as Prisma.TransactionClient, input, worker, requirement)
  await expect(verify({ ...start, managedChatGptAccountKey: 'other' })).rejects.toThrow('expired')
  await expect(verify({ ...start, autonomy: 'AUTO' })).rejects.toThrow('expired')
  await expect(verify(start, { ...draft, managedWorkerModel: 'gpt-6.2-sol' })).rejects.toThrow('expired')
  await expect(verify(start, draft, { ...brief, includedScope: [plan.scope[0] + ' edited'] })).rejects.toThrow(
    'expired',
  )
  expect(read).not.toHaveBeenCalled()
  read.mockResolvedValueOnce({ entries: [source], sourceVersion: 'v2' })
  await expect(verify()).rejects.toThrow('expired')
  read.mockResolvedValueOnce({ entries: [source], sourceVersion: 'v1' })
  await expect(verify()).resolves.toBeUndefined()
  await expect(verify({ ...start, draftId: 'other' })).rejects.toThrow('expired')
})
