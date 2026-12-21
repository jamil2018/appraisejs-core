'use server'

import { tagSchema } from '@/constants/form-opts/tag-form-opts'
import { createTag, deleteTags, getTagByIdOrThrow, listFilterTags, updateTag } from '@/services/tag/tag-service'
import { runProjectAction } from '@/actions/project-action-response'
import { ActionResponse } from '@/types/form/actionHandler'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'

export async function getAllTagsAction(targetProjectId?: string): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation(targetProjectId)
    const tags = await listFilterTags(project.id)
    return { data: tags }
  })
}

export async function deleteTagAction(ids: string[]): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    await deleteTags(ids, project.id)
    revalidatePath('/tags')
    return { message: 'Tag deleted successfully' }
  })
}

export async function createTagAction(_prev: unknown, value: z.infer<typeof tagSchema>): Promise<ActionResponse> {
  if (!tagSchema.safeParse(value).success) return { status: 400, success: false, error: 'Invalid tag input.' }
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    const newTag = await createTag(value, project.id)
    revalidatePath('/tags')
    return {
      data: newTag,
      message: 'Tag created successfully',
    }
  })
}

export async function getTagByIdAction(id: string): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    const tag = await getTagByIdOrThrow(id, project.id)
    return { data: tag }
  })
}

export async function updateTagAction(
  _prev: unknown,
  value: z.infer<typeof tagSchema>,
  id?: string,
  expectedUpdatedAt?: string,
): Promise<ActionResponse> {
  if (!tagSchema.safeParse(value).success) return { status: 400, success: false, error: 'Invalid tag input.' }
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    const updatedTag = await updateTag(id, value, project.id, expectedUpdatedAt, true)
    revalidatePath('/tags')
    return {
      data: updatedTag,
      message: 'Tag updated successfully',
    }
  })
}
