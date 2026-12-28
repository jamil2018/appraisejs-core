import { createLocatorGroupAction } from '@/actions/locator-groups/locator-group-actions'
import PageHeader from '@/components/typography/page-header'
import HeaderSubtitle from '@/components/typography/page-header-subtitle'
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
  const project = await requireActiveProject((await searchParams)?.project)
  const { data: moduleList, error: moduleListError } = await getAllModulesAction()

  if (moduleListError) {
    return <div>Error: {moduleListError}</div>
  }

  return (
    <div className="min-w-0 space-y-4">
      <div className="min-w-0">
        <PageHeader>Create Locator Group</PageHeader>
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
