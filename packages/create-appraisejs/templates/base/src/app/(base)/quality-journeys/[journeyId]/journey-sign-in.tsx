'use client'
import { AutomationAccountFields } from '@/components/automation-account-fields'
import { useState, useEffect, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import { disconnectJourneySession, signInForJourney } from '../quality-journey-analysis-recovery-actions'
import type { journeySignIn, signInRequest } from '@/services/coordinator/journey-sign-in'
import type { z } from 'zod'

type Request = z.infer<typeof signInRequest>
type State = Awaited<ReturnType<typeof journeySignIn>>
export function JourneySignIn({
  journeyId,
  hash,
  attemptId,
  failureHash,
  disabled,
  resume,
}: {
  journeyId: string
  hash: string
  attemptId: string
  failureHash: string
  disabled: boolean
  resume: () => void
}) {
  const [view, setView] = useState<State>()
  const [error, setError] = useState('')
  const [pending, start] = useTransition()
  const busy = pending || disabled
  useEffect(() => {
    let active = true
    signInForJourney({ journeyId, expectedStateHash: hash, attemptId, failureHash, command: { type: 'read' } })
      .then(result => {
        if (!active) return
        if (result.data) setView(result.data)
        else setError(result.error)
      })
      .catch(() => {
        if (active) setError('Could not check sign-in. Refresh this Journey.')
      })
    return () => {
      active = false
    }
  }, [journeyId, hash, attemptId, failureHash])
  function change(command: Request['command']) {
    start(async () => {
      setError('')
      try {
        const result = await signInForJourney({ journeyId, expectedStateHash: hash, attemptId, failureHash, command })
        if (!result.data) {
          setError(result.error)
          return
        }
        setView(result.data)
        if (command.type === 'approve') resume()
      } catch {
        setError('Could not update access. Refresh this Journey.')
      }
    })
  }
  const session = view?.session
  return (
    <div className="space-y-3 text-sm">
      {view && (
        <>
          <p className="break-words text-muted-foreground">
            {session?.ready
              ? 'Check that you can access the requested page in this account.'
              : session
                ? 'Finish signing in and return to the app in the window that opened.'
                : 'Sign in to the app so Journey can read this page.'}{' '}
            {view.environment} · {view.origin}
          </p>
          {!session ? (
            <Button type="button" size="sm" disabled={busy} onClick={() => change({ type: 'open' })}>
              Sign in to app
            </Button>
          ) : (
            <>
              {session.ready ? (
                <Button type="button" size="sm" disabled={busy} onClick={resume}>
                  Continue exploration
                </Button>
              ) : (
                <form
                  className="space-y-3"
                  onSubmit={event => {
                    event.preventDefault()
                    const form = event.currentTarget
                    const fields = new FormData(form)
                    const account = {
                      username: String(fields.get('username') ?? ''),
                      password: String(fields.get('password') ?? ''),
                    }
                    if (account.username || account.password) {
                      if (!account.username.trim() || !account.password) {
                        setError('Enter both fields or leave both empty.')
                        return
                      }
                    }
                    form.reset()
                    change({ type: 'approve', id: session.id, ...(account.password && { account }) })
                  }}
                >
                  <p className="text-xs text-muted-foreground">
                    Allow read-only exploration for this project and environment until you disconnect or restart
                    Appraise. Sensitive pages still need permission.
                  </p>
                  {view.account === 'available' ? (
                    <AutomationAccountFields busy={busy} optional />
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      {view.account === 'configured'
                        ? 'Automation credentials already configured.'
                        : 'Local credential storage unavailable. You can still explore.'}
                    </p>
                  )}
                  <Button size="sm" disabled={busy} type="submit">
                    Allow access and continue
                  </Button>
                </form>
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => change({ type: 'disconnect', id: session.id })}
              >
                {session.ready ? 'Disconnect' : 'Cancel'}
              </Button>
            </>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-xs text-warning">
          {error}
        </p>
      )}
    </div>
  )
}

type AccessProps = { journeyId: string; id: string; environment: string; origin: string }
export function JourneyAccess({ journeyId, id, environment, origin }: AccessProps) {
  const [pending, start] = useTransition()
  const [failed, setFailed] = useState(false)
  const disconnect = () =>
    start(async () => {
      setFailed(false)
      try {
        const result = await disconnectJourneySession({ journeyId, id })
        setFailed(!result.success)
      } catch {
        setFailed(true)
      }
    })
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="break-words text-muted-foreground">
        Exploration access · {environment} · {origin}
      </span>
      <Button type="button" size="sm" variant="outline" disabled={pending} onClick={disconnect}>
        {pending ? 'Disconnecting…' : 'Disconnect'}
      </Button>
      {failed && (
        <span role="alert" className="text-warning">
          Could not disconnect. Refresh this Journey to check access.
        </span>
      )}
    </div>
  )
}
