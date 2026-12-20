import { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { requireActiveProject } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'

export const metadata: Metadata = {
  title: 'Create Test Case From Template',
  description: 'Create a new test from a template to execute against your application',
}

const GenerateTestCaseFromTemplate = async ({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams?: Promise<{ project?: string | string[] }>
}) => {
  const { id } = await params
  const project = (await searchParams)?.project
  const target = `/test-cases/create-from-template?templateTestCaseId=${encodeURIComponent(id)}`
  if (typeof project === 'string' && project) {
    const scope = await requireActiveProject(project)
    redirect(withProjectScope(target, scope.id))
  }
  redirect(target)
}

export default GenerateTestCaseFromTemplate
