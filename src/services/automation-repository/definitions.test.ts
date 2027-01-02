import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { afterEach, expect, it } from 'vitest'

import { readCollaborationSnapshot } from '@/lib/repository-collaboration/reader'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'

import { portableDefinitions } from './definitions'

const workspaces: string[] = []
afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

it('exports a stable scoped graph without writing collaboration identities or environment secrets', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'appraise-definitions-'))
  workspaces.push(root)
  const databasePath = path.join(root, 'appraise.db')
  await copyMigratedTestDatabase(databasePath)
  const client = new PrismaClient({ datasources: { db: { url: `file:${databasePath}?connection_limit=1` } } })
  try {
    for (const projectId of ['first', 'second']) {
      await createTargetProjectFixture(client, {
        id: projectId,
        kind: 'REMOTE_BLACK_BOX',
        canonicalIdentity: `url:https://${projectId}.example.test`,
        normalizedRemoteOrigin: `https://${projectId}.example.test`,
        displayName: projectId,
        fingerprint: `fingerprint-${projectId}`,
      })
      const testModule = await client.module.create({
        data: { id: `module-${projectId}`, name: projectId, targetProjectId: projectId },
      })
      const testCase = await client.testCase.create({
        data: { id: `case-${projectId}`, title: `Case ${projectId}`, description: '', targetProjectId: projectId },
      })
      await client.testSuite.create({
        data: {
          id: `suite-${projectId}`,
          name: 'Smoke',
          moduleId: testModule.id,
          targetProjectId: projectId,
          testCases: { connect: { id: testCase.id } },
        },
      })
      await client.environment.create({
        data: {
          name: 'Production',
          baseUrl: `https://${projectId}.secret.example`,
          username: 'private-user',
          passwordEnvironmentVariable: 'SECRET_PASSWORD',
          targetProjectId: projectId,
        },
      })
    }
    const first = await client.$transaction(tx => portableDefinitions('first', tx))
    const repeat = await client.$transaction(tx => portableDefinitions('first', tx))
    const other = await client.$transaction(tx => portableDefinitions('second', tx))
    expect(first).toEqual(repeat)
    expect(first.get('appraise/definitions/manifest.json')).not.toEqual(other.get('appraise/definitions/manifest.json'))
    expect([...first.values()].join('\n')).not.toMatch(/secret\.example|private-user|SECRET_PASSWORD|second\.example/)
    expect(await client.collaborationEntityMap.count()).toBe(0)
    const snapshotRoot = path.join(root, 'appraise', 'definitions')
    await mkdir(snapshotRoot, { recursive: true })
    for (const [file, content] of first) {
      const destination = path.join(root, file)
      await mkdir(path.dirname(destination), { recursive: true })
      await writeFile(destination, content)
    }
    const decoded = await readCollaborationSnapshot(snapshotRoot)
    expect(new Set(decoded.records.map(record => record.kind))).toEqual(
      new Set(['module', 'test-case', 'test-suite', 'environment-reference']),
    )
    expect(decoded.records.find(record => record.kind === 'test-suite')?.payload.testCasePortableIds).toEqual([
      decoded.records.find(record => record.kind === 'test-case')?.portableId,
    ])
  } finally {
    await client.$disconnect()
  }
})

it('blocks local addresses and credentials in authored definition text', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'appraise-definitions-'))
  workspaces.push(root)
  const databasePath = path.join(root, 'appraise.db')
  await copyMigratedTestDatabase(databasePath)
  const client = new PrismaClient({ datasources: { db: { url: `file:${databasePath}?connection_limit=1` } } })
  try {
    await createTargetProjectFixture(client, {
      id: 'unsafe',
      kind: 'REMOTE_BLACK_BOX',
      canonicalIdentity: 'url:https://example.test',
      normalizedRemoteOrigin: 'https://example.test',
      displayName: 'Unsafe',
      fingerprint: 'fingerprint-unsafe',
    })
    await client.module.create({
      data: { id: 'module-unsafe', name: 'Open http://localhost:3000', targetProjectId: 'unsafe' },
    })
    await expect(client.$transaction(tx => portableDefinitions('unsafe', tx))).rejects.toThrow(
      /sensitive or local data/,
    )
  } finally {
    await client.$disconnect()
  }
})
