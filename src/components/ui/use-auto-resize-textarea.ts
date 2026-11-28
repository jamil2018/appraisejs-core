'use client'

import { useLayoutEffect, useRef } from 'react'

export function useAutoResizeTextarea(value: string, maxHeight = 176) {
  const ref = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    const textarea = ref.current
    if (!textarea) return
    textarea.style.height = 'auto'
    textarea.style.height = `${Math.min(textarea.scrollHeight, maxHeight)}px`
  }, [value, maxHeight])

  return ref
}
