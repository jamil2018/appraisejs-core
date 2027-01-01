import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import prisma from '@/config/db-config'
import { ACTIVE_PROJECT_COOKIE, requireActiveProject } from '@/lib/active-project'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import {
  verifyNativeQualificationArtifactLedger,
  verifyNativeQualificationPermissionLedger,
  verifyNativeQualificationCredentialLedger,
  verifyNativeQualificationReceipt,
} from '@/services/engine-native/qualification-history'

export const runtime = 'nodejs'
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ runId: string; artifactId: string }> },
) {
  try {
    const { runId, artifactId } = await params
    if (!z.string().uuid().safeParse(artifactId).success) throw Error()
    const targetProjectId =
      request.nextUrl.searchParams.get('targetProjectId') ?? request.cookies.get(ACTIVE_PROJECT_COOKIE)?.value
    if (!targetProjectId) throw Error()
    const active = await requireActiveProject(targetProjectId)
    if (active.id !== targetProjectId) throw Error()
    const run = await prisma.testRun.findFirst({
      where: { runId, targetProjectId },
      include: { engineNativeQualification: true },
    })
    const receipt = run?.engineNativeQualification
    if (
      !receipt ||
      receipt.status !== 'COMPLETED' ||
      !receipt.artifactManifestHash ||
      (receipt.engine !== 'playwright' && receipt.engine !== 'selenium')
    )
      throw Error()
    const retained = await new EngineNativeArtifactRepository(prisma).readHistorical({
      projectId: targetProjectId,
      engine: receipt.engine,
      artifactHash: receipt.artifactHash,
    })
    const result = verifyNativeQualificationReceipt(receipt, retained)
    await verifyNativeQualificationPermissionLedger(prisma, receipt, retained)
    await verifyNativeQualificationCredentialLedger(prisma, receipt, retained)
    const artifacts = await verifyNativeQualificationArtifactLedger(prisma, receipt, retained, result)
    const artifact = artifacts.find(f => f.artifactId === artifactId)
    if (!artifact) throw Error()
    return new NextResponse(new Uint8Array(artifact.bytes), {
      headers: {
        'Content-Type': artifact.kind === 'screenshot' ? 'image/png' : 'application/octet-stream',
        'Content-Disposition':
          (artifact.kind === 'screenshot' ? 'inline' : 'attachment') + '; filename="' + artifact.fileName + '"',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Content-Length': artifact.bytes.length.toString(),
      },
    })
  } catch {
    return new NextResponse('Native artifact unavailable.', {
      status: 404,
      headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
    })
  }
}
