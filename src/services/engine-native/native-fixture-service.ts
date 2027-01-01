import type { Prisma, PrismaClient } from '@prisma/client'
import {
  fixtureDigest,
  nativeFixtureBytes,
  nativeFixtureMaxBytes,
  nativeFixtureName,
  nativeFixtureReference,
  nativeFixtureReferences,
  orderNativeFixtures,
  type NativeFixtureBinding,
} from '@/lib/engine-native/native-fixtures'
import { reviewablePath } from '@/lib/repository-collaboration/review-text'

type Client = Pick<Prisma.TransactionClient, 'engineNativeFixture'>

/** Register only bytes intentionally chosen by a human in the authoring UI. Never read a server-side path. */
export async function registerNativeFixture(
  client: Pick<PrismaClient, 'engineNativeFixture'>,
  input: { projectId: string; name: string; bytes: Uint8Array },
) {
  const name = nativeFixtureName.parse(input.name)
  if (!reviewablePath(name)) throw Error('Choose a non-sensitive synthetic test fixture file name.')
  if (input.bytes.byteLength > nativeFixtureMaxBytes) throw Error('Test fixture exceeds the 1 MiB file limit.')
  const sha256 = fixtureDigest(input.bytes)
  const identity = { targetProjectId: input.projectId, name, sha256 }
  const row = await client.engineNativeFixture.upsert({
    where: { targetProjectId_name_sha256: identity },
    update: {},
    create: { ...identity, bytes: Uint8Array.from(input.bytes) },
  })
  if (fixtureDigest(row.bytes) !== sha256) throw Error('A registered test fixture changed; choose a new file.')
  return { reference: nativeFixtureReference(name, sha256), name, sha256 }
}

/** Read only registered, exact project-bound bytes. No local path or cross-project fallback. */
export async function resolveNativeFixtureBindings(
  client: Client,
  projectId: string,
  steps: Parameters<typeof nativeFixtureReferences>[0],
) {
  const refs = nativeFixtureReferences(steps)
  const bindings: NativeFixtureBinding[] = []
  for (const ref of refs) {
    const row = await client.engineNativeFixture.findUnique({
      where: { targetProjectId_name_sha256: { targetProjectId: projectId, ...ref } },
    })
    if (!row)
      throw Error('The selected test fixture is unavailable in this project. Bind the exact file before review.')
    const binding = { ...ref, base64: Buffer.from(row.bytes).toString('base64') }
    nativeFixtureBytes(binding)
    bindings.push(binding)
  }
  return orderNativeFixtures(bindings)
}
