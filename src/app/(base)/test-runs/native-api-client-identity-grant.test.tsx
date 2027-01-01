// @vitest-environment jsdom
import { useCallback, useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { NativeApiClientIdentityApproval, type NativeApiClientReview } from './native-api-client-identity-grant'
import type { NativeApiClientGrant } from '@/lib/engine-native/native-api-client-contract'
it('masks both identity types, requires explicit complete approval, and discards entered values on approval, revocation and changed review', () => {
  const review: NativeApiClientReview = {
    hash: 'sha256:' + 'a'.repeat(64),
    baseUrl: 'http://127.0.0.1:5000/',
    refs: [
      { ref: 'BASIC_TEST', kind: 'basic' },
      { ref: 'BEARER_TEST', kind: 'bearer' },
    ],
    cases: [],
  }
  const seen = vi.fn<(grant: NativeApiClientGrant | null) => void>()
  function Harness({ review }: { review: NativeApiClientReview }) {
    const [grant, setGrant] = useState<NativeApiClientGrant | null>(null)
    const onGrant = useCallback((value: NativeApiClientGrant | null) => {
      seen(value)
      setGrant(value)
    }, [])
    return (
      <NativeApiClientIdentityApproval
        key={review.hash}
        review={review}
        approved={grant?.approvalHash === review.hash}
        onGrant={onGrant}
      />
    )
  }
  const view = render(<Harness review={review} />)
  const fill = (label: string, value: string) => {
    const el = screen.getByLabelText(label) as HTMLInputElement
    expect(el.type).toBe('password')
    fireEvent.change(el, { target: { value } })
  }
  const approve = screen.getByRole('button', { name: 'Approve API clients for this exact run' }) as HTMLButtonElement
  expect(approve.disabled).toBe(true)
  fill('BASIC_TEST username', 'review-username')
  fill('BASIC_TEST password', 'fixture-credential')
  expect(approve.disabled).toBe(true)
  fill('BEARER_TEST token', 'fixture-bearer-token')
  expect(approve.disabled).toBe(false)
  fireEvent.click(approve)
  expect(seen).toHaveBeenLastCalledWith({
    approvalHash: review.hash,
    values: [
      { ref: 'BASIC_TEST', kind: 'basic', username: 'review-username', password: 'fixture-credential' },
      { ref: 'BEARER_TEST', kind: 'bearer', token: 'fixture-bearer-token' },
    ],
  })
  expect(screen.queryByLabelText('BEARER_TEST token')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Discard API identity approval' }))
  expect((screen.getByLabelText('BEARER_TEST token') as HTMLInputElement).value).toBe('')
  expect((screen.getByLabelText('BASIC_TEST username') as HTMLInputElement).value).toBe('')
  fill('BEARER_TEST token', 'fixture-bearer-token')
  view.rerender(<Harness review={{ ...review, hash: 'sha256:' + 'b'.repeat(64) }} />)
  expect((screen.getByLabelText('BEARER_TEST token') as HTMLInputElement).value).toBe('')
})
