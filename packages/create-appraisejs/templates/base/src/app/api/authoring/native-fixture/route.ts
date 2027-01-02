import { z } from 'zod'
import prisma from '@/config/db-config'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { isFromOwnPage } from '@/lib/local-page-request'
import { nativeFixtureMaxBytes, nativeFixtureName } from '@/lib/engine-native/native-fixtures'
import { registerNativeFixture } from '@/services/engine-native/native-fixture-service'

export const runtime = 'nodejs'
const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
const query = z.object({ project: z.guid(), name: nativeFixtureName }).strict()
const reject = (status: number, error: string) => Response.json({ error }, { status, headers })
async function readFixture(request: Request) {
  const reader = request.body?.getReader()
  if (!reader) return undefined
  const buffer = new Uint8Array(nativeFixtureMaxBytes)
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return buffer.slice(0, size)
      if (size + value.length > buffer.length) return undefined
      buffer.set(value, size)
      size += value.length
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}
/** Human-only, explicit local page selection of a public/synthetic input fixture. */
export async function POST(request: Request) {
  if (!isFromOwnPage(request)) return reject(403, 'Select a fixture from the AppraiseJS authoring page.')
  if (request.headers.get('content-type') !== 'application/octet-stream') return reject(415, 'Choose a fixture file.')
  const params = new URL(request.url).searchParams
  const parsed = query.safeParse(Object.fromEntries(params))
  if (!parsed.success || params.size !== 2)
    return reject(400, 'Select a portable fixture file name and an active project.')
  try {
    const project = await requireActiveProjectForMutation(parsed.data.project)
    if (!project.automationFramework)
      return reject(409, 'Choose the project automation engine before binding a fixture.')
    const bytes = await readFixture(request)
    if (!bytes) return reject(413, 'Fixture files are limited to 1 MiB.')
    const result = await registerNativeFixture(prisma, { projectId: project.id, name: parsed.data.name, bytes })
    return Response.json(result, { headers })
  } catch {
    return reject(
      409,
      'The fixture could not be bound to this project. Choose a non-sensitive synthetic fixture and try again.',
    )
  }
}
