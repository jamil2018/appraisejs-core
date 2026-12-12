import { createModuleAction, getAllModulesAction } from '@/actions/modules/module-actions'
import ModuleForm from '../module-form'
import PageHeader from '@/components/typography/page-header'
import HeaderSubtitle from '@/components/typography/page-header-subtitle'
import { Metadata } from 'next'
import { getModuleParentOptions, getModuleTableRows } from '../module-helpers'
import { authoringReturnTo } from '@/lib/authoring-location'
import Link from 'next/link'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { moduleFormOpts } from '@/constants/form-opts/module-form-opts'
import { readEditorHandoff } from '@/services/conversation/editor-handoff'
import { ServiceError } from '@/services/shared/errors'
import { notFound } from 'next/navigation'
import { withProjectScope } from '@/lib/project-scope'

export const metadata: Metadata = {
  title: 'Create module',
  description: 'Create a new module to be used in your test cases',
}

const CreateModule = async ({
  searchParams,
}: { searchParams?: Promise<{ back?: string; fromChat?: string; offer?: string }> } = {}) => {
  const [project, query] = await Promise.all([requireActiveProjectForMutation(), searchParams])
  const back = authoringReturnTo(query?.back, project.id)
  const [{ data: modules }, suggestion] = await Promise.all([
    getAllModulesAction(),
    readEditorHandoff(project.id, 'module', query?.fromChat, query?.offer).catch(error => {
      if (error instanceof ServiceError && error.code === 'NOT_FOUND') notFound()
      throw error
    }),
  ])
  const parentOptions = getModuleParentOptions(getModuleTableRows(modules))

  return (
    <div className="min-w-0 max-w-4xl space-y-4">
      <div className="min-w-0">
        {back && (
          <Link href={back} className="app-focus mb-2 inline-block text-sm text-info underline">
            Back to authoring
          </Link>
        )}
        <PageHeader>Create module</PageHeader>
        <HeaderSubtitle>Group related suites and test scenarios in a module.</HeaderSubtitle>
      </div>
      <ModuleForm
        parentOptions={parentOptions}
        defaultValues={suggestion ? { ...moduleFormOpts.defaultValues, name: suggestion.name } : undefined}
        successTitle="Module created"
        successMessage="Module created successfully"
        onSubmitAction={createModuleAction}
        redirectPath={back ?? withProjectScope('/modules', project.id)}
      />
    </div>
  )
}

export default CreateModule
