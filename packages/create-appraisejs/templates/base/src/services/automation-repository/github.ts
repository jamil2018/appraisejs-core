import { Entry } from '@napi-rs/keyring'

import { ServiceError } from '@/services/shared/errors'
import type { RepositorySnapshot } from './types'

import { githubGrant } from './github-registration'
const keyringService = 'com.appraisejs.automation-github'
const keyringAccount = 'hosted-v1'
const api = 'https://api.github.com'

const namePattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const branchPattern = /^(?!\/|.*(?:\.\.|\/\.|\.\/|\/\/|\.lock(?:\/|$)))[A-Za-z0-9_./-]+$/
const shaPattern = /^[a-f0-9]{40}$/
type Stored = {
  client: string
  mode: 'app'
  access: string
  accessExpires: number
  refresh?: string
  refreshExpires?: number
}

function fail(message: string, code: 'VALIDATION' | 'CONFLICT' | 'UNAUTHORIZED' | 'INTERNAL' = 'VALIDATION'): never {
  throw new ServiceError(message, code, code === 'UNAUTHORIZED' ? 401 : code === 'CONFLICT' ? 409 : 400)
}

function credentials(): Entry {
  try {
    return new Entry(keyringService, keyringAccount)
  } catch {
    return fail('The system credential vault is unavailable.', 'INTERNAL')
  }
}

function readStored(): Stored | null {
  try {
    const value = credentials().getPassword()
    if (!value) return null
    const parsed: unknown = JSON.parse(value)
    if (!parsed || typeof parsed !== 'object' || !('mode' in parsed)) throw new Error('Invalid credential')
    if (
      parsed.mode === 'app' &&
      'client' in parsed &&
      typeof parsed.client === 'string' &&
      parsed.client === keyringAccount &&
      'access' in parsed &&
      typeof parsed.access === 'string' &&
      'accessExpires' in parsed &&
      typeof parsed.accessExpires === 'number'
    )
      return parsed as Stored
    return null
  } catch {
    return fail('GitHub credential storage is unavailable or damaged. Reconnect GitHub.', 'INTERNAL')
  }
}

function saveStored(value: Stored) {
  try {
    credentials().setPassword(JSON.stringify(value))
  } catch {
    fail('Could not save GitHub authorization in the system credential vault.', 'INTERNAL')
  }
}

export function hasGithubAccount() {
  return Boolean(readStored())
}

function credential(reply: Awaited<ReturnType<typeof githubGrant>>): Stored {
  return {
    mode: 'app',
    client: keyringAccount,
    access: reply.access_token,
    accessExpires: Date.now() + reply.expires_in * 1000,
    refresh: reply.refresh_token,
    refreshExpires: Date.now() + reply.refresh_token_expires_in * 1000,
  }
}

export async function authorizeInstallation(ticket: string, verifier: string, state: string) {
  const reply = await githubGrant({ ticket, verifier, state })
  const access = reply.access_token
  // GitHub's setup callback alone does not establish the user's access to an installation.
  const granted = await pages<{ id: number; suspended_at?: string | null }>(
    '/user/installations',
    'installations',
    access,
  )
  if (!granted.some(item => (!reply.installation || String(item.id) === reply.installation) && !item.suspended_at))
    fail('The installation is unavailable for this account.', 'UNAUTHORIZED')
  saveStored(credential(reply))
}

export function disconnectGithub(): void {
  try {
    credentials().deletePassword()
  } catch {
    fail('Could not remove GitHub authorization from the system credential vault.', 'INTERNAL')
  }
}

async function token(): Promise<string> {
  const stored = readStored()
  if (!stored) fail('Connect GitHub before selecting a repository.', 'UNAUTHORIZED')
  if (stored!.accessExpires > Date.now() + 60_000) return stored!.access
  if (!stored!.refresh || !stored!.refreshExpires || stored!.refreshExpires <= Date.now())
    fail('GitHub authorization expired. Reconnect GitHub.', 'UNAUTHORIZED')
  const refresh = stored.refresh
  if (refreshing?.refresh === refresh) return refreshing.result
  const result = githubGrant({ refresh })
    .then(reply => {
      if (readStored()?.refresh !== refresh) fail('GitHub authorization changed. Try again.', 'UNAUTHORIZED')
      saveStored(credential(reply))
      return reply.access_token
    })
    .finally(() => {
      if (refreshing?.refresh === refresh) refreshing = undefined
    })
  refreshing = { refresh, result }
  return result
}
let refreshing: { refresh: string; result: Promise<string> } | undefined

async function request<T>(path: string, method = 'GET', body?: unknown, authorization?: string): Promise<T> {
  const response = await fetch(api + path, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + (authorization ?? (await token())),
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  }).catch(() => fail('GitHub could not be reached. Try again.', 'INTERNAL'))
  if (response.status === 401) fail('GitHub authorization expired or was revoked. Reconnect GitHub.', 'UNAUTHORIZED')
  if (response.status === 403)
    fail(
      'GitHub access is unavailable for this repository. Check the App installation and permissions.',
      'UNAUTHORIZED',
    )
  if (response.status === 404)
    fail(
      'The GitHub repository or branch is unavailable. Initialize an empty repository with a README first.',
      'VALIDATION',
    )
  if (response.status === 409 || response.status === 422)
    fail('The GitHub branch changed. Review the export again.', 'CONFLICT')
  if (!response.ok) fail('GitHub could not complete the repository request. Try again.', 'INTERNAL')
  return response.json() as Promise<T>
}

function repository(name: string) {
  if (!namePattern.test(name) || name.split('/').some(part => part === '.' || part === '..'))
    fail('Choose a repository from the GitHub list.')
  return '/repos/' + name.split('/').map(encodeURIComponent).join('/')
}

function branchPath(branch: string) {
  if (!branch) fail('Initialize the empty GitHub repository with a README before publishing automation.')
  if (!branchPattern.test(branch) || branch.endsWith('/') || branch.endsWith('.') || branch.startsWith('.'))
    fail('Choose a valid tracked branch.')
  return branch.split('/').map(encodeURIComponent).join('/')
}

function safePath(path: string) {
  const parts = path.split('/')
  if (
    !path ||
    path.length > 1024 ||
    parts.some(
      part =>
        !part ||
        part === '.' ||
        part === '..' ||
        part.toLowerCase() === '.git' ||
        part.startsWith('-') ||
        /[\\:\u0000-\u001f\u007f]/u.test(part) ||
        /[. ]$/u.test(part),
    )
  )
    fail('The automation destination contains an unsafe file path.')
}

async function pages<T>(path: string, key: string, authorization?: string): Promise<T[]> {
  const items: T[] = []
  for (let page = 1; page <= 10; page++) {
    const join = path.includes('?') ? '&' : '?'
    const result = await request<Record<string, unknown>>(
      `${path}${join}per_page=100&page=${page}`,
      'GET',
      undefined,
      authorization,
    )
    const rows = result[key]
    if (!Array.isArray(rows)) fail('GitHub returned an incomplete repository list.', 'INTERNAL')
    items.push(...(rows as T[]))
    if (rows.length < 100) return items
  }
  fail('There are too many GitHub repositories to list safely.', 'INTERNAL')
}

export async function listGithub(): Promise<{ login: string; repositories: { name: string; branch: string }[] }> {
  const user = await request<{ login: string }>('/user')
  const installations = await pages<{ id: number; suspended_at?: string | null }>(
    '/user/installations',
    'installations',
  )
  const repositories = new Map<string, string>()
  for (const installation of installations) {
    if (!Number.isSafeInteger(installation.id) || installation.suspended_at) continue
    const visible = await pages<{ full_name: string; default_branch: string }>(
      `/user/installations/${installation.id}/repositories`,
      'repositories',
    )
    for (const repo of visible)
      if (namePattern.test(repo.full_name))
        repositories.set(repo.full_name, typeof repo.default_branch === 'string' ? repo.default_branch : '')
  }
  return {
    login: user.login,
    repositories: [...repositories]
      .map(([name, branch]) => ({ name, branch }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  }
}

type Ref = { object: { sha: string } }
async function head(name: string, branch: string) {
  const ref = await request<Ref>(repository(name) + '/git/ref/heads/' + branchPath(branch))
  if (!shaPattern.test(ref.object?.sha)) fail('GitHub returned an invalid branch head.', 'INTERNAL')
  return ref.object.sha
}

export async function inspectGithub(name: string, branch: string): Promise<RepositorySnapshot> {
  const sha = await head(name, branch)
  const commit = await request<{ tree: { sha: string } }>(repository(name) + '/git/commits/' + sha)
  if (!shaPattern.test(commit.tree?.sha)) fail('GitHub returned an invalid commit tree.', 'INTERNAL')
  const tree = await request<{ tree: { path: string; sha: string; type: string; mode: string }[]; truncated: boolean }>(
    repository(name) + '/git/trees/' + commit.tree.sha + '?recursive=1',
  )
  if (tree.truncated || !Array.isArray(tree.tree))
    fail('The repository is too large for a complete safety check.', 'CONFLICT')
  const entries: Record<string, string> = Object.create(null)
  for (const item of tree.tree) {
    safePath(item.path)
    if (item.type === 'tree') continue
    entries[item.path] =
      item.type === 'blob' && item.mode === '100644' && shaPattern.test(item.sha) ? item.sha : 'unsafe'
  }
  return { head: sha, branch, entries }
}

export async function publishGithub(
  name: string,
  branch: string,
  expectedHead: string,
  files: Map<string, string | null>,
  message: string,
): Promise<string> {
  if (
    !shaPattern.test(expectedHead) ||
    !files.size ||
    files.size > 1000 ||
    !message.trim() ||
    message.length > 500 ||
    /[\u0000-\u001f]/u.test(message)
  )
    fail('The reviewed GitHub publication is invalid.')
  const snapshot = await inspectGithub(name, branch)
  if (snapshot.head !== expectedHead) fail('The GitHub branch changed. Review the export again.', 'CONFLICT')
  const base = repository(name)
  const commit = await request<{ tree: { sha: string } }>(base + '/git/commits/' + expectedHead)
  if (!shaPattern.test(commit.tree?.sha)) fail('GitHub returned an invalid commit tree.', 'INTERNAL')
  // Recheck file/directory conflicts at the Git write boundary as well as in the review.
  const directories = new Set<string>()
  for (const path of [...Object.keys(snapshot.entries), ...files.keys()]) {
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
      const parent = path.slice(0, i)
      if (files.has(path) && Object.hasOwn(snapshot.entries, parent))
        fail('An automation folder is blocked by a tracked file.', 'CONFLICT')
      directories.add(parent)
    }
  }
  const tree = []
  let totalBytes = 0
  for (const [path, content] of files) {
    safePath(path)
    if (directories.has(path) || snapshot.entries[path] === 'unsafe')
      fail('An automation path is not an ordinary tracked file.', 'CONFLICT')
    if (content === null && !snapshot.entries[path]) fail('A requested deletion is not tracked.')
    const size = Buffer.byteLength(content ?? '')
    totalBytes += size
    if (size > 10_000_000 || totalBytes > 30_000_000) fail('Automation output is too large.')
    tree.push({ path, mode: '100644', type: 'blob', ...(content === null ? { sha: null } : { content }) })
  }
  const createdTree = await request<{ sha: string }>(base + '/git/trees', 'POST', { base_tree: commit.tree.sha, tree })
  if (!shaPattern.test(createdTree.sha)) fail('GitHub returned an invalid new tree.', 'INTERNAL')
  if (createdTree.sha === commit.tree.sha) return expectedHead
  const created = await request<{ sha: string }>(base + '/git/commits', 'POST', {
    message: message.trim(),
    tree: createdTree.sha,
    parents: [expectedHead],
  })
  if (!shaPattern.test(created.sha)) fail('GitHub returned an invalid new commit.', 'INTERNAL')
  await request(base + '/git/refs/heads/' + branchPath(branch), 'PATCH', { sha: created.sha, force: false })
  return created.sha
}

export async function githubReviewBlob(name: string, sha: string) {
  if (!shaPattern.test(sha)) fail('Invalid review object.')
  const blob = await request<{ content: string; encoding: string }>(repository(name) + '/git/blobs/' + sha)
  if (blob.encoding !== 'base64') fail('GitHub returned an unreadable file.')
  return Buffer.from(blob.content, 'base64').toString('utf8')
}
