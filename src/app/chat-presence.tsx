'use client'

import { useEffect } from 'react'

export function ChatPresence() {
  useEffect(() => {
    let tab = crypto.randomUUID()
    let last = Date.now()
    let hidden = false
    function notify(event: 'open' | 'close' | 'resume') {
      void fetch('/api/conversations/presence', {
        method: 'POST',
        headers: { 'X-Appraise-Tab': tab, 'X-Appraise-Presence': event },
        keepalive: event === 'close',
      }).catch(() => {
        // The next pulse can recover after sleep or a local server restart.
      })
    }
    function pulse() {
      if (hidden) return
      const now = Date.now()
      notify(now - last > 90_000 ? 'resume' : 'open')
      last = now
    }
    function online() {
      if (!hidden) notify('resume')
    }
    function hide() {
      if (!hidden) notify('close')
      hidden = true
    }
    function show() {
      if (hidden) tab = crypto.randomUUID()
      hidden = false
      pulse()
    }
    pulse()
    const timer = window.setInterval(pulse, 20_000)
    window.addEventListener('online', online)
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', show)
    document.addEventListener('visibilitychange', pulse)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', online)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', show)
      document.removeEventListener('visibilitychange', pulse)
      hide()
    }
  }, [])
  return null
}
