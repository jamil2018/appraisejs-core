import { describe, expect, it, vi } from 'vitest'

const { permanentRedirect } = vi.hoisted(() => ({ permanentRedirect: vi.fn() }))

vi.mock('next/navigation', () => ({ permanentRedirect }))

import LegacyTemplateStepsPage from './page'

describe('legacy template steps page', () => {
  it('keeps the project when redirecting to the step library', async () => {
    await LegacyTemplateStepsPage({ searchParams: Promise.resolve({ project: 'project-a' }) })

    expect(permanentRedirect).toHaveBeenCalledWith('/step-definitions?project=project-a')
  })

  it('keeps the unscoped redirect for old bookmarks', async () => {
    await LegacyTemplateStepsPage({ searchParams: Promise.resolve({}) })

    expect(permanentRedirect).toHaveBeenCalledWith('/step-definitions')
  })
})
