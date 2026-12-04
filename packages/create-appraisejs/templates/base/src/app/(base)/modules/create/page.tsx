import { createModuleAction, getAllModulesAction } from '@/actions/modules/module-actions'
import ModuleForm from '../module-form'
import PageHeader from '@/components/typography/page-header'
import HeaderSubtitle from '@/components/typography/page-header-subtitle'
import { Metadata } from 'next'
import { getModuleParentOptions, getModuleTableRows } from '../module-helpers'
import { authoringReturnTo } from '@/lib/authoring-location'
import Link from 'next/link'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'

export const metadata: Metadata = {
  title: 'Appraise | Create Module',
  description: 'Create a new module to be used in your test cases',
}

const CreateModule = async ({ searchParams }: { searchParams?: Promise<{ back?: string }> } = {}) => {
  const [project, query] = await Promise.all([requireActiveProjectForMutation(), searchParams])
  const back = authoringReturnTo(query?.back, project.id)
  const { data: modules } = await getAllModulesAction()
  const parentOptions = getModuleParentOptions(getModuleTableRows(modules))

  return (
    <div className="min-w-0 space-y-4">
      <div className="min-w-0">
        {back && (
          <Link href={back} className="app-focus mb-2 inline-block text-sm text-info underline">
            Back to Authoring
          </Link>
        )}
        <PageHeader>Create Module</PageHeader>
        <HeaderSubtitle>Create a new module to be used in your test cases.</HeaderSubtitle>
      </div>
      <ModuleForm
        parentOptions={parentOptions}
        successTitle="Module created"
        successMessage="Module created successfully"
        onSubmitAction={createModuleAction}
        redirectPath={back ?? withProjectScope('/modules', project.id)}
      />
    </div>
  )
}

export default CreateModule
