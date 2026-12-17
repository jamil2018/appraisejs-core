'use client'

import { useLayoutEffect, useRef } from 'react'

export function useAutoResizeTextarea(value: string, maxHeight = 176) {
  const ref = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    const textarea = ref.current
    if (!textarea) return
    function resize(element: HTMLTextAreaElement) {
      element.style.height = 'auto'
      element.style.height = `${Math.min(element.scrollHeight, maxHeight)}px`
    }
    resize(textarea)
    if (typeof ResizeObserver === 'undefined') return
    let width = textarea.clientWidth
    const observer = new ResizeObserver(() => {
      if (textarea.clientWidth === width) return
      width = textarea.clientWidth
      resize(textarea)
    })
    observer.observe(textarea)
    return () => observer.disconnect()
  }, [value, maxHeight])

  return ref
}
