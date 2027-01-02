'use client'

import type { ComponentProps } from 'react'

// Textareas match :focus-visible even on a mouse click. Keep the keyboard cue
// until a pointer takes over, and reset it when the field loses focus.
export function ComposerTextarea(props: Omit<ComponentProps<'textarea'>, 'onPointerDown' | 'onBlur'>) {
  return (
    <textarea
      {...props}
      onPointerDown={event => {
        event.currentTarget.dataset.pointerFocus = 'true'
      }}
      onBlur={event => {
        delete event.currentTarget.dataset.pointerFocus
      }}
    />
  )
}
