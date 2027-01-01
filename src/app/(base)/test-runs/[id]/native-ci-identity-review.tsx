'use client'
import { useState } from 'react'

export function NativeCiIdentityReviewPanel({
  baseUrl,
  references,
  downloadHref,
}: {
  baseUrl: string
  references: { ref: string; field: string; envName: string; githubSecret: string }[]
  downloadHref: string
}) {
  const [approved, setApproved] = useState(false)
  return (
    <section aria-label="Protected native CI secret references" className="space-y-3 rounded border p-3 text-sm">
      <h3 className="font-medium">Review named CI secret references</h3>
      <p className="text-muted-foreground">
        Local run identities are not exported. To run this exact native package in GitHub Actions, configure each named
        repository secret and start an authorized fixture at the exact reviewed URL on the CI runner. AppraiseJS does
        not create secrets, provision fixtures, or dispatch a workflow.
      </p>
      <p className="break-all font-mono text-xs">Required target: {baseUrl}</p>
      <ul className="space-y-1">
        {references.map(ref => (
          <li key={ref.envName} className="break-all text-xs">
            <span className="font-medium">
              {ref.ref} · {ref.field}
            </span>
            <span className="block font-mono text-muted-foreground">{ref.githubSecret}</span>
          </li>
        ))}
      </ul>
      <label className="flex items-start gap-2">
        <input type="checkbox" checked={approved} onChange={e => setApproved(e.target.checked)} />
        <span>
          Approve these exact value-free secret references for this retained source and target. Data-changing dispatch
          still requires explicit approval.
        </span>
      </label>
      {approved ? (
        <a className="underline" download href={downloadHref}>
          Download exact protected native CI package
        </a>
      ) : (
        <p className="text-muted-foreground">Approve the mapping to enable download.</p>
      )}
    </section>
  )
}
