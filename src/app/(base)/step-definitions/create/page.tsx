import React from 'react'
import { LayoutTemplate } from 'lucide-react'
import { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { readStepDraftOffer, stepDraftOfferSchema } from '@/services/conversation/editor-handoff'
import { ServiceError } from '@/services/shared/errors'
import prisma from '@/config/db-config'
import { StepDefinitionDraftEditor } from '../step-definition-draft-editor'

export const metadata: Metadata = {
  title: 'Create Reusable Step',
  description: 'Create and publish a shared reusable Step Definition',
}

const CreateStepDefinition = async ({
  searchParams,
}: {
  searchParams?: Promise<{ fromChat?: string; offer?: string; project?: string }>
} = {}) => {
  const params = await searchParams
  const project = await requireActiveProjectForMutation(params?.project)
  let proposal
  let projectName: string | undefined
  if (params?.fromChat !== undefined || params?.offer !== undefined) {
    const scope = stepDraftOfferSchema.safeParse({
      projectId: project.id,
      conversationId: params.fromChat,
      messageId: params.offer,
    })
    if (!scope.success) notFound()
    const offer = await readStepDraftOffer(scope.data).catch(error => {
      if (error instanceof ServiceError && error.code === 'NOT_FOUND') notFound()
      throw error
    })
    const saved = await prisma.stepDefinitionDraft.findUnique({ where: { id: offer.draftId }, select: { id: true } })
    if (saved) redirect(withProjectScope(`/step-definitions/drafts/${saved.id}`, project.id))
    proposal = { scope: scope.data, prefill: offer.prefill }
    projectName = project.displayName
  }
  return (
    <>
      <header className="mb-4 flex items-start gap-3 rounded-xl border border-border bg-card p-4 shadow-none">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-full border border-primary/20 bg-primary/[0.07] text-primary shadow-none">
          <LayoutTemplate aria-hidden="true" className="size-5" />
        </div>
        <div className="min-w-0">
          <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-primary/90">Reusable step library</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">Create reusable step</h1>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-muted-foreground">
            Define the readable contract first, then connect and verify its implementation before publishing.
          </p>
        </div>
      </header>
      {proposal && (
        <p className="rounded-lg border p-3 text-sm text-muted-foreground">
          Chat proposal from {projectName}. Review or edit the suggested text. This library is shared across projects.
        </p>
      )}
      <StepDefinitionDraftEditor key={proposal?.scope.messageId} proposal={proposal} projectId={project.id} />
    </>
  )
}

export default CreateStepDefinition
