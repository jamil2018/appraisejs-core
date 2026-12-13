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

function optionalField(value: string | null) {
  return value || ''
}

const ModifyEnvironment = async ({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams?: Promise<{ project?: string }>
}) => {
  const [{ id }, query] = await Promise.all([params, searchParams])
  const environmentPromise = getEnvironmentByIdAction(id)
  const projectPromise = requireActiveProject(query?.project)
  const { data: environmentToBeEditedData, error: environmentToBeEditedError } = await environmentPromise

  if (environmentToBeEditedError) {
    return <div>Error: {environmentToBeEditedError}</div>
  }

  const project = await projectPromise

  const [environmentData] = getEnvironmentTableRows([environmentToBeEditedData])
  if (!environmentData) {
    return <div>Error: Environment data is unavailable.</div>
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
