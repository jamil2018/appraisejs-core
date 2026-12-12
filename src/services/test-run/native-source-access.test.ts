import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { PrismaClient } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import { hashRuntimeCapsuleBytes, hashRuntimeCapsuleValue } from '@/lib/runtime-capsule'
import { TestRunArtifactAccessService } from './test-run-artifact-access-service'

// Isolate the filesystem/ownership boundary. Production parsers validate the full manifest/command schema.
vi.mock('@/lib/runtime-capsule', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/runtime-capsule')>()
  return {
    ...actual,
    parseCanonicalRuntimeCapsuleManifest: JSON.parse,
    parseCanonicalCapsuleCommandReceipt: JSON.parse,
    hashCapsuleCommandReceipt: actual.hashRuntimeCapsuleValue,
  }
})
it('serves only the native bytes and step mapping attested by this project, receipt and attempt', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'native-capsule-source-'))
  try {
    const project = 'pilot',
      runId = 'run-1',
      testRunId = 'row-1'
    const scope = { runId, expectedTargetProjectId: project, expectedTestRunId: testRunId }
    const storagePath = 'capsule'
    const directory = path.join(root, 'projects', project, storagePath)
    await fs.mkdir(directory, { recursive: true })
    const bytes = Buffer.from('reviewed code')
    const native = {
      version: 1,
      compiler: { id: 'appraise.native', version: '1' },
      target: 'playwright',
      script: 'appraise.playwright.cjs',
      sourceHash: hashRuntimeCapsuleBytes(bytes),
      planHash: 'plan-hash',
      scenarioRevisionId: 'approved-r1',
      caseTitle: 'Checkout',
      steps: [{ id: 'step-1', approvedStepId: 'approved-step-1', gherkinStep: 'Then inspect checkout' }],
    }
    const receipt = {
      nativeExecution: native,
      ownership: { targetProjectId: project, testRunId, runId },
      outputs: { report: { path: 'reports/cucumber.json' } },
    }
    const receiptHash = hashRuntimeCapsuleValue(receipt)
    const manifest = {
      projectId: project,
      runId,
      commandReceipt: { path: 'command-receipt.json', hash: receiptHash },
      files: [{ role: 'native-script', hash: native.sourceHash, path: native.script, size: bytes.length }],
    }
    const capsule = {
      id: 'capsule',
      targetProjectId: project,
      testRunId,
      storagePath,
      manifestHash: hashRuntimeCapsuleValue(manifest),
      manifestJson: JSON.stringify(manifest),
    }
    const attempt = { receiptHash, capsuleId: capsule.id }
    const db = {
      runtimeCapsule: { findFirst: vi.fn().mockResolvedValue(capsule) },
      testRun: {
        findUnique: vi.fn().mockResolvedValue({
          id: testRunId,
          runId,
          targetProjectId: project,
          runtimeCapsule: capsule,
          runtimeCapsuleExecutionAttempt: attempt,
          testCases: [],
        }),
      },
    }
    await fs.writeFile(path.join(directory, 'command-receipt.json'), JSON.stringify(receipt))
    const file = path.join(directory, native.script)
    await fs.writeFile(file, bytes)
    const service = new TestRunArtifactAccessService(db as unknown as PrismaClient, root)
    expect(await service.readNativeSource(scope)).toMatchObject({
      source: 'reviewed code',
      steps: native.steps,
      scenarioRevisionId: 'approved-r1',
      compiler: native.compiler,
    })
    attempt.receiptHash = 'different-attempt'
    await expect(service.readNativeSource(scope)).rejects.toMatchObject({ code: 'CONFLICT' })
    attempt.receiptHash = receiptHash
    await fs.writeFile(file, 'changed bytes')
    await expect(service.readNativeSource(scope)).rejects.toMatchObject({ code: 'CONFLICT' })
    await fs.unlink(file)
    await expect(service.readNativeSource(scope)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await fs.writeFile(path.join(root, 'elsewhere'), bytes)
    await fs.symlink(path.join(root, 'elsewhere'), file)
    await expect(service.readNativeSource(scope)).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(service.readNativeSource({ ...scope, expectedTargetProjectId: 'other' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

it.each([true, false])('uses the verified receipt to decide trace access (withheld=%s)', async withheld => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'trace-capsule-'))
  try {
    const project = 'project',
      runId = 'run-id',
      testRunId = 'run-row'
    const scope = { runId, expectedTargetProjectId: project, expectedTestRunId: testRunId }
    const directory = path.join(root, 'projects', project, 'capsule')
    const storedPath = 'traces/case.zip'
    await fs.mkdir(path.join(directory, 'traces'), { recursive: true })
    const bytes = Buffer.from('PK fixture trace')
    await fs.writeFile(path.join(directory, storedPath), bytes)
    const traces = {
      root: 'traces',
      suffix: '.zip',
      maxBytes: 2048,
      ...(withheld && { withheldReason: 'sensitive-edit-input' }),
    }
    const receipt = {
      ownership: { targetProjectId: project, runId, testRunId },
      outputs: { artifactEvidence: { traces } },
    }
    const receiptPath = 'command-receipt.json'
    await fs.writeFile(path.join(directory, receiptPath), JSON.stringify(receipt))
    const manifest = {
      projectId: project,
      runId,
      commandReceipt: { path: receiptPath, hash: hashRuntimeCapsuleValue(receipt) },
    }
    const attempt = { capsuleId: 'capsule', receiptHash: manifest.commandReceipt.hash }
    const db = {
      testRun: {
        findUnique: vi.fn().mockResolvedValue({
          id: testRunId,
          runId,
          targetProjectId: project,
          runtimeCapsuleExecutionAttempt: attempt,
          runtimeCapsule: {
            id: attempt.capsuleId,
            testRunId,
            targetProjectId: project,
            storagePath: 'capsule',
            manifestHash: hashRuntimeCapsuleValue(manifest),
            manifestJson: JSON.stringify(manifest),
          },
          testCases: [{ id: 'membership', testCaseId: 'case', tracePath: storedPath }],
        }),
      },
    }
    const access = new TestRunArtifactAccessService(db as unknown as PrismaClient, root)
    expect(await access.readTraceWithheldReason(scope)).toBe(withheld ? 'sensitive-edit-input' : null)
    expect(db.testRun.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { runId, id: testRunId, targetProjectId: project } }),
    )
    const trace = access.readBytes({ ...scope, kind: 'trace', testCaseId: 'case', storedPath })
    if (withheld)
      await expect(trace).rejects.toMatchObject({
        code: 'NOT_FOUND',
        details: { withheldReason: 'sensitive-edit-input' },
      })
    else await expect(trace).resolves.toMatchObject({ bytes })
    await expect(access.readTraceWithheldReason({ ...scope, expectedTargetProjectId: 'other' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    attempt.receiptHash = 'different-receipt'
    await expect(access.readTraceWithheldReason(scope)).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(access.readBytes({ ...scope, kind: 'trace', testCaseId: 'case', storedPath })).rejects.toMatchObject({
      code: 'CONFLICT',
    })
    attempt.receiptHash = manifest.commandReceipt.hash
    await fs.writeFile(path.join(directory, receiptPath), JSON.stringify({ ...receipt, outputs: {} }))
    await expect(access.readTraceWithheldReason(scope)).rejects.toMatchObject({ code: 'CONFLICT' })
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
