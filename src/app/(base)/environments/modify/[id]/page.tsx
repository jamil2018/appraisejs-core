import AuthoringLoadError from '@/components/data-state/authoring-load-error'
import { EntityHeader } from '@/components/data-state/entity-screen'
import { withProjectScope } from '@/lib/project-scope'
import { getEnvironmentByIdAction, updateEnvironmentAction } from '@/actions/environments/environment-actions'
import EnvironmentForm from '../../environment-form'
import { Metadata } from 'next'
import { requireActiveProject } from '@/lib/active-project'
import { getEnvironmentTableRows } from '../../environment-helpers'

export const metadata: Metadata = {
  title: 'Modify Environment',
  description: 'Update the environment configuration',
}

function optionalField(value: string | null | undefined, fallback = '') {
  return value || fallback
}

const ModifyEnvironment = async ({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams?: Promise<{ project?: string }>
}) => {
  const project = await requireActiveProject((await searchParams)?.project)
  const { id } = await params
  const { data: environmentToBeEditedData, error: environmentToBeEditedError } = await getEnvironmentByIdAction(id)

  const [environmentData] = getEnvironmentTableRows([environmentToBeEditedData])
  if (environmentToBeEditedError || !environmentData) {
    return (
      <AuthoringLoadError
        subject="Environment"
        title="Couldn’t load environment"
        listHref={withProjectScope('/settings/environments', project.id)}
        listLabel="Back to environments"
        message={optionalField(environmentToBeEditedError, 'Environment data is unavailable.')}
      />
    )
  }

  return (
    <div className="min-w-0 space-y-4">
      <EntityHeader
        title="Modify Environment"
        context={project.displayName}
        description="Update the environment configuration."
        back={{ href: withProjectScope('/settings/environments', project.id), label: 'Back to environments' }}
      />
      <EnvironmentForm
        projectId={project.id}
        id={id}
        expectedScopeVersion={environmentData.scopeVersion}
        defaultValues={{
          name: environmentData.name,
          baseUrl: environmentData.baseUrl,
          expectedPageTitle: optionalField(environmentData.expectedPageTitle),
          apiBaseUrl: optionalField(environmentData.apiBaseUrl),
          username: optionalField(environmentData.username),
          passwordEnvironmentVariable: optionalField(environmentData.passwordEnvironmentVariable),
          discoveryAuthTransitPolicyJson: optionalField(environmentData.discoveryAuthTransitPolicyJson),
        }}
        successTitle="Environment updated"
        successMessage="Environment updated successfully"
        onSubmitAction={updateEnvironmentAction}
      />
    </div>
  )
}

export default ModifyEnvironment
