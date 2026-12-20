import { describe, expect, it, vi } from 'vitest'

const { redirect } = vi.hoisted(() => ({
  redirect: vi.fn(),
}))

const { requireActiveProject } = vi.hoisted(() => ({ requireActiveProject: vi.fn() }))

vi.mock('next/navigation', () => ({
  redirect,
}))
vi.mock('@/lib/active-project', () => ({ requireActiveProject }))

describe('Generate Test Case From Template page', () => {
  it('redirects legacy generate routes into the merged template wizard', async () => {
    const { default: GenerateTestCaseFromTemplate } = await import('./page')

    await GenerateTestCaseFromTemplate({ params: Promise.resolve({ id: 'template-1' }) })

    expect(redirect).toHaveBeenCalledWith('/test-cases/create-from-template?templateTestCaseId=template-1')
  })

  it('preserves a validated project scope and encodes the template ID', async () => {
    const { default: GenerateTestCaseFromTemplate } = await import('./page')
    requireActiveProject.mockResolvedValue({ id: 'project-a' })

    await GenerateTestCaseFromTemplate({
      params: Promise.resolve({ id: 'template/a' }),
      searchParams: Promise.resolve({ project: 'project-a' }),
    })

    expect(requireActiveProject).toHaveBeenCalledWith('project-a')
    expect(redirect).toHaveBeenCalledWith(
      '/test-cases/create-from-template?templateTestCaseId=template%2Fa&project=project-a',
    )
  })
})
