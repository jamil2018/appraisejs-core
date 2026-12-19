import { expect, it } from 'vitest'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import {
  materializeRuntimeCapsuleFile,
  resolveRuntimeCapsulePaths,
  writeContentAddressedBlob,
  verifyContentAddressedBlob,
} from '@/lib/runtime-capsule/storage'
import { hashRuntimeCapsuleBytes } from '@/lib/runtime-capsule/contracts'
import { bindChatGptPlainReply } from '@/services/conversation/chatgpt-reply-provider'

function record(label: string, values: Record<string, number>) {
  if (process.env.APPRAISE_PERF === '1') console.log(JSON.stringify({ label, ...values }))
}

it('keeps capsule files independent across concurrent copies, warm reads and corruption', async () => {
  const appraiseRoot = await mkdtemp(join(tmpdir(), 'capsule-io-'))
  try {
    const bytes = Buffer.alloc(1024 * 1024, 42)
    const contentHash = hashRuntimeCapsuleBytes(bytes)
    const projectId = 'bench'
    const paths = resolveRuntimeCapsulePaths({ appraiseRoot, projectId, validationHash: contentHash, runId: 'run' })
    const blob = { appraiseRoot, projectId, contentHash, expectedSize: bytes.length }
    const { path: blobPath } = await writeContentAddressedBlob({ ...blob, bytes })
    const file = { paths, blobPath, filePath: 'features/benchmark.feature', contentHash, expectedSize: bytes.length }
    const start = performance.now()
    expect(await materializeRuntimeCapsuleFile(file)).toBe('created')
    const warm = performance.now()
    expect(await materializeRuntimeCapsuleFile(file)).toBe('unchanged')
    const verify = performance.now()
    expect(await verifyContentAddressedBlob(blob)).toBe('ready')
    record('capsule', { createMs: warm - start, reuseMs: verify - warm, verifyMs: performance.now() - verify })
    const race = { ...file, filePath: 'features/race.feature' }
    const results = await Promise.all([materializeRuntimeCapsuleFile(race), materializeRuntimeCapsuleFile(race)])
    expect(results.sort()).toEqual(['created', 'unchanged'])
    const destination = join(paths.capsuleRoot, file.filePath)
    await writeFile(destination, Buffer.alloc(bytes.length, 1))
    await expect(materializeRuntimeCapsuleFile(file)).rejects.toThrow(/differs/)
    expect((await readFile(blobPath)).equals(bytes)).toBe(true)
    await writeFile(blobPath, Buffer.alloc(bytes.length, 2))
    expect(await verifyContentAddressedBlob(blob)).toBe('corrupt')
  } finally {
    await rm(appraiseRoot, { recursive: true, force: true })
  }
})

it('measures first chat text from a local stream separately from provider latency', async () => {
  const delta = { type: 'response.output_text.delta', delta: 'Sample' }
  const terminal = {
    type: 'response.completed',
    response: {
      id: 'sample',
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Sample' }] }],
    },
  }
  const transport: typeof fetch = async url =>
    String(url).endsWith('/models')
      ? Response.json({ models: [{ slug: 'gpt-6.2-sol', visibility: 'list' }] })
      : new Response([delta, terminal].map(v => 'data: ' + JSON.stringify(v) + '\n\n').join(''), {
          headers: { 'Content-Type': 'text/event-stream' },
        })
  const signal = AbortSignal.timeout(5000)
  for (const attempt of ['cold', 'warm']) {
    const start = performance.now()
    const provider = await bindChatGptPlainReply(async () => 'fixture', signal, 'gpt-6.2-sol', transport)
    if (provider.status !== 'ready') throw Error(provider.status)
    const bound = performance.now()
    let first: number | undefined
    const reply = await provider.send('Example', signal, () => {
      first ??= performance.now()
    })
    expect(reply).toMatchObject({ status: 'completed', text: 'Sample' })
    expect(first).toBeDefined()
    record('chat-' + attempt, { bindMs: bound - start, firstDeltaMs: first! - start })
  }
})

it('compares run list payloads on a 100-case run', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'run-list-'))
  const file = join(dir, 'runs.db')
  const db = new PrismaClient({ datasourceUrl: 'file:' + file })
  try {
    await copyMigratedTestDatabase(file)
    const targetProjectId = 'project'
    await db.targetProject.create({
      data: {
        id: targetProjectId,
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: 'test',
        displayName: 'Project',
        fingerprint: 'fixture',
      },
    })
    const env = await db.environment.create({
      data: { name: 'bench', baseUrl: 'https://example.invalid', targetProjectId },
    })
    const run = await db.testRun.create({ data: { name: 'bench', environmentId: env.id, targetProjectId } })
    const cases = Array.from({ length: 100 }, (_, i) => ({
      id: 'case-' + i,
      title: 'Case ' + i,
      description: 'Fixture',
      targetProjectId,
    }))
    await db.testCase.createMany({ data: cases })
    await db.testRunTestCase.createMany({ data: cases.map(item => ({ testRunId: run.id, testCaseId: item.id })) })
    const old = await db.testRun.findMany({
      where: { targetProjectId },
      include: { testCases: true, environment: true, tags: true },
    })
    const projected = await db.testRun.findMany({
      where: { targetProjectId },
      include: {
        _count: { select: { testCases: true } },
        environment: { select: { name: true } },
        tags: { select: { id: true, name: true, type: true } },
      },
    })
    expect(projected[0]._count.testCases).toBe(old[0].testCases.length)
    const before = Buffer.byteLength(JSON.stringify(old)),
      after = Buffer.byteLength(JSON.stringify(projected))
    expect(after).toBeLessThan(before)
    record('list', { before, after })
  } finally {
    await db.$disconnect()
    await rm(dir, { recursive: true, force: true })
  }
}, 30000)
