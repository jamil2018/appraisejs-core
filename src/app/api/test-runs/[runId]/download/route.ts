import { nativeCiIdentityCandidate, nativeCiIdentityReview } from '@/lib/engine-native/native-ci-identity-review'
import { nativeCiExecutionChoice } from '@/lib/engine-native/ci-eligibility'
import { NextRequest, NextResponse } from 'next/server'
import { zipBuffer, type ZipFile } from '@/lib/zip-buffer'
import prisma from '@/config/db-config'
import { journeyReportSealInclude, verifyReportBytes } from '@/services/test-run/journey-report-seal'
import { TestRunArtifactAccessService } from '@/services/test-run/test-run-artifact-access-service'
import { ServiceError } from '@/services/shared/errors'
import { opaqueArtifactError } from '@/app/api/test-runs/artifact-route-error'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { exportRetainedNativeArtifact } from '@/lib/engine-native/export'
import { zipNativeCiPackage } from '@/lib/engine-native/ci-package'
import {
  verifyNativeQualificationPermissionLedger,
  verifyNativeQualificationCredentialLedger,
  verifyNativeQualificationArtifactLedger,
  verifyNativeQualificationReceipt,
} from '@/services/engine-native/qualification-history'
import { ACTIVE_PROJECT_COOKIE } from '@/lib/active-project'

export const runtime = 'nodejs'

const MAX_CAPSULE_ARCHIVE_ENTRIES = 64
const MAX_CAPSULE_ARCHIVE_BYTES = 256 * 1024 * 1024

async function getDownloadTestRun(runId: string, targetProjectId: string) {
  return prisma.testRun.findFirst({
    where: { runId, targetProjectId },
    include: {
      ...journeyReportSealInclude,
      engineNativeQualification: true,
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
  return count > 0
}

function createZipDownloadResponse(zipBuffer: Buffer, runId: string) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5)
  return new NextResponse(new Uint8Array(zipBuffer), {
    status: 200,
    headers: {
      'Content-Type': 'application/zip',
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
    if (!targetProjectId) return NextResponse.json({ error: 'Test run not found' }, { status: 404 })
    const testRun = await getDownloadTestRun(runId, targetProjectId)
    if (!testRun) return NextResponse.json({ error: 'Test run not found' }, { status: 404 })

    if (testRun.engineNativeQualification) {
      const receipt = testRun.engineNativeQualification
      if (receipt.engine !== 'playwright' && receipt.engine !== 'selenium')
        throw new ServiceError('Invalid retained native engine.', 'CONFLICT', 409)
      const engine: 'playwright' | 'selenium' = receipt.engine
      const repository = new EngineNativeArtifactRepository(prisma)
      const scope = { repository, projectId: targetProjectId, engine, artifactHash: receipt.artifactHash }
      const retained = await repository.readHistorical(scope)
      if (request.nextUrl.searchParams.get('artifact') === 'native-source') {
        if (testRun.intent === 'QUALITY_JOURNEY')
          throw new ServiceError('Download executable Journey source from its approved Preparation.', 'CONFLICT', 409)
        return new NextResponse(new Uint8Array(await exportRetainedNativeArtifact(scope)), {
          headers: {
            'Content-Type': 'application/zip',
            'Content-Disposition': 'attachment;filename="appraise-' + engine + '-native.zip"',
            'Cache-Control': 'no-store',
          },
        })
      }
      if (request.nextUrl.searchParams.get('artifact') === 'native-ci') {
        const choice = nativeCiExecutionChoice(receipt)
        const protectedCandidate = nativeCiIdentityCandidate(receipt)
        const identityReviewHash = request.nextUrl.searchParams.get('ciIdentityReviewHash')
        if (
          testRun.intent !== 'INDEPENDENT' ||
          testRun.status !== 'COMPLETED' ||
          testRun.result !== 'PASSED' ||
          receipt.status !== 'COMPLETED' ||
          (!choice && !protectedCandidate)
        )
          throw new ServiceError(
            'A passing independent native run with a verified standard target or managed read-only scope is required.',
            'CONFLICT',
            409,
          )
        const active = await repository.read(scope)
        const result = verifyNativeQualificationReceipt(receipt, active)
        if (!result.cases.every(item => item.status === 'passed'))
          throw new ServiceError('Native result is not passing.', 'CONFLICT', 409)
        await verifyNativeQualificationPermissionLedger(prisma, receipt, active)
        await verifyNativeQualificationArtifactLedger(prisma, receipt, active, result)
        const identityReview = protectedCandidate ? nativeCiIdentityReview(active, receipt) : null
        if (
          (protectedCandidate && (!identityReview || identityReview.approval.hash !== identityReviewHash)) ||
          (!protectedCandidate && identityReviewHash !== null)
        )
          throw new ServiceError(
            'Explicit reviewed protected CI secret-reference approval is required.',
            'CONFLICT',
            409,
          )
        const options = identityReview ? { allowDataChanges: true, identityApproval: identityReview.approval } : choice!
        return new NextResponse(new Uint8Array(await zipNativeCiPackage(active, options)), {
          headers: {
            'Content-Type': 'application/zip',
            'Content-Disposition': 'attachment;filename="appraise-' + engine + '-native-ci.zip"',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        })
      }
      const archive: ZipFile[] = []
      if (receipt.status === 'COMPLETED') {
        const result = verifyNativeQualificationReceipt(receipt, retained)
        await verifyNativeQualificationPermissionLedger(prisma, receipt, retained)
        await verifyNativeQualificationCredentialLedger(prisma, receipt, retained)
        const artifacts = await verifyNativeQualificationArtifactLedger(prisma, receipt, retained, result)
        archive.push({ name: engine + '-native-report.json', bytes: Buffer.from(receipt.reportText!) })
        if (artifacts.length) {
          for (const artifact of artifacts)
            archive.push({
              name: 'native-artifacts/' + artifact.artifactId + '/' + artifact.fileName,
              bytes: artifact.bytes,
            })
          archive.push({
            name: 'native-artifacts/manifest.json',
            bytes: Buffer.from(JSON.stringify(artifacts.map(({ bytes, ...descriptor }) => {
              void bytes
              return descriptor
            }))),
          })
        }
      }
      archive.push({
        name: 'native-run-status.json',
        bytes: Buffer.from(
          JSON.stringify({
            engine,
            artifactHash: receipt.artifactHash,
            status: testRun.status,
            result: testRun.result,
            reportHash: receipt.reportHash,
            policyScope: receipt.policyScope,
            artifactManifestHash: receipt.artifactManifestHash,
            targetReviewHash: receipt.targetReviewHash,
            targetReview: receipt.targetReviewJson ? JSON.parse(receipt.targetReviewJson) : null,
            receiptHash: receipt.receiptHash,
          }),
        ),
      })
      // Native report and verified staged evidence remain native. Unbound runtime attachments
      // and historical executable export require their own reviewed custody.
      return createZipDownloadResponse(await zipBuffer(archive, { zlib: { level: 9 } }), runId)
    }
    if (request.nextUrl.searchParams.get('artifact') === 'native-source') {
      const native = await new TestRunArtifactAccessService().readNativeSource({
        runId,
        expectedTargetProjectId: targetProjectId,
      })
      if (!native) return NextResponse.json({ error: 'Native artifact not found.' }, { status: 404 })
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
      return NextResponse.json({ error: 'No run artifacts available for this test run' }, { status: 404 })
    return createZipDownloadResponse(await zipBuffer(archive, { zlib: { level: 9 } }), runId)
  } catch (error) {
    return opaqueArtifactError(error)
  }
}
