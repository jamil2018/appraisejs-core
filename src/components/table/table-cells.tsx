import { Badge } from '@/components/ui/badge'
import { formatDateTime } from '@/lib/utils'

/** Keeps names readable: they get a sensible minimum width and long unbroken values still wrap. */
export function NameCell({ children }: { children: React.ReactNode }) {
  return <div className="min-w-36 font-medium [overflow-wrap:anywhere] sm:min-w-48">{children}</div>
}

export function DateTimeCell({ value }: { value: Date | string | null | undefined }) {
  return <span className="whitespace-nowrap tabular-nums">{formatDateTime(value)}</span>
}

export function TagBadgesCell({ tags }: { tags: { id: string; name: string }[] }) {
  if (tags.length === 0) return '-'
  return (
    <div className="flex min-w-52 max-w-72 flex-wrap gap-1">
      {tags.map(tag => (
        <Badge key={tag.id}>{tag.name}</Badge>
      ))}
    </div>
  )
}
