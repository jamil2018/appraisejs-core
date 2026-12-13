'use client'

import { useRouter } from 'next/navigation'
import { useEffect } from 'react'

export function LegacyHistoryLink({ changesHref }: { changesHref: string }) {
  const { replace } = useRouter()
  useEffect(() => {
    function followHistoryBookmark() {
      const hash = window.location.hash
      if (hash === '#operation-history') {
        replace(changesHref + '&history=recent#operation-history')
      } else if (hash.startsWith('#operation-')) {
        const bookmark = new URLSearchParams({ operation: hash.slice('#operation-'.length) })
        replace(changesHref + '&' + bookmark)
      }
    }
    followHistoryBookmark()
    window.addEventListener('hashchange', followHistoryBookmark)
    return () => window.removeEventListener('hashchange', followHistoryBookmark)
  }, [changesHref, replace])
  return null
}
