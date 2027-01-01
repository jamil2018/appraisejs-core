'use client'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { NativeApiClientGrant, NativeApiClientManifest } from '@/lib/engine-native/native-api-client-contract'

export type NativeApiClientReview = {
  hash: string
  baseUrl: string
  refs: NativeApiClientManifest['identityRefs']
  cases: NativeApiClientManifest['cases']
}
export function NativeApiClientIdentityApproval({
  review,
  onGrant,
  approved,
}: {
  review: NativeApiClientReview
  onGrant: (grant: NativeApiClientGrant | null) => void
  approved: boolean
}) {
  const [values, setValues] = useState<Record<string, { token?: string; username?: string; password?: string }>>({})
  useEffect(() => () => onGrant(null), [onGrant, review.hash])
  function setValue(ref: string, key: 'token' | 'username' | 'password', value: string) {
    onGrant(null)
    setValues(old => ({ ...old, [ref]: { ...old[ref], [key]: value } }))
  }
  const ready = review.refs.every(r =>
    r.kind === 'bearer' ? !!values[r.ref]?.token : !!values[r.ref]?.username && !!values[r.ref]?.password,
  )
  return (
    <section
      aria-label="Native API client identity approval"
      className="space-y-3 rounded border border-warning-border p-3"
    >
      <p className="text-sm font-medium">Approve private API client credentials</p>
      <p className="text-xs text-muted-foreground">
        Only for this exact reviewed source and owned fixture at {review.baseUrl}. Values are used only in this run and
        never saved in the scenario, source export, receipt, or report. Redirects and ambient cookies are disabled.
      </p>
      <details className="rounded border p-2 text-xs">
        <summary>Exact reviewed request scope</summary>
        <ul className="space-y-1 pt-2">
          {review.cases.flatMap(c =>
            c.apiClients.flatMap(client =>
              client.requests.map((r, index) => (
                <li key={c.caseId + client.name + index}>
                  <code>
                    {client.name} · {client.identity.ref} · {r.method} {r.path} · {r.queryJson}
                  </code>
                </li>
              )),
            ),
          )}
        </ul>
      </details>
      {approved ? (
        <div className="flex flex-wrap items-center gap-2">
          <span role="status" className="text-sm">
            Exact API client identities approved for this run.
          </span>
          <Button nativeButton type="button" variant="outline" size="sm" onClick={() => onGrant(null)}>
            Discard API identity approval
          </Button>
        </div>
      ) : (
        <>
          {review.refs.map(ref => (
            <div key={ref.ref} className="space-y-2 rounded border p-2">
              <span className="text-sm font-medium">
                {ref.ref} ({ref.kind})
              </span>
              {(ref.kind === 'bearer' ? (['token'] as const) : (['username', 'password'] as const)).map(field => (
                <label className="block text-xs" key={field}>
                  {ref.ref} {field}
                  <Input
                    aria-label={ref.ref + ' ' + field}
                    type="password"
                    autoComplete="off"
                    maxLength={field === 'token' ? 4098 : field === 'username' ? 128 : 256}
                    value={values[ref.ref]?.[field] ?? ''}
                    onChange={e => setValue(ref.ref, field, e.target.value)}
                  />
                </label>
              ))}
            </div>
          ))}
          <Button
            nativeButton
            type="button"
            variant="outline"
            disabled={!ready}
            onClick={() => {
              onGrant({
                approvalHash: review.hash,
                values: review.refs.map(r =>
                  r.kind === 'bearer'
                    ? { ...r, kind: 'bearer', token: values[r.ref]?.token ?? '' }
                    : {
                        ...r,
                        kind: 'basic',
                        username: values[r.ref]?.username ?? '',
                        password: values[r.ref]?.password ?? '',
                      },
                ),
              })
              setValues({})
            }}
          >
            Approve API clients for this exact run
          </Button>
        </>
      )}
    </section>
  )
}
