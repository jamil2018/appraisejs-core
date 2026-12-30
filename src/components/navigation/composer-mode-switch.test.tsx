// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'

import { ComposerModeSwitch } from './composer-mode-switch'

it('marks only the current composer and keeps both destinations in the selected project', () => {
  const view = render(<ComposerModeSwitch current="Chat" projectId="project one" />)
  const chat = screen.getByRole('link', { name: 'Chat' })
  const journey = screen.getByRole('link', { name: 'Journey' })

  expect(chat).toHaveAttribute('href', '/conversations/new?project=project+one')
  expect(journey).toHaveAttribute('href', '/quality-journeys/new?project=project+one')
  expect(chat).toHaveAttribute('aria-current', 'page')
  expect(journey).not.toHaveAttribute('aria-current')

  view.rerender(<ComposerModeSwitch current="Journey" projectId="project one" />)
  expect(chat).not.toHaveAttribute('aria-current')
  expect(journey).toHaveAttribute('aria-current', 'page')
})
