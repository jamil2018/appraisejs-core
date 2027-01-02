import { createHash } from 'node:crypto'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { POST, GET } from '@/app/api/automation-repository/github/route'
import { disconnectGithub, inspectGithub, listGithub, publishGithub } from './github'

const store = vi.hoisted(() => new Map<string, string>())
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: async () => ({ id: 'project-1' }) }))
vi.mock('@napi-rs/keyring', () => ({
  Entry: class {
    constructor(
      _service: string,
      private name: string,
    ) {}
    getPassword() {
      return store.get(this.name) ?? null
    }
    setPassword(value: string) {
      store.set(this.name, value)
    }
    deletePassword() {
      store.delete(this.name)
    }
  },
}))
const origin = 'http://127.0.0.1:3000'
const callback = origin + '/api/automation-repository/github'
const commit = 'a'.repeat(40)
const tree = 'b'.repeat(40)
const newTree = 'c'.repeat(40)
const newCommit = 'd'.repeat(40)
const blob = 'e'.repeat(40)
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const saved = () =>
  store.set(
    'hosted-v1',
    JSON.stringify({ mode: 'app', client: 'hosted-v1', access: 'approved-user', accessExpires: Date.now() + 3600000 }),
  )
beforeEach(() => {
  store.clear()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response({ service: 'appraisejs-github-auth', version: 1 })),
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})
async function start(project = 'project-1', source = origin) {
  return POST(
    new NextRequest(callback + '?project=' + project, {
      method: 'POST',
      headers: { host: '127.0.0.1:3000', origin: source },
    }),
  )
}
function resume(url: string, cookie: string, details: string) {
  const state = new URL(url).searchParams.get('state')
  return GET(
    new NextRequest(callback + '?state=' + state + '&' + details, { headers: { host: '127.0.0.1:3000', cookie } }),
  )
}
const cookieFor = (result: Response) => result.headers.get('set-cookie')!.split(';')[0]
const next = (result: Response) => result.headers.get('location')!
it('uses hosted sign-in and rejects forged or replayed state', async () => {
  expect((await start('other')).status).toBe(403)
  expect((await start('project-1', 'https://example.org')).status).toBe(403)
  const result = await start()
  const cookie = cookieFor(result)
  const { url, manifest } = await result.json()
  expect(manifest).toBeUndefined()
  expect(url.startsWith('https://appraisejs-github-auth.hasnatjamil2018.workers.dev/github/start?origin=')).toBe(true)
  expect(url).not.toContain('project-1')
  expect((await resume(url, '', 'installation_id=1')).status).toBe(400)
  expect(next(await resume(url, cookie, 'error=access_denied'))).toContain('project=project-1&github=cancelled')
  expect((await resume(url, cookie, 'installation_id=1')).status).toBe(400)
  expect(store.size).toBe(0)
})
it('expires abandoned flows and refuses forged installation IDs before saving credentials', async () => {
  const first = await start()
  const { url } = await first.json()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3600000)
  expect((await resume(url, cookieFor(first), 'installation_id=1')).status).toBe(400)
  clock.mockRestore()
  const second = await start()
  const cookie = cookieFor(second)
  const auth = (await second.json()).url
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url.endsWith('/exchange') ? response({ ...grant, installation: '8' }) : response({ installations: [{ id: 9 }] }),
    ),
  )
  expect(next(await resume(auth, cookie, 'ticket=sealed'))).toContain('github=failed')
  expect(store.size).toBe(0)
})
const grant = { access_token: 'approved', expires_in: 28800, refresh_token: 'wrapped', refresh_token_expires_in: 86400 }
it('handles an unavailable service before leaving Repository', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response({}, 503)),
  )
  expect((await (await start()).json()).error).toContain('Local Git')
})
it('exchanges a browser-bound ticket with PKCE and reuses the verified account', async () => {
  const startResult = await start()
  const { url } = await startResult.json()
  const cookie = cookieFor(startResult)
  let verifier = ''
  vi.stubGlobal(
    'fetch',
    vi.fn(async (endpoint: string, options: RequestInit) => {
      if (endpoint === 'https://appraisejs-github-auth.hasnatjamil2018.workers.dev/github/exchange') {
        const body = JSON.parse(String(options.body))
        expect(body).toEqual({
          state: new URL(url).searchParams.get('state'),
          ticket: 'sealed',
          verifier: expect.any(String),
        })
        verifier = body.verifier
        return response({ ...grant, installation: '42' })
      }
      if (endpoint.includes('/user/installations?')) return response({ installations: [{ id: 42 }] })
      if (endpoint.includes('/user/installations/42/repositories?'))
        return response({ repositories: [{ full_name: 'owner/allowed', default_branch: 'main' }] })
      if (endpoint.endsWith('/user')) return response({ login: 'owner' })
      throw new Error('Unexpected request')
    }),
  )
  const done = next(await resume(url, cookie, 'ticket=sealed'))
  expect((await resume(url, cookie, 'ticket=sealed')).status).toBe(400)
  expect(done).toBe(origin + '/collaboration/repository?project=project-1&github=connected')
  expect(new URL(url).searchParams.get('challenge')).toBe(createHash('sha256').update(verifier).digest('base64url'))
  expect([...store.values()].join('')).not.toContain('discard-private-key')
  const picker = await (await start()).json()
  expect(picker).toEqual({ account: { login: 'owner', repositories: [{ name: 'owner/allowed', branch: 'main' }] } })
  disconnectGithub()
  expect(store.has('hosted-v1')).toBe(false)
  expect(store.size).toBe(0)
})
it('explains an empty repository needs an initial commit', async () => {
  await expect(inspectGithub('tester/empty', '')).rejects.toThrow(/README/)
})
it('checks the exact branch and rejects symlinks and truncated trees', async () => {
  saved()
  const fetcher = vi.fn(async (url: string) => {
    if (url.includes('/git/ref/')) return response({ object: { sha: commit } })
    if (url.includes('/git/commits/')) return response({ tree: { sha: tree } })
    if (url.includes('/git/trees/'))
      return response({
        tree: [
          { path: 'automation/test.cjs', type: 'blob', mode: '100644', sha: blob },
          { path: 'automation/link', type: 'blob', mode: '120000', sha: blob },
        ],
        truncated: false,
      })
    throw new Error('Unexpected request')
  })
  vi.stubGlobal('fetch', fetcher)
  expect(await inspectGithub('tester/automation', 'main')).toEqual({
    head: commit,
    branch: 'main',
    entries: {
      'automation/test.cjs': blob,
      'automation/link': 'unsafe',
    },
  })
  expect(fetcher).toHaveBeenCalledWith(
    expect.stringContaining('/git/trees/' + tree + '?recursive=1'),
    expect.anything(),
  )
  for (const path of ['automation', 'automation/link/nested']) {
    await expect(
      publishGithub('tester/automation', 'main', commit, new Map([[path, 'content']]), 'Export'),
    ).rejects.toThrow(/ordinary tracked file|blocked/)
  }
  fetcher.mockImplementation(async (url: string) =>
    url.includes('/git/trees/')
      ? response({ tree: [], truncated: true })
      : url.includes('/git/ref/')
        ? response({ object: { sha: commit } })
        : response({ tree: { sha: tree } }),
  )
  await expect(inspectGithub('tester/automation', 'main')).rejects.toThrow(/too large/)
})

it('publishes only reviewed files with a base tree and a non-force branch update', async () => {
  saved()
  const calls: { url: string; method: string; body?: unknown }[] = []
  const fetcher = vi.fn(async (url: string, options: RequestInit) => {
    calls.push({ url, method: options.method ?? 'GET', body: options.body && JSON.parse(String(options.body)) })
    if (url.includes('/git/ref/')) return response({ object: { sha: commit } })
    if (url.includes('/git/commits/' + commit)) return response({ tree: { sha: tree } })
    if (url.includes('/git/trees/' + tree)) return response({ tree: [], truncated: false })
    if (url.endsWith('/git/trees')) return response({ sha: newTree })
    if (url.endsWith('/git/commits')) return response({ sha: newCommit })
    if (url.includes('/git/refs/')) return response({ object: { sha: newCommit } })
    throw new Error('Unexpected request')
  })
  vi.stubGlobal('fetch', fetcher)
  expect(
    await publishGithub(
      'tester/automation',
      'main',
      commit,
      new Map([['automation/test.cjs', 'test content']]),
      'Export tests',
    ),
  ).toBe(newCommit)
  expect(calls.find(item => item.url.endsWith('/git/trees'))?.body).toEqual({
    base_tree: tree,
    tree: [{ path: 'automation/test.cjs', mode: '100644', type: 'blob', content: 'test content' }],
  })
  expect(calls.find(item => item.method === 'PATCH')?.body).toEqual({ sha: newCommit, force: false })
  await expect(
    publishGithub('tester/automation', 'main', blob, new Map([['automation/test.cjs', 'x']]), 'Export tests'),
  ).rejects.toThrow(/branch changed/)
  expect(calls.filter(item => item.method === 'POST')).toHaveLength(2)
})

it('offers only repositories granted to the GitHub App installations', async () => {
  store.set(
    'hosted-v1',
    JSON.stringify({ mode: 'app', client: 'hosted-v1', access: 'app-user-token', accessExpires: Date.now() + 3600000 }),
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/user')) return response({ login: 'author' })
      if (url.includes('/user/installations?')) return response({ installations: [{ id: 4321 }] })
      if (url.includes('/user/installations/4321/repositories?'))
        return response({ repositories: [{ full_name: 'example/selected', default_branch: 'main' }] })
      throw new Error('Unexpected GitHub request')
    }),
  )
  expect(await listGithub()).toEqual({ login: 'author', repositories: [{ name: 'example/selected', branch: 'main' }] })
})

it('rotates credentials only for the registered app and ignores suspended installations', async () => {
  store.set(
    'hosted-v1',
    JSON.stringify({
      client: 'hosted-v1',
      mode: 'app',
      access: 'expired',
      accessExpires: 1,
      refresh: 'old-refresh',
      refreshExpires: Date.now() + 3600000,
    }),
  )
  const fetcher = vi.fn(async (url: string, options: RequestInit) => {
    if (url === 'https://appraisejs-github-auth.hasnatjamil2018.workers.dev/github/refresh')
      return response({
        access_token: 'renewed',
        expires_in: 28800,
        refresh_token: 'rotated',
        refresh_token_expires_in: 86400,
      })
    expect((options.headers as Record<string, string>).Authorization).toBe('Bearer renewed')
    if (url.endsWith('/user')) return response({ login: 'tester' })
    if (url.includes('/user/installations?'))
      return response({ installations: [{ id: 1, suspended_at: '2026-01-01' }] })
    throw new Error('Unexpected request')
  })
  vi.stubGlobal('fetch', fetcher)
  expect((await listGithub()).repositories).toEqual([])
  expect(JSON.parse(store.get('hosted-v1')!).refresh).toBe('rotated')
  store.set('hosted-v1', JSON.stringify({ mode: 'app', client: 'different-client' }))
  await expect(listGithub()).rejects.toThrow('Connect GitHub')
  expect(fetcher).toHaveBeenCalledTimes(3)
})
