'use client'

import { usePathname } from 'next/navigation'

export type PageTransitionVariant = 'fade' | 'slide'

export function getPageTransitionVariant(pathname: string): PageTransitionVariant {
  const segments = pathname.split('/').filter(Boolean)

  return segments.includes('create') || segments.includes('create-from-template') || segments.includes('modify')
    ? 'slide'
    : 'fade'
}

export default function Template({ children }: Readonly<{ children: React.ReactNode }>) {
  const pathname = usePathname()
  const variant = getPageTransitionVariant(pathname)
  return (
    <div key={pathname} data-page-transition data-page-transition-variant={variant}>
      {children}
    </div>
  )
}
