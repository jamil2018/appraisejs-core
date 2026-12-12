// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { ScenarioCode } from './scenario-code'
import { ScenarioConversation, ScenarioFeedbackButton } from './scenario-conversation'

const scope = { projectId: 'fixture', view: 'staged', revision: 'preview', scenarioId: 'receipt' }
const path = 'appraise-playwright/scenarios/001.cjs'
const lines = [
  { side: 'new' as const, line: 12, hunk: 3, file: 2, text: 'const expected = "Receipt"' },
  { side: 'new' as const, line: 13, hunk: 3, file: 2, text: 'const actual = await page.title()' },
]

function openFixture() {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: true })),
  )
  return render(
    <ScenarioConversation
      scope={scope}
      rawHref="/collaboration/changes?view=staged"
      references={lines.map(({ side, line, hunk, file }) => ({ path, file, hunk, anchor: { side, line } }))}
    >
      <ScenarioCode path={path} lines={lines} />
      <ScenarioFeedbackButton />
    </ScenarioConversation>,
  )
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

it('opens only on explicit feedback, preserves the range draft, and queues a scoped comment', () => {
  openFixture()
  const button = screen.getByRole('button', { name: 'Comment on Added line 12' })
  expect(screen.queryByRole('complementary', { name: 'Conversation' })).toBeNull()
  fireEvent.keyDown(button, { key: 'ArrowDown', shiftKey: true })
  const selection = within(screen.getByRole('form', { name: 'Note on selected code' }))
  expect(selection.getByText(/Added lines 12–13/)).toBeTruthy()
  expect(screen.queryByRole('complementary', { name: 'Conversation' })).toBeNull()
  fireEvent.change(selection.getByRole('textbox'), { target: { value: 'Review both checked lines.' } })
  fireEvent.click(selection.getByRole('button', { name: /^Add note$/ }))
  const panel = within(screen.getByRole('complementary', { name: 'Conversation' }))
  const composer = panel.getByRole('textbox', { name: 'Line feedback' }) as HTMLTextAreaElement
  expect(document.activeElement).toBe(composer)
  fireEvent.change(composer, { target: { value: 'Unsent range draft.' } })
  fireEvent.click(panel.getByRole('button', { name: 'Close conversation' }))
  fireEvent.keyDown(button, { key: 'ArrowDown', shiftKey: true })
  fireEvent.click(screen.getByRole('button', { name: 'Open in Conversation' }))
  const reopened = within(screen.getByRole('complementary', { name: 'Conversation' }))
  expect((reopened.getByRole('textbox', { name: 'Line feedback' }) as HTMLTextAreaElement).value).toBe(
    'Unsent range draft.',
  )
  expect(reopened.getAllByRole('listitem')).toHaveLength(1)
})

it('preserves the entered draft when browser storage rejects the queued note write', () => {
  openFixture()
  fireEvent.click(screen.getByRole('button', { name: 'Add scenario feedback' }))
  const composer = screen.getByRole('textbox', { name: 'Scenario feedback' }) as HTMLTextAreaElement
  fireEvent.change(composer, { target: { value: 'Keep this scenario note.' } })
  const writer = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
    throw new Error('Fixture storage refusal')
  })
  fireEvent.click(screen.getByRole('button', { name: 'Add note to review' }))
  expect(screen.getByRole('alert').textContent).toContain('Your notes are unchanged')
  expect(composer.value).toBe('Keep this scenario note.')
  expect(screen.queryByRole('region', { name: 'Review notes bar' })).toBeNull()
  writer.mockRestore()
})
