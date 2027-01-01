// @vitest-environment jsdom

import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { NativeFixtureField } from './native-fixture-field'
it('sends only the selected file after an explicit bind and returns the reviewed reference', async () => {
  const onChange = vi.fn()
  const reference = 'fixture:sample.txt:sha256:' + 'a'.repeat(64)
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ reference }) })
  vi.stubGlobal('fetch', fetch)
  try {
    render(
      <>
        <label htmlFor="fixture-picker">Fixture</label>
        <NativeFixtureField projectId="project" id="fixture-picker" value="/old/path" onChange={onChange} />
      </>,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Replace the old local path')
    const selected = new File(['synthetic fixture'], 'sample.txt', { type: 'text/plain' })
    fireEvent.change(screen.getByLabelText('Fixture'), { target: { files: [selected] } })
    expect(fetch).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Bind selected fixture' }))
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(reference))
    expect(fetch).toHaveBeenCalledWith('/api/authoring/native-fixture?project=project&name=sample.txt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: selected,
    })
  } finally {
    vi.unstubAllGlobals()
  }
})
