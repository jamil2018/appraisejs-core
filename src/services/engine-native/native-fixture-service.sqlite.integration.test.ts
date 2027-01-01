import { PrismaClient } from '@prisma/client'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import { nativeFixtureBytes } from '@/lib/engine-native/native-fixtures'
import { registerNativeFixture, resolveNativeFixtureBindings } from './native-fixture-service'

it('binds explicit immutable bytes to a project, rejects absent or conflicting bindings and resolves both direct and structured fixture references', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'native-fixtures-'))
  const file = path.join(root, 'fixture.db')
  await copyMigratedTestDatabase(file)
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + file } } })
  try {
    for (const id of ['project-a', 'project-b'])
      await client.targetProject.create({
        data: {
          id,
          kind: 'REMOTE_BLACK_BOX',
          canonicalIdentity: id,
          fingerprint: id,
          displayName: id,
          automationFramework: 'PLAYWRIGHT',
        },
      })
    const bytes = Buffer.from([0, 255, 1, 64, 65])
    const a = await registerNativeFixture(client, { projectId: 'project-a', name: 'test.bin', bytes })
    expect(await registerNativeFixture(client, { projectId: 'project-a', name: 'test.bin', bytes })).toEqual(a)
    expect(await client.engineNativeFixture.count()).toBe(1)
    const direct = { operationId: 'browser.forms.upload.file', inputs: { filePath: a.reference } }
    const structured = {
      operationId: 'browser.structured.operations.run.structured.locator.operation',
      inputs: { operation: 'setInputFiles', argumentsJson: JSON.stringify([[a.reference]]) },
    }
    const result = await resolveNativeFixtureBindings(client, 'project-a', [direct, structured])
    expect(result).toHaveLength(1)
    expect(nativeFixtureBytes(result[0])).toEqual(bytes)
    await expect(resolveNativeFixtureBindings(client, 'project-b', [direct])).rejects.toThrow(/unavailable/)
    await expect(
      resolveNativeFixtureBindings(client, 'project-a', [{ ...direct, inputs: { filePath: '/tmp/ambient.txt' } }]),
    ).rejects.toThrow(/registered/)
    const other = await registerNativeFixture(client, {
      projectId: 'project-a',
      name: 'test.bin',
      bytes: Buffer.from('new bytes'),
    })
    expect(other.reference).not.toBe(a.reference)
    await expect(
      resolveNativeFixtureBindings(client, 'project-a', [direct, { ...direct, inputs: { filePath: other.reference } }]),
    ).rejects.toThrow(/conflicting/)
    expect(nativeFixtureBytes((await resolveNativeFixtureBindings(client, 'project-a', [direct]))[0])).toEqual(bytes)
    await expect(
      registerNativeFixture(client, { projectId: 'project-a', name: '../test.bin', bytes }),
    ).rejects.toThrow()
    await expect(
      registerNativeFixture(client, { projectId: 'project-a', name: 'credentials.txt', bytes }),
    ).rejects.toThrow(/non-sensitive/)
    await expect(
      registerNativeFixture(client, {
        projectId: 'project-a',
        name: 'large.bin',
        bytes: Buffer.alloc(1024 * 1024 + 1),
      }),
    ).rejects.toThrow(/limit/)
    await client.engineNativeFixture.update({
      where: { targetProjectId_name_sha256: { targetProjectId: 'project-a', name: a.name, sha256: a.sha256 } },
      data: { bytes: Buffer.from('changed') },
    })
    await expect(resolveNativeFixtureBindings(client, 'project-a', [direct])).rejects.toThrow(/digest/)
  } finally {
    await client.$disconnect()
    await rm(root, { recursive: true, force: true })
  }
}, 90000)
