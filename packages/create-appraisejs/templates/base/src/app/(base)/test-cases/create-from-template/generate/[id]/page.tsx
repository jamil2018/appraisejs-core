import { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { withProjectScope } from '@/lib/project-scope'

export const metadata: Metadata = {
  title: 'Create Test Scenario From Template',
  description: 'Create a new test from a template to execute against your application',
}

export default async function GenerateTestCaseFromTemplate({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ project?: string | string[] }>
}) {
  const [{ id }, { project }] = await Promise.all([params, searchParams])
  const wizard = '/test-cases/create-from-template?' + new URLSearchParams({ templateTestCaseId: id })
  redirect(typeof project === 'string' && project ? withProjectScope(wizard, project) : wizard)
}
