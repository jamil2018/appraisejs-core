'use client'

import { ArrowUpRight, Check } from 'lucide-react'
import Link from 'next/link'
import { createContext, useState, useSyncExternalStore } from 'react'

type LocalChoice = 'later' | 'editor'
export const DeclineChatOffer = createContext<(() => void) | null>(null)

function subscribe(update: () => void) {
  window.addEventListener('storage', update)
  return () => window.removeEventListener('storage', update)
}

// Store only a presentation preference. Destinations always come from Appraise.
export function useChatChoice(projectId: string, messageId: string) {
  const key = 'appraise.chat-choice.v1:' + projectId + ':' + messageId
  const [local, setLocal] = useState<LocalChoice>()
  const saved = useSyncExternalStore(
    subscribe,
    () => {
      try {
        const value = window.localStorage.getItem(key)
        return value === 'later' || value === 'editor' ? value : undefined
      } catch {
        return undefined
      }
    },
    () => undefined,
  )
  function select(choice: LocalChoice) {
    setLocal(choice)
    try {
      window.localStorage.setItem(key, choice)
    } catch {
      /* Keep this view usable when storage is blocked. */
    }
  }
  return { selected: local ?? saved, select }
}

export function ChatChoiceReceipt({
  question,
  primary,
  selected,
  href,
}: {
  question: string
  primary: 'Start journey' | 'Open editor'
  selected: boolean
  href?: string
}) {
  const routed = primary === 'Start journey'
  return (
    <div
      className="mt-4 max-w-prose space-y-2 border-t border-border pt-3 text-sm"
      role="group"
      aria-label="Selected chat action"
    >
      <p className="font-medium [overflow-wrap:anywhere]">{question}</p>
      <div className="flex flex-wrap gap-1.5">
        {[primary, 'Not now'].map((label, index) => {
          const chosen = selected === (index === 0)
          return (
            <button
              key={label}
              type="button"
              disabled
              aria-pressed={chosen}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-medium text-muted-foreground opacity-60 aria-pressed:border-transparent aria-pressed:bg-[rgb(var(--action-rgb))] aria-pressed:text-white aria-pressed:opacity-100"
            >
              {chosen && <Check aria-hidden="true" className="size-3.5" />}
              {label}
            </button>
          )
        })}
      </div>
      {selected && href && (
        <p role="status" className="text-xs text-muted-foreground">
          {routed ? 'This conversation moved to the Journey chat.' : 'The editor opened for this request.'}{' '}
          <Link
            href={href}
            className="app-focus inline-flex items-center gap-0.5 rounded text-selection underline underline-offset-2"
          >
            {routed ? 'Open Journey chat' : 'Return to editor'}
            <ArrowUpRight className="size-3.5" aria-hidden="true" />
          </Link>
        </p>
      )}
    </div>
  )
}
