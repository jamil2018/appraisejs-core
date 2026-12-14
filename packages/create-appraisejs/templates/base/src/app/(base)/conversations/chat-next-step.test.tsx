// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { chatNextStep } from '@/lib/conversation/chat-next-step'
import { ChatNextStep } from './chat-next-step'
vi.mock('./chat-live-turn', () => ({ useChatLiveTurn: () => null }))
vi.mock('next/link', () => ({
  default: ({ href, children, onNavigate }: { href: string; children: React.ReactNode; onNavigate?: () => void }) => (
    <a
      href={href}
      onClick={event => {
        event.preventDefault()
        onNavigate?.()
      }}
    >
      {children}
    </a>
  ),
}))
beforeEach(() => {
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key),
    setItem: (key: string, value: string) => data.set(key, value),
  })
})
afterEach(() => vi.unstubAllGlobals())
it.each(['Open editor', 'Not now'])(
  'keeps %s selected for just this reply when it becomes historical',
  async choice => {
    const props = { projectId: 'project-a', messageId: 'reply', step: chatNextStep('Create a module')! }
    const view = render(<ChatNextStep {...props} active />)
    await userEvent.setup().click(screen.getByText(choice))
    expect(screen.getByRole('button', { pressed: true, name: choice })).toBeDisabled()
    expect(screen.getByRole('button', { pressed: false })).toBeDisabled()
    view.unmount()
    const historical = render(<ChatNextStep {...props} active={false} />)
    expect(screen.getByRole('button', { pressed: true, name: choice })).toBeDisabled()
    if (choice === 'Open editor')
      expect(screen.getByRole('link')).toHaveAttribute('href', '/modules/create?project=project-a')
    else expect(screen.queryByRole('link')).toBeNull()
    historical.rerender(<ChatNextStep {...props} projectId="project-b" active={false} />)
    expect(screen.queryByRole('button')).toBeNull()
  },
)
