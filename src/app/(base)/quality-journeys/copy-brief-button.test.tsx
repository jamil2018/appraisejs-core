// @vitest-environment jsdom

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ push: vi.fn(), copy: vi.fn() }))

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }))
vi.mock('./quality-journey-actions', () => ({ copyQualityJourneyBriefToDraftAction: mocks.copy }))

import { CopyBriefButton } from './copy-brief-button'

describe('CopyBriefButton', () => {
  it('copies a brief into a draft rather than a linked follow-up', async () => {
    mocks.copy.mockResolvedValue({ success: true, data: { draft: { id: 'draft-copy' } } })
    const user = userEvent.setup()
    render(<CopyBriefButton journeyId="journey-1" projectId="project one" />)
    await user.click(screen.getByRole('button', { name: 'Copy brief' }))
    expect(mocks.copy).toHaveBeenCalledWith(expect.objectContaining({ journeyId: 'journey-1' }))
    expect(mocks.push).toHaveBeenCalledWith('/quality-journeys/drafts/draft-copy?project=project%20one')
  })
})
