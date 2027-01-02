import Link from 'next/link'
import type { ReviewPlacementData } from '@/services/coordinator/reviewed-placement'
export function ReviewPlacement({ plan }: { plan: ReviewPlacementData | null }) {
  if (!plan) return <p role="alert">The destination could not be verified. Request a revision before approving.</p>
  return (
    <section aria-label="Proposed test placement" className="mb-3 space-y-2 rounded-xl border p-4 text-sm">
      <h3 className="font-medium">Proposed test placement</h3>
      <p className="text-muted-foreground">
        Final approval includes placement for the scenarios shown here. Preparation creates a new suite for the approved
        members. Request a revision to change placement.
      </p>
      {plan.groups.map(group => (
        <div key={group.moduleId + ':' + group.suite} className="break-words">
          <p className="font-medium">
            {group.module} / {group.suite}
          </p>
          {group.sharedTarget && (
            <p>These matching revisions will share one saved test only if every bound Action and input is identical.</p>
          )}
          <ul className="list-disc pl-5">
            {group.titles.map((title, index) => (
              <li key={index}>{title}</li>
            ))}
          </ul>
        </div>
      ))}
      {plan.conflict && (
        <div role="alert">
          A suite or test already uses a proposed name in this module. Review existing scenarios or request different
          names before approving.
          {plan.conflict.links.map(link => (
            <Link className="block underline" key={link.href} href={link.href}>
              Open {link.name} in workspace
            </Link>
          ))}
        </div>
      )}
      {plan.remaining && (
        <p>
          Rejecting all pending scenarios confirms placement of the previously approved tests in{' '}
          {plan.remaining.groups
            .map(group => group.module + ' / ' + group.name + ' (' + group.titles.join(', ') + ')')
            .join('; ')}
          .
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Action functions are bound during preparation. You can inspect the saved steps before granting permission to
        run.
      </p>
    </section>
  )
}
