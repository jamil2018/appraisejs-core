import { expect, it, vi } from 'vitest'
import { ask, authorize, revoke } from './consent'
import { memoryTools } from './tools'
import type { Entry, RequestScope } from './types'
import { createChatCatalogue } from '@/services/conversation/chat-catalogue'
import { bindProjectChatTools } from '@/services/conversation/project-chat-tools'
const state = vi.hoisted(() => ({ stamp: 'owner', bind: vi.fn(), version: 'v1' }))
vi.mock('./access', () => ({
  access: async () => ({ scope: { accountKey: 'a' }, stamp: state.stamp }),
  viewFor: async () => ({ binding: state.version, canAsk: true, entries: [entry], environments: [{ id: 'env' }] }),
}))
vi.mock('../conversation/chatgpt-reply-provider', () => ({ bindChatGptPlainReply: state.bind }))
vi.mock('../provider-connection/chatgpt-connection-service', () => ({
  chatGptConnection: { readLookupAccessToken: vi.fn() },
}))

const entry: Entry = {
  id: 'a'.repeat(64),
  kind: 'TEST',
  value: 'Private case title',
  subject: 'Access',
  property: 'Test intent',
  revision: 'v1',
  group: 'group',
  preview: 'Authored case',
  mode: 'UNKNOWN',
  href: '/local',
  status: 'PROVISIONAL',
  reason: 'Recheck',
  sourceId: 'private',
  predecessor: '',
  recordedAt: '',
  fresh: true,
  shareable: true,
  route: '/a',
  environmentId: 'env',
}
const request: RequestScope = {
  ids: [entry.id],
  environmentId: 'env',
  route: '/a',
  question: 'Help with coverage',
  binding: 'v1',
}
const context = { projectId: 'p' }
it('prevents provider dispatch before authorization, after revoke, on scope/field drift and on replay', async () => {
  const { token } = await authorize(context, request)
  for (const update of [{ ids: [] }, { route: '/b' }, { question: 'Another question' }, { environmentId: '' }]) {
    await expect(ask(context, { ...request, ...update }, token)).rejects.toThrow()
  }
  state.stamp = 'other'
  await expect(ask(context, request, token)).rejects.toThrow()
  state.stamp = 'owner'
  state.version = 'v2'
  await expect(ask(context, request, token)).rejects.toThrow()
  state.version = 'v1'
  revoke(token)
  await expect(ask(context, request, token)).rejects.toThrow()
  expect(state.bind).not.toHaveBeenCalled()
  const once = await authorize(context, request)
  state.bind.mockResolvedValue({ status: 'connect' })
  await expect(ask(context, request, once.token)).rejects.toThrow()
  await expect(ask(context, request, once.token)).rejects.toThrow()
  expect(state.bind).toHaveBeenCalledOnce()
})
it('restricts discovery and projects approved fields only. Intent cannot establish a test oracle', async () => {
  const normal = createChatCatalogue(bindProjectChatTools('p'))
  normal.discover(['workspace'])
  expect(normal.allowed('read_project_memory')).toBe(false)
  const { registry } = memoryTools([entry], request)
  const tools = createChatCatalogue(registry)
  expect(tools.allowed('read_project_memory')).toBe(false)
  expect(tools.discover(['workspace'])?.length).toBe(3)
  const read = await registry.execute('read_project_memory', JSON.stringify({ subject: '*', purpose: 'design' }))
  expect(JSON.stringify(read)).not.toMatch(/private|title|local\//i)
  expect(JSON.stringify(read)).toContain('Authored case')
  expect(
    await registry.execute('draft_memory_checks', JSON.stringify({ basis: [entry.id], checks: ['Assume SSO works'] })),
  ).toEqual({ status: 'invalid' })
})

it('anchors a renamed correction draft only to an exact, returned assertion in the same scope', async () => {
  const source = { ...entry, kind: 'ASSERTION' as const, property: 'Eligibility' }
  async function propose(predecessor: string, changes: Partial<Entry> = {}) {
    const tools = memoryTools([{ ...source, ...changes }], request)
    await tools.registry.execute('read_project_memory', JSON.stringify({ subject: '*', purpose: 'review' }))
    await tools.registry.execute(
      'propose_project_memory',
      JSON.stringify({
        subject: 'Revisedaccess',
        property: 'Policy',
        value: 'Staff only',
        kind: 'ASSERTION',
        sourceId: '',
        predecessor,
      }),
    )
    return tools.proposal()
  }
  expect(await propose(source.id)).toMatchObject({
    predecessor: source.id,
    subject: 'Access',
    property: 'Eligibility',
    value: 'Staff only',
  })
  expect(await propose('b'.repeat(64))).toBeUndefined()
  for (const change of [
    { route: '' },
    { environmentId: '' },
    { kind: 'REQUIREMENT' as const },
    { pendingReview: true },
  ])
    expect(await propose(source.id, change)).toBeUndefined()
})

it('ranks only selected projected fields for subject lookup and keeps local aliases private', async () => {
  const candidate = {
    ...entry,
    subject: 'Single sign-on',
    alias: { subject: 'IdentityProvider', property: 'Eligibility' },
  }
  async function find(subject: string) {
    const result = memoryTools([candidate, { ...entry, subject: 'Accessories', id: 'b'.repeat(64) }], request)
    await result.registry.execute('read_project_memory', JSON.stringify({ subject, purpose: 'review' }))
    return result.read()?.map(row => row.id)
  }
  expect(await find('SSO')).toEqual([entry.id])
  expect(await find('  ')).toBeUndefined()
  expect(await find('IdentityProvider')).toEqual([])
  expect(await find('Private case title')).toEqual([])
})
