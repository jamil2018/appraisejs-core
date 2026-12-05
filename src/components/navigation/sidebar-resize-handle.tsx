'use client'

import { useRef, useState, type PointerEvent } from 'react'
import { cn } from '@/lib/utils'

type SidebarResizeHandleProps = {
  side: 'left' | 'right'
  controls: string
  width: number
  minWidth: number
  maxWidth: number
  onResize: (width: number) => void
  onResizeCommit: (width: number) => void
}

export function SidebarResizeHandle({
  side,
  controls,
  width,
  minWidth,
  maxWidth,
  onResize,
  onResizeCommit,
}: SidebarResizeHandleProps) {
  const drag = useRef<{ pointerId: number; x: number; width: number; lastWidth?: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const direction = side === 'left' ? 1 : -1

  function clampWidth(nextWidth: number) {
    return Math.min(maxWidth, Math.max(minWidth, Math.round(nextWidth)))
  }

  function stopDrag(event: PointerEvent<HTMLDivElement>) {
    const activeDrag = drag.current
    if (activeDrag?.pointerId !== event.pointerId) return
    drag.current = null
    setDragging(false)
    if (activeDrag.lastWidth !== undefined) onResizeCommit(activeDrag.lastWidth)
  }

  return (
    <div
      aria-controls={controls}
      aria-label={`Resize ${side} sidebar`}
      aria-orientation="vertical"
      aria-valuemax={maxWidth}
      aria-valuemin={minWidth}
      aria-valuenow={width}
      aria-valuetext={`${width} pixels`}
      className={cn(
        'absolute inset-y-0 z-10 w-2 cursor-col-resize touch-none outline-none after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2',
        side === 'left'
          ? '-right-1 hover:after:bg-muted-foreground/30 focus-visible:after:bg-muted-foreground/75 data-[dragging=true]:after:bg-muted-foreground/55'
          : '-left-1 hover:after:bg-primary focus-visible:after:bg-primary data-[dragging=true]:after:bg-primary',
      )}
      data-dragging={dragging}
      onKeyDown={event => {
        switch (event.key) {
          case 'ArrowLeft':
          case 'ArrowRight':
            onResizeCommit(clampWidth(width + (event.key === 'ArrowRight' ? 16 : -16) * direction))
            break
          case 'Home':
            onResizeCommit(minWidth)
            break
          case 'End':
            onResizeCommit(maxWidth)
            break
          default:
            return
        }
        event.preventDefault()
      }}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return
        event.preventDefault()
        event.currentTarget.focus({ preventScroll: true })
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { pointerId: event.pointerId, x: event.clientX, width }
        setDragging(true)
      }}
      onPointerMove={event => {
        const start = drag.current
        if (start?.pointerId !== event.pointerId) return
        const nextWidth = clampWidth(start.width + (event.clientX - start.x) * direction)
        if (nextWidth === (start.lastWidth ?? start.width)) return
        start.lastWidth = nextWidth
        onResize(nextWidth)
      }}
      onPointerUp={stopDrag}
      onPointerCancel={stopDrag}
      onLostPointerCapture={stopDrag}
      role="separator"
      tabIndex={0}
    >
      {dragging && <div aria-hidden="true" className="fixed inset-0 cursor-col-resize select-none" />}
    </div>
  )
}
