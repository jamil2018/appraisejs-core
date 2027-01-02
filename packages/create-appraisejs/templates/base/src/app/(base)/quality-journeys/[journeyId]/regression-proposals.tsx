'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { changeApprovedCriteriaAction } from '@/actions/coordinator/journey-designer-actions'
import { regressionProposalsAction } from './regression-proposals-action'

type Scope = { projectId: string; journeyId: string; expectedStateHash: string }
export function RegressionProposals(scope: Scope) {
  const router = useRouter()
  const [result, setResult] = useState<Awaited<ReturnType<typeof regressionProposalsAction>>>()
  const [selected, setSelected] = useState<number[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit() {
    setBusy(true)
    setError('')
    try {
      if (!result?.data?.items.length) {
        setResult(await regressionProposalsAction(scope))
        return
      }
      const proposals = result.data.items.filter((_, i) => selected.includes(i))
      if (!proposals.length) return
      const feedback = [
        'Keep the original criteria and starting page. Add these selected regression scenarios for review. Use the data source specified in their actions, including for the original control. Historical evidence motivates each check but is not the expected result. Use a distinct obligation for each supported case. Report unsupported checks as gaps.',
        ...proposals.map(p => JSON.stringify(p)),
      ].join('\n')
      const response = await changeApprovedCriteriaAction({ ...scope, version: result.data.version, feedback })
      if (!response.success) {
        setError(response.error || 'Reload the current review.')
        return
      }
      setSelected([])
      setResult(undefined)
      router.refresh()
    } catch {
      setError('Could not finish. Reload to check the Journey before retrying.')
    } finally {
      setBusy(false)
    }
  }
  const items = result?.data?.items
  return (
    <section aria-label="Regression suggestions" className="my-3 space-y-2 rounded-xl border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">From Understandings</h3>
        {!items?.length && (
          <Button size="sm" variant="outline" disabled={busy} onClick={submit}>
            {busy ? 'Designing regressions…' : 'Suggest regressions'}
          </Button>
        )}
      </div>
      {items?.length === 0 && <p>No additional regressions supported by current evidence.</p>}
      {items?.map((item, i) => (
        <div key={item.action} className="border-t pt-3">
          <label className="flex cursor-pointer items-start gap-2 font-medium">
            <input
              type="checkbox"
              className="mt-1"
              disabled={busy}
              checked={selected.includes(i)}
              onChange={e => setSelected(e.target.checked ? [...selected, i] : selected.filter(n => n !== i))}
            />
            {item.title}
          </label>
          <div className="ml-5 space-y-1">
            <p>{item.action}</p>
            <p>
              <span className="text-muted-foreground">Expected </span>
              {item.expected}
            </p>
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer">{item.feature || 'Source'}</summary>
              {item.source}
            </details>
          </div>
        </div>
      ))}
      {!!items?.length && (
        <div className="flex flex-wrap items-center gap-2 border-t pt-3">
          <Button size="sm" disabled={busy || !selected.length} onClick={submit}>
            {busy ? 'Revising…' : 'Revise criteria'} ({selected.length})
          </Button>
          <span className="text-xs text-muted-foreground">Creates a new draft for review.</span>
        </div>
      )}
      {(error || result?.error) && <p role="alert">{error || result?.error}</p>}
    </section>
  )
}
