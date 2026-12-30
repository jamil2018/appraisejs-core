import React from 'react'
import HeaderSubtitle from '@/components/typography/page-header-subtitle'
import PageHeader from '@/components/typography/page-header'
import { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { readStepDraftOffer, stepDraftOfferSchema } from '@/services/conversation/editor-handoff'
import { ServiceError } from '@/services/shared/errors'
import prisma from '@/config/db-config'
import { listActionTryEnvironmentsAction } from '@/actions/step-definition/step-definition-actions'
import type { ActionTryEnvironment } from '../action-try-panel'
import { StepDefinitionDraftEditor } from '../step-definition-draft-editor'

export const metadata: Metadata = {
  title: 'Create action',
  description: 'Create and publish an action your tests can use',
}

const CreateStepDefinition = async ({
  searchParams,
}: {
  searchParams?: Promise<{ fromChat?: string; offer?: string }>
} = {}) => {
  const params = await searchParams
  let proposal
  let projectName: string | undefined
  if (params?.fromChat !== undefined || params?.offer !== undefined) {
    const project = await requireActiveProjectForMutation()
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
    if (saved) redirect(withProjectScope(`/actions/drafts/${saved.id}`, project.id))
    proposal = { scope: scope.data, prefill: offer.prefill }
    projectName = project.displayName
  }
  const environments = await listActionTryEnvironmentsAction()
  return (
    <>
      <div className="mb-4">
        <PageHeader>Create action</PageHeader>
        <HeaderSubtitle>
          Describe what the action does, connect its code and check that it works before you publish it.
        </HeaderSubtitle>
      </div>
      {proposal && (
        <p className="rounded-lg border p-3 text-sm text-muted-foreground">
          Chat proposal from {projectName}. Review or edit the suggested text. Actions are shared across projects.
        </p>
      )}
      <StepDefinitionDraftEditor
        key={proposal?.scope.messageId}
        environments={(environments.data as ActionTryEnvironment[] | undefined) ?? []}
        proposal={proposal}
      />
    </>
  )
}

export default CreateStepDefinition
