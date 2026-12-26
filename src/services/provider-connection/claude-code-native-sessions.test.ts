import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { journeyArguments } from './claude-code-cli'
import { prepareClaudeNativeSession } from './claude-code-native-sessions'

const identity = { accountFingerprint: 'a'.repeat(64), executableSha256: 'b'.repeat(64) }
let home: string

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'claude-native-session-test-'))
  vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', home)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

async function transcript(id: string) {
  const directory = path.join(home, '.appraise-claude-code', 'projects', 'owned-workspace')
  await mkdir(directory, { recursive: true })
  const filename = path.join(directory, `${id}.jsonl`)
  await writeFile(filename, '{"type":"user"}\n')
  return filename
}

it('uses a private cwd and exact native session flags, then resumes only the matching completed turn', async () => {
  const first = await prepareClaudeNativeSession({ key: 'chat:one', turn: 'first' }, identity, 'full first')
  expect(first.dispatch).toMatchObject({ resume: false, input: 'full first' })
  expect(first.dispatch.cwd).toContain(path.join('.appraise-claude-code', 'native-sessions'))
  expect(journeyArguments(undefined, { nativeSession: first.dispatch })).toContain('--session-id')
  expect(journeyArguments(undefined, { nativeSession: first.dispatch })).not.toContain('--no-session-persistence')
  await transcript(first.dispatch.id)
  await first.complete(first.dispatch.id)

  const second = await prepareClaudeNativeSession(
    { key: 'chat:one', turn: 'second', previousTurn: 'first', continuationPrompt: 'new message only' },
    identity,
    'complete fallback prompt',
  )
  expect(second.dispatch).toMatchObject({ id: first.dispatch.id, resume: true, input: 'new message only' })
  expect(journeyArguments(undefined, { nativeSession: second.dispatch })).toContain('--resume')
  await second.abandon()
  await expect(prepareClaudeNativeSession({ key: 'chat:one', turn: 'second' }, identity, 'retry')).rejects.toThrow(
    'already dispatched',
  )
})

it('uses the full prompt after transcript loss or a changed account and clears a mismatched prior transcript', async () => {
  const first = await prepareClaudeNativeSession({ key: 'journey:one', turn: 'one' }, identity, 'full one')
  const oldTranscript = await transcript(first.dispatch.id)
  await first.complete(first.dispatch.id)
  const newAccount = await prepareClaudeNativeSession(
    { key: 'journey:one', turn: 'two', previousTurn: 'one', continuationPrompt: 'short' },
    { ...identity, accountFingerprint: 'c'.repeat(64) },
    'complete two',
  )
  expect(newAccount.dispatch).toMatchObject({ resume: false, input: 'complete two' })
  await newAccount.abandon()

  const mismatch = await prepareClaudeNativeSession(
    { key: 'journey:one', turn: 'three', previousTurn: 'wrong', continuationPrompt: 'short' },
    identity,
    'complete three',
  )
  expect(mismatch.dispatch).toMatchObject({ resume: false, input: 'complete three' })
  await expect(readFile(oldTranscript)).rejects.toMatchObject({ code: 'ENOENT' })
  await mismatch.abandon()
})

it('prevents simultaneous dispatch for the same scope and refuses to resume without a transcript', async () => {
  const pair = await Promise.allSettled([
    prepareClaudeNativeSession({ key: 'chat:two', turn: 'one' }, identity, 'one'),
    prepareClaudeNativeSession({ key: 'chat:two', turn: 'other' }, identity, 'other'),
  ])
  expect(pair.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  const winner = pair.find(result => result.status === 'fulfilled')
  if (winner?.status !== 'fulfilled') throw new Error('Expected a dispatch.')
  await winner.value.complete(winner.value.dispatch.id)
  const next = await prepareClaudeNativeSession(
    { key: 'chat:two', turn: 'two', previousTurn: 'one', continuationPrompt: 'short' },
    identity,
    'full two',
  )
  expect(next.dispatch).toMatchObject({ resume: false, input: 'full two' })
  await next.abandon()
})

it('holds unknown child cleanup without automatic reuse or transcript deletion', async () => {
  const first = await prepareClaudeNativeSession({ key: 'chat:held', turn: 'one' }, identity, 'one')
  const ownedTranscript = await transcript(first.dispatch.id)
  await first.hold()
  await expect(
    prepareClaudeNativeSession({ key: 'chat:held', turn: 'two', previousTurn: 'one' }, identity, 'full two'),
  ).rejects.toThrow('already has a turn in progress')
  await expect(readFile(ownedTranscript, 'utf8')).resolves.toContain('user')
})
