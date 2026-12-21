import { NextRequest, NextResponse } from 'next/server'
import { zipBuffer, type ZipFile } from '@/lib/zip-buffer'
import prisma from '@/config/db-config'
import { journeyReportSealInclude, verifyReportBytes } from '@/services/test-run/journey-report-seal'
import { TestRunArtifactAccessService } from '@/services/test-run/test-run-artifact-access-service'
import { ServiceError } from '@/services/shared/errors'
import { opaqueArtifactError } from '@/app/api/test-runs/artifact-route-error'
import { ACTIVE_PROJECT_COOKIE } from '@/lib/active-project'

export const runtime = 'nodejs'

const MAX_CAPSULE_ARCHIVE_ENTRIES = 64
const MAX_CAPSULE_ARCHIVE_BYTES = 256 * 1024 * 1024
const privateNoStore = { 'Cache-Control': 'private, no-store' }

async function getDownloadTestRun(runId: string, targetProjectId: string) {
  return prisma.testRun.findFirst({
    where: { runId, targetProjectId },
    include: {
      ...journeyReportSealInclude,
      testCases: { select: { id: true, testCaseId: true, tracePath: true } },
    },
  })
}

async function addCapsuleDownloadArtifacts(
  archive: ZipFile[],
  testRun: NonNullable<Awaited<ReturnType<typeof getDownloadTestRun>>>,
) {
  const access = new TestRunArtifactAccessService(prisma)
  let count = 0
  let totalBytes = 0
  const append = (bytes: Buffer, archivePath: string) => {
    if (count + 1 > MAX_CAPSULE_ARCHIVE_ENTRIES || totalBytes + bytes.length > MAX_CAPSULE_ARCHIVE_BYTES)
      throw new ServiceError('Capsule artifact archive exceeds its aggregate limit.', 'CONFLICT', 409)
    archive.push({ bytes, name: archivePath })
    count += 1
    totalBytes += bytes.length
  }

  const native = await access.readNativeSource({
    runId: testRun.runId,
    expectedTargetProjectId: testRun.targetProjectId,
  })
  if (native) append(Buffer.from(native.source), native.filename)
  for (const item of [
    { kind: 'report' as const, archivePath: 'cucumber.json' },
    { kind: 'log' as const, archivePath: 'logs/cucumber.log' },
  ]) {
    try {
      const artifact = await access.readBytes({
        runId: testRun.runId,
        kind: item.kind,
        expectedTargetProjectId: testRun.targetProjectId,
      })
      if (item.kind === 'report' && verifyReportBytes(testRun, artifact.bytes) === 'mismatch')
        throw new ServiceError('Report bytes do not match the sealed run evidence.', 'CONFLICT', 409)
      append(artifact.bytes, item.archivePath)
    } catch (error) {
      if (!(error instanceof ServiceError) || error.statusCode !== 404) throw error
    }
  }

  for (const testCase of testRun.testCases) {
    if (!testCase.tracePath) continue
    try {
      const artifact = await access.readBytes({
        runId: testRun.runId,
        kind: 'trace',
        testCaseId: testCase.id,
        storedPath: testCase.tracePath,
        expectedTargetProjectId: testRun.targetProjectId,
      })
      append(artifact.bytes, `traces/${testCase.testCaseId}.zip`)
    } catch (error) {
      if (!(error instanceof ServiceError) || error.details?.withheldReason !== 'sensitive-edit-input') throw error
    }
  }
  if (count > 0 && !native && !archive.some(file => file.name === 'cucumber.json' && file.bytes.length > 0)) {
    append(
      Buffer.from(
        'No Cucumber report data is available for this run. Other artifacts do not establish a passing result.\n',
      ),
      'report-unavailable.txt',
    )
  }
  return count > 0
}

function createZipDownloadResponse(zipBuffer: Buffer, runId: string) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5)
  return new NextResponse(new Uint8Array(zipBuffer), {
    status: 200,
    headers: {
      'Content-Type': 'application/zip',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `attachment; filename="test-run-${runId}-${timestamp}.zip"`,
      'Content-Length': zipBuffer.length.toString(),
    },
  })
}

/** Downloads only artifacts sealed by the TestRun's runtime capsule. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params
  try {
    const targetProjectId =
      request.nextUrl.searchParams.get('targetProjectId') ?? request.cookies.get(ACTIVE_PROJECT_COOKIE)?.value
    if (!targetProjectId)
      return NextResponse.json({ error: 'Test run not found' }, { status: 404, headers: privateNoStore })
    const testRun = await getDownloadTestRun(runId, targetProjectId)
    if (!testRun) return NextResponse.json({ error: 'Test run not found' }, { status: 404, headers: privateNoStore })

    if (request.nextUrl.searchParams.get('artifact') === 'native-source') {
      const native = await new TestRunArtifactAccessService().readNativeSource({
        runId,
        expectedTargetProjectId: targetProjectId,
      })
      if (!native)
        return NextResponse.json({ error: 'Native artifact not found.' }, { status: 404, headers: privateNoStore })
      return new NextResponse(native.source, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': `attachment; filename="${native.filename}"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    }
    const archive: ZipFile[] = []
    if (!(await addCapsuleDownloadArtifacts(archive, testRun)))
      return NextResponse.json(
        { error: 'No run artifacts available for this test run' },
        { status: 404, headers: privateNoStore },
      )
    return createZipDownloadResponse(await zipBuffer(archive, { zlib: { level: 9 } }), runId)
  } catch (error) {
    const response = opaqueArtifactError(error)
    response.headers.set('Cache-Control', 'private, no-store')
    return response
  }
}
