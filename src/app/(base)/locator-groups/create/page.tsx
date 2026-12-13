import { createLocatorGroupAction } from '@/actions/locator-groups/locator-group-actions'
import PageHeader from '@/components/typography/page-header'
import HeaderSubtitle from '@/components/typography/page-header-subtitle'
import { Group } from 'lucide-react'
import React from 'react'
import LocatorGroupForm from '../locator-group-form'
import { getAllModulesAction } from '@/actions/modules/module-actions'
import { Module } from '@prisma/client'
import { Metadata } from 'next'
import { requireActiveProject } from '@/lib/active-project'

export const metadata: Metadata = {
  title: 'Create Locator Group',
  description: 'Create a new locator group',
}

const CreateLocatorGroup = async ({ searchParams }: { searchParams?: Promise<{ project?: string }> }) => {
  const query = await searchParams
  const [project, { data: moduleList, error: moduleListError }] = await Promise.all([
    requireActiveProject(query?.project),
    getAllModulesAction(),
  ])

  if (moduleListError) {
    return <div>Error: {moduleListError}</div>
  }

  return (
    <div className="min-w-0 space-y-4">
      <div className="min-w-0">
        <PageHeader>
          <span className="flex items-center gap-2">
            <Group className="size-7 shrink-0 sm:size-8" />
            Create Locator Group
          </span>
        </PageHeader>
        <HeaderSubtitle>Create a new locator group.</HeaderSubtitle>
      </div>
      <LocatorGroupForm
        projectId={project.id}
        moduleList={moduleList as Module[]}
        onSubmitAction={createLocatorGroupAction}
        successTitle="Locator Group Created"
        successMessage="The locator group has been created successfully."
      />
    </div>
  )
}

export default CreateLocatorGroup
