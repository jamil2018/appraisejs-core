import React from 'react'
import HeaderSubtitle from '@/components/typography/page-header-subtitle'
import { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { readStepDraftOffer, stepDraftOfferSchema } from '@/services/conversation/editor-handoff'
import { ServiceError } from '@/services/shared/errors'
import { readActionEditorDraft, readActionEditorOptions } from '../action-editor-data'
import { CreateActionEditor } from './create-action-editor'

export const metadata: Metadata = {
  title: 'Create action',
  description: 'Create and publish an action your tests can use',
}

const CreateStepDefinition = async ({
  searchParams,
}: {
  searchParams?: Promise<{ draft?: string; fromChat?: string; offer?: string }>
} = {}) => {
  const params = await searchParams
  let proposal
  let projectName: string | undefined
  // A proposal that was saved before opens as its draft.
  let draftId = params?.draft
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
    draftId = offer.draftId
    proposal = { scope: scope.data, prefill: offer.prefill }
    projectName = project.displayName
  }
  const [options, draft] = await Promise.all([
    readActionEditorOptions(),
    draftId ? readActionEditorDraft(draftId) : null,
  ])
  return (
    <CreateActionEditor
      key={options.editorKey}
      {...options}
      {...draft}
      proposal={proposal}
      heading={{
        title: 'Create action',
        children: (
          <>
            <HeaderSubtitle>
              Write the code, try it on a real page, then publish it so your tests can use it.
            </HeaderSubtitle>
            {proposal && (
              <p className="mt-4 rounded-lg border p-3 text-sm text-muted-foreground">
                Chat proposal from {projectName}. Review or edit the suggested text. Actions are shared across projects.
              </p>
            )}
          </>
        ),
      }}
    />
  )
}

export default CreateStepDefinition
