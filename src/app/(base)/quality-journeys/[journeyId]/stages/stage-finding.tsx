import type { JourneyStageDefinition, JourneyStageFinding } from '@/lib/quality-journey/stage-definition'

export function StageFinding({
  definition,
  finding,
}: {
  definition: JourneyStageDefinition
  finding: JourneyStageFinding
}) {
  return (
    <section aria-label={definition.title} className="space-y-2 rounded-xl border border-border p-4">
      <h3 className="break-words font-semibold">{definition.title}</h3>
      <p className="text-sm">{finding.summary}</p>
      {definition.presentation.layout === 'CHECKLIST' && finding.items.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          {finding.items.map((item, i) => (
            <li key={i}>{item}</li>
          ))}
        </ul>
      )}
    </section>
  )
}
