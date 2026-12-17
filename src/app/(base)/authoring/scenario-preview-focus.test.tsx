// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { ScenarioPreviewFocus } from './scenario-preview-focus'

afterEach(() => window.history.replaceState(null, '', '/'))

it('preserves focus on the close link when the preview hydrates after fragment navigation', () => {
  window.history.replaceState(null, '', '/authoring?preview=case-1#scenario-preview')
  render(
    <aside id="scenario-preview" tabIndex={-1}>
      <a href="#scenario-case-1">Close preview</a>
    </aside>,
  )
  const close = screen.getByRole('link', { name: 'Close preview' })
  close.focus()
  render(<ScenarioPreviewFocus scenarioId="case-1" />)
  expect(close).toHaveFocus()
})

it('moves focus to the preview and returns it to the selected scenario on close', () => {
  render(
    <>
      <div id="scenario-case-1">
        <a data-scenario-preview-trigger href="#scenario-preview">
          Preview
        </a>
      </div>
      <aside id="scenario-preview" tabIndex={-1} />
    </>,
  )
  window.history.replaceState(null, '', '/authoring?preview=case-1#scenario-preview')
  const view = render(<ScenarioPreviewFocus scenarioId="case-1" />)
  expect(screen.getByRole('complementary')).toHaveFocus()
  window.history.replaceState(null, '', '/authoring#scenario-case-1')
  view.rerender(<ScenarioPreviewFocus scenarioId={undefined} />)
  expect(screen.getByRole('link', { name: 'Preview' })).toHaveFocus()
})
