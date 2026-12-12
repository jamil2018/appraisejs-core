'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ChevronLeft, ChevronRight } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

type Choice = { id: string; title: string; href: string }

function CarouselArrow({ href, prior }: { href?: string; prior?: boolean }) {
  const [Icon, label] = prior ? [ChevronLeft, 'Previous scenario'] : [ChevronRight, 'Next scenario']
  const disabled = href === undefined
  return (
    <Button
      variant="outline"
      size="icon"
      nativeButton={false}
      disabled={disabled}
      aria-disabled={disabled}
      aria-label={label}
      className="size-11 sm:size-9"
      render={href ? <Link href={href} prefetch={false} scroll={false} /> : <span role="link" />}
    >
      <Icon aria-hidden="true" />
    </Button>
  )
}

export function ScenarioCarousel({ items, selected }: { items: Choice[]; selected: string }) {
  const { push } = useRouter()
  const index = items.findIndex(item => item.id === selected)
  return (
    <nav aria-label="Scenarios" className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm">
      <Select
        value={selected}
        items={items.map(item => ({ value: item.id, label: item.title }))}
        onValueChange={id => {
          const choice = items.find(item => item.id === id)
          if (choice) push(choice.href, { scroll: false })
        }}
      >
        <SelectTrigger aria-label="Scenario" title={items[index]?.title} className="h-11 w-full sm:h-9 sm:max-w-80">
          <SelectValue className="min-w-0 flex-1 truncate text-left" />
        </SelectTrigger>
        <SelectContent className="w-[min(20rem,var(--available-width))]">
          {items.map(item => (
            <SelectItem key={item.id} value={item.id} className="min-h-11 [overflow-wrap:anywhere] sm:min-h-8">
              {item.title}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <div className="ml-auto flex items-center gap-2">
        <CarouselArrow href={items[index - 1]?.href} prior />
        <span aria-live="polite" className="whitespace-nowrap tabular-nums">
          {index + 1} / {items.length}
        </span>
        <CarouselArrow href={items[index + 1]?.href} />
      </div>
    </nav>
  )
}
