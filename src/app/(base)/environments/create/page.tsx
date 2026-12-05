import { EntityHeader } from '@/components/data-state/entity-screen'
import { withProjectScope } from '@/lib/project-scope'
import { createEnvironmentAction } from '@/actions/environments/environment-actions'
import EnvironmentForm from '../environment-form'
import { Metadata } from 'next'
import { requireActiveProject } from '@/lib/active-project'

export const metadata: Metadata = {
  title: 'Appraise | Create Environment',
  description: 'Create a new environment configuration for your test runs',
}

const CreateEnvironment = async ({ searchParams }: { searchParams?: Promise<{ project?: string }> }) => {
  const project = await requireActiveProject((await searchParams)?.project)
  return (
    <div className="min-w-0 space-y-4">
      <EntityHeader
        title="Create Environment"
        context={project.displayName}
        description="Configure a target for test runs."
        back={{ href: withProjectScope('/settings/environments', project.id), label: 'Back to environments' }}
      />
      <EnvironmentForm
        projectId={project.id}
        successTitle="Environment created"
        successMessage="Environment created successfully"
        onSubmitAction={createEnvironmentAction}
      />
    </div>
  )
}

export default CreateEnvironment
