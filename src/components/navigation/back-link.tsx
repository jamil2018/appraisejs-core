import { ArrowLeft } from 'lucide-react'
import Link from 'next/link'

import { Button } from '@/components/ui/button'

/** The one way back to a parent page: an arrow and its name, above the page title. */
export function BackLink({
  href,
  prefetch,
  children,
}: {
  href: string
  prefetch?: boolean
  children: React.ReactNode
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      nativeButton={false}
      render={<Link href={href} prefetch={prefetch} />}
      className="-ml-2 flex w-fit px-2"
    >
      <ArrowLeft aria-hidden="true" data-icon="inline-start" />
      {children}
    </Button>
  )
}
