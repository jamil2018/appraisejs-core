'use client'

import { useRouter } from 'next/navigation'
import { useEffect } from 'react'

const POLL_INTERVAL_MS = 10_000

export function ChatRunActivityRefresh({
  active,
  intervalMs = POLL_INTERVAL_MS,
}: {
  active: boolean
  intervalMs?: number
}) {
  const { refresh } = useRouter()

  useEffect(() => {
    if (!active) return
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    const timer = window.setInterval(refreshWhenVisible, intervalMs)
    document.addEventListener('visibilitychange', refreshWhenVisible)
    window.addEventListener('online', refreshWhenVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
      window.removeEventListener('online', refreshWhenVisible)
    }
  }, [active, intervalMs, refresh])

  return null
}
