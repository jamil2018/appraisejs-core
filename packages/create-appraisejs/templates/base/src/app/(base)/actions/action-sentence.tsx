import { cn } from '@/lib/utils'

const placeholder = /\{([^{}]*)\}/
// Built-in sentences name the value type, not the input. Show the input's own name instead.
const typeNames = new Set(['string', 'int', 'float', 'number', 'boolean', 'word'])

function readableInputName(name: string) {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()
}

/** Shows an action's sentence the way a test reads it, with each input as a named chip. */
export function ActionSentence({
  signature,
  inputNames = [],
  keyword,
  className,
}: {
  signature: string
  inputNames?: string[]
  keyword?: string
  className?: string
}) {
  // Splitting on one capture group alternates plain text and placeholder names.
  const parts = signature.trim().split(new RegExp(placeholder, 'g'))
  return (
    <p className={cn('break-words text-sm leading-7', className)}>
      {keyword && <span className="text-muted-foreground">{keyword} </span>}
      {parts.map((part, index) => {
        if (index % 2 === 0) return part
        const name = typeNames.has(part) ? (inputNames[(index - 1) / 2] ?? part) : part
        return (
          <span
            key={index}
            className="inline-block max-w-full rounded-md bg-selection-surface px-1.5 leading-6 text-selection"
          >
            {readableInputName(name)}
          </span>
        )
      })}
    </p>
  )
}
