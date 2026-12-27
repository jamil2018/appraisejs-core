// @vitest-environment jsdom

import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ init: vi.fn() }))
vi.mock('./local-step-editor', () => ({ prepareLocalEditor: mocks.init }))
vi.mock('next/dynamic', () => ({
  default: () =>
    function LoadedEditor({ value, onChange }: { value: string; onChange: (value: string) => void }) {
      return <textarea aria-label="Monaco source" value={value} onChange={event => onChange(event.target.value)} />
    },
}))

import { StepDefinitionCodeEditor } from './step-definition-code-editor'

function Harness() {
  const [value, setValue] = useState('export const handler = 1')
  return <StepDefinitionCodeEditor contractSource="" diagnostics={[]} onChange={setValue} value={value} />
}

beforeEach(() => {
  mocks.init.mockReset()
})
afterEach(() => {
  vi.restoreAllMocks()
})

it('opens the same editable source in plain text when Monaco initialization fails', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  mocks.init.mockRejectedValueOnce(new Error('Editor chunk unavailable'))
  render(<Harness />)
  expect(mocks.init).toHaveBeenCalledTimes(1)
  const source = await screen.findByRole('textbox', { name: 'User-owned handler source' })
  expect(source).toHaveValue('export const handler = 1')
  fireEvent.change(source, { target: { value: 'export const handler = 2' } })
  expect(source).toHaveValue('export const handler = 2')
  expect(error).not.toHaveBeenCalled()
})

it('uses Monaco when initialization succeeds', async () => {
  mocks.init.mockResolvedValueOnce(undefined)
  render(<Harness />)
  const source = await screen.findByRole('textbox', { name: 'Monaco source' })
  fireEvent.change(source, { target: { value: 'export const handler = 3' } })
  expect(source).toHaveValue('export const handler = 3')
})

it('lets the author switch to plain text while Monaco is still loading', async () => {
  let loaded!: () => void
  mocks.init.mockReturnValue(
    new Promise<void>(resolve => {
      loaded = resolve
    }),
  )
  render(<Harness />)
  fireEvent.click(screen.getByRole('button', { name: 'Use plain text editor' }))
  expect(screen.getByRole('textbox', { name: 'User-owned handler source' })).toHaveValue('export const handler = 1')
  await act(async () => loaded())
  expect(screen.getByRole('textbox', { name: 'User-owned handler source' })).toHaveValue('export const handler = 1')
})
