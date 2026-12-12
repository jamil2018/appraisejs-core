'use client'

import { useRouter } from 'next/navigation'
import { useEffect } from 'react'

export function LegacyHistoryLink({ changesHref }: { changesHref: string }) {
  const router = useRouter()
  useEffect(() => {
    function followHistoryBookmark() {
      const hash = window.location.hash
      if (hash === '#operation-history') {
        router.replace(changesHref + '&history=recent#operation-history')
      } else if (hash.startsWith('#operation-')) {
        const bookmark = new URLSearchParams({ operation: hash.slice('#operation-'.length) })
        router.replace(changesHref + '&' + bookmark)
      }
    }
    followHistoryBookmark()
    window.addEventListener('hashchange', followHistoryBookmark)
    return () => window.removeEventListener('hashchange', followHistoryBookmark)
  }, [changesHref, router])
  return null
}
