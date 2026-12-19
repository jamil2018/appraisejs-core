import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { profileDirectory } from './claude-code-cli'

const retentionMs = 24 * 60 * 60_000
const maxScopes = 128
const hex = (value: string) => createHash('sha256').update(value).digest('hex')

export type ClaudeNativeSessionRequest = {
  key: string
  turn: string
  previousTurn?: string
  continuationPrompt?: string
}

export type ClaudeNativeSessionDispatch = {
  id: string
  resume: boolean
  cwd: string
  input: string
}

type Record = {
  id?: string
  turn?: string
  pending?: string
  pendingId?: string
  pendingSince?: number
  cleanupUnproven?: boolean
  failed?: string
  retired?: string[]
  transcript?: string
  expires: number
}

async function privateDirectory(directory: string) {
  await mkdir(directory, { mode: 0o700, recursive: true })
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.() || info.mode & 0o077)
    throw new Error('Claude Code session workspace must be private.')
}

async function readRecord(filename: string): Promise<Record | undefined> {
  try {
    const info = await lstat(filename)
    if (!info.isFile() || info.isSymbolicLink() || info.uid !== process.getuid?.() || info.mode & 0o077)
      throw new Error('Claude Code session state must be private.')
    const data = JSON.parse(await readFile(filename, 'utf8')) as Record
    if (!data || !Number.isFinite(data.expires) || typeof data.pending !== 'string') return undefined
    return data
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

async function writeRecord(filename: string, value: Record) {
  const temporary = `${filename}.${randomUUID()}.tmp`
  await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
  try {
    await rename(temporary, filename)
  } finally {
    await rm(temporary, { force: true })
  }
}

async function findTranscript(profile: string, id: string) {
  const projects = path.join(profile, 'projects')
  const entries = await readdir(projects, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  if (entries.length > 1024) return
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === '.' || entry.name === '..') continue
    const relative = path.join('projects', entry.name, `${id}.jsonl`)
    const info = await lstat(path.join(profile, relative)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    if (info?.isFile() && !info.isSymbolicLink() && info.uid === process.getuid?.()) return relative
  }
}

function transcriptPath(profile: string, record: Record) {
  if (!record.id || !record.transcript || !/^[a-f0-9-]{36}$/.test(record.id)) return
  const parts = record.transcript.split(path.sep)
  if (parts.length !== 3 || parts[0] !== 'projects' || !parts[1] || parts[1] === '.' || parts[1] === '..') return
  if (parts[2] !== `${record.id}.jsonl`) return
  return path.join(profile, ...parts)
}

async function cleanupTranscript(profile: string, id: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) return
  const relative = await findTranscript(profile, id)
  if (!relative) return
  const transcript = path.join(/* turbopackIgnore: true */ profile, relative)
  await rm(transcript, { force: true })
  await rm(path.join(path.dirname(transcript), id), { recursive: true, force: true })
}

async function prune(root: string, profile: string) {
  const entries = await readdir(root, { withFileTypes: true })
  const scopes = await Promise.all(
    entries
      .filter(entry => entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name))
      .map(async entry => {
        const directory = path.join(root, entry.name)
        const record = await readRecord(path.join(directory, 'state.json')).catch(() => undefined)
        const modified = (await lstat(directory)).mtimeMs
        const locked = await lstat(path.join(directory, 'dispatch.lock'))
          .then(info => info.mtimeMs > Date.now() - 190_000)
          .catch(() => false)
        return { directory, record, expires: record?.expires ?? 0, modified, locked }
      }),
  )
  scopes.sort((a, b) => b.expires - a.expires)
  for (const [index, scope] of scopes.entries()) {
    if (scope.locked || (!scope.record && scope.modified > Date.now() - 190_000)) continue
    if (scope.record?.cleanupUnproven) continue
    if (scope.record?.pending && (scope.record.pendingSince ?? 0) > Date.now() - 190_000) continue
    if (!(scope.expires <= Date.now() || (index >= maxScopes && !scope.record?.pending))) continue
    for (const id of [scope.record?.id, scope.record?.pendingId, ...(scope.record?.retired ?? [])])
      if (id) await cleanupTranscript(profile, id)
    await rm(scope.directory, { recursive: true, force: true })
  }
}

export async function prepareClaudeNativeSession(
  request: ClaudeNativeSessionRequest,
  identity: { accountFingerprint: string; executableSha256: string },
  prompt: string,
): Promise<{
  dispatch: ClaudeNativeSessionDispatch
  complete: (sessionId?: string) => Promise<void>
  abandon: () => Promise<void>
  hold: () => Promise<void>
}> {
  if (!request.key || !request.turn || request.key.length > 512 || request.turn.length > 512)
    throw new Error('Claude Code session scope is invalid.')
  const profile = await profileDirectory()
  const root = path.join(profile, 'native-sessions')
  await privateDirectory(root)
  await prune(root, profile)
  const directory = path.join(
    root,
    hex(JSON.stringify([request.key, identity.accountFingerprint, identity.executableSha256])),
  )
  await privateDirectory(directory)
  const workspace = path.join(directory, 'workspace')
  await privateDirectory(workspace)
  const filename = path.join(directory, 'state.json')
  const lock = path.join(directory, 'dispatch.lock')
  try {
    await writeFile(lock, String(Date.now()), { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    const info = await lstat(lock)
    if (info.mtimeMs > Date.now() - 190_000) throw new Error('Claude Code session already has a turn in progress.')
    await rm(lock)
    await writeFile(lock, String(Date.now()), { mode: 0o600, flag: 'wx' })
  }
  try {
    const prior = await readRecord(filename)
    if (prior?.cleanupUnproven) throw new Error('Claude Code session cleanup is unverified.')
    const turn = hex(request.turn)
    const previous = request.previousTurn && hex(request.previousTurn)
    if (prior?.pending && (prior.pendingSince ?? 0) > Date.now() - 190_000)
      throw new Error('Claude Code session already has a turn in progress.')
    if (prior?.pending === turn || prior?.turn === turn || prior?.failed === turn)
      throw new Error('Claude Code turn was already dispatched.')
    const transcript = prior && transcriptPath(profile, prior)
    const present = transcript
      ? await lstat(transcript)
          .then(info => info.isFile() && !info.isSymbolicLink() && info.uid === process.getuid?.())
          .catch(() => false)
      : false
    const resume = !!(
      prior &&
      prior.expires > Date.now() &&
      prior.id &&
      prior.turn === previous &&
      !prior.pending &&
      present
    )
    const id = resume ? prior!.id! : randomUUID()
    const retired = [
      ...(prior?.retired ?? []),
      ...(resume || !prior?.id ? [] : [prior.id]),
      ...(prior?.pendingId ? [prior.pendingId] : []),
    ]
    for (const previousId of retired) await cleanupTranscript(profile, previousId)
    await writeRecord(filename, {
      pending: turn,
      pendingId: id,
      pendingSince: Date.now(),
      failed: prior?.pending || prior?.failed,
      retired: retired.slice(-32),
      expires: Date.now() + retentionMs,
    })
    return {
      dispatch: {
        id,
        resume,
        cwd: workspace,
        input: resume ? request.continuationPrompt || prompt : prompt,
      },
      async complete(sessionId?: string) {
        if (sessionId !== id) return
        const current = await readRecord(filename)
        if (current?.pending !== turn) return
        const transcript = await findTranscript(profile, id)
        await writeRecord(filename, {
          id,
          turn,
          pending: '',
          failed: current.failed,
          retired: current.retired,
          transcript,
          expires: Date.now() + retentionMs,
        })
        await rm(lock, { force: true })
      },
      async abandon() {
        const current = await readRecord(filename)
        if (current?.pending !== turn) return
        await cleanupTranscript(profile, id)
        await writeRecord(filename, {
          pending: '',
          failed: turn,
          retired: [...(current.retired ?? []), id].slice(-32),
          expires: Date.now() + retentionMs,
        })
        await rm(lock, { force: true })
      },
      async hold() {
        const current = await readRecord(filename)
        if (current?.pending !== turn) return
        await writeRecord(filename, { ...current, cleanupUnproven: true })
      },
    }
  } catch (error) {
    await rm(lock, { force: true })
    throw error
  }
}
