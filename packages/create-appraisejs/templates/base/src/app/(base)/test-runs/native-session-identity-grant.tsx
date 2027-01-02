'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { NativeSessionIdentityGrant } from '@/lib/engine-native/native-session-artifact-support'

export type NativeSessionReview = { hash: string; refs: string[]; baseUrl: string }
export function NativeSessionIdentityApproval({
  review,
  onGrant,
  approved,
}: {
  review: NativeSessionReview
  onGrant: (grant: NativeSessionIdentityGrant | null) => void
  approved: boolean
}) {
  const [values, setValues] = useState<Record<string, { username: string; password: string }>>({})
  // Switching the reviewed selection unmounts this exact-hash approval panel.
  // Discard private in-memory grants rather than reviving an old approval.
  useEffect(() => () => onGrant(null), [onGrant, review.hash])
  const ready = review.refs.every(ref => !!values[ref]?.username && !!values[ref]?.password)
  function setValue(ref: string, field: 'username' | 'password', value: string) {
    onGrant(null)
    setValues(old => ({
      ...old,
      [ref]: { username: old[ref]?.username ?? '', password: old[ref]?.password ?? '', [field]: value },
    }))
  }
  return (
    <section
      aria-label="Native session identity approval"
      className="space-y-3 rounded border border-warning-border p-3"
    >
      <p className="text-sm font-medium">Approve named fixture identities</p>
      <p className="text-xs text-muted-foreground">
        These test-account values are used only for this exact reviewed run on {review.baseUrl}. They are not saved in
        the scenario, source export, run receipt or report. Reusable suite cookies remain in memory until this run ends.
        Only enter synthetic accounts for the approved owned fixture.
      </p>
      {approved ? (
        <div className="flex flex-wrap items-center gap-2">
          <span role="status" className="text-sm">
            Exact session identities approved for this run.
          </span>
          <Button nativeButton type="button" variant="outline" size="sm" onClick={() => onGrant(null)}>
            Discard identity approval
          </Button>
        </div>
      ) : (
        <>
          {review.refs.map(ref => (
            <div key={ref} className="space-y-2 rounded border p-2">
              <span className="text-sm font-medium">{ref}</span>
              <label className="block text-xs">
                {' '}
                {ref} username
                <Input
                  aria-label={ref + ' username'}
                  type="password"
                  autoComplete="off"
                  value={values[ref]?.username ?? ''}
                  onChange={e => setValue(ref, 'username', e.target.value)}
                  maxLength={4096}
                />
              </label>
              <label className="block text-xs">
                {' '}
                {ref} password
                <Input
                  aria-label={ref + ' password'}
                  type="password"
                  autoComplete="off"
                  value={values[ref]?.password ?? ''}
                  onChange={e => setValue(ref, 'password', e.target.value)}
                  maxLength={4096}
                />
              </label>
            </div>
          ))}
          <Button
            nativeButton
            type="button"
            variant="outline"
            disabled={!ready}
            onClick={() => {
              onGrant({ approvalHash: review.hash, values: review.refs.map(ref => ({ ref, ...values[ref] })) })
              setValues({})
            }}
          >
            Approve identities for this exact run
          </Button>
        </>
      )}
    </section>
  )
}
