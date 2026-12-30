import { NextResponse } from 'next/server'
import { z } from 'zod'

import prisma from '@/config/db-config'
import { StepDefinitionExtensionService } from '@/services/step-definition/step-definition-extension-service'

export const dynamic = 'force-dynamic'
const extensions = new StepDefinitionExtensionService(prisma)

/** Asked every second or so while a draft is open in VS Code or Cursor. A server action would hold up navigation. */
export async function GET(_request: Request, { params }: { params: Promise<{ draftId: string }> }) {
  const draftId = z.guid().safeParse((await params).draftId)
  if (!draftId.success) return NextResponse.json({ error: 'Unknown draft.' }, { status: 404 })
  return NextResponse.json(await extensions.readEditorChanges(draftId.data), {
    headers: { 'cache-control': 'no-store' },
  })
}
