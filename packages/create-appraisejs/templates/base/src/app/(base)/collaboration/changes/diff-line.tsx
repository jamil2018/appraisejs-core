import type { ReactNode } from 'react'

type DiffMark = '+' | '-' | ' '
const markStyle = {
  '+': 'bg-success-surface/50 text-success',
  '-': 'bg-danger-surface/40 text-danger',
  ' ': 'text-muted-foreground',
} satisfies Record<DiffMark, string>

export const diffGutter =
  'sticky left-0 z-[1] min-h-7 w-[var(--diff-gutter)] shrink-0 border-r bg-card border-border/50 px-1.5 py-1 text-right font-mono text-[11px] tabular-nums text-muted-foreground'

export const diffGutterButton =
  diffGutter + ' app-focus cursor-pointer hover:bg-muted hover:text-foreground focus-visible:z-10'

export function diffRow(mark: DiffMark) {
  return 'flex min-w-full items-stretch leading-5 ' + markStyle[mark]
}

export function DiffScroll({ children, label, compact }: { children: ReactNode; label: string; compact?: boolean }) {
  return (
    <div
      data-diff-scroll=""
      role="group"
      aria-label={label}
      tabIndex={0}
      className={
        'app-focus min-w-0 max-w-full overflow-auto font-mono text-xs [--diff-gutter:4.25rem] focus-visible:[outline-offset:-2px] ' +
        (compact ? 'max-h-72' : 'max-h-[65vh]')
      }
    >
      {children}
    </div>
  )
}

const jsPath = /\.(?:[cm]?[jt]s|[jt]sx)$/i
const jsToken =
  /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\/\/.*$|\b(?:const|let|var|await|async|return|if|else|try|catch|throw|function|import|from|export|new|true|false|null|undefined|require)\b/g

function syntax(text: string, path: string) {
  // Preserve the supplied line exactly. Unknown formats and unusually long lines use plain text.
  if (!jsPath.test(path) || text.length > 2000) return text
  const parts: ReactNode[] = []
  let offset = 0
  for (const match of text.matchAll(jsToken)) {
    const start = match.index
    const token = match[0]
    parts.push(text.slice(offset, start))
    const first = token[0]
    const tone =
      first === '/'
        ? 'text-muted-foreground'
        : first === '"' || first === "'" || first === '`'
          ? 'text-sky-800 dark:text-sky-300'
          : 'text-violet-800 dark:text-violet-300'
    parts.push(
      <span key={start} className={tone}>
        {token}
      </span>,
    )
    offset = start + token.length
  }
  parts.push(text.slice(offset))
  return parts
}

export function DiffCode({ mark, path, text, index }: { mark: DiffMark; path: string; text: string; index?: number }) {
  return (
    <>
      <span
        data-diff-marker={mark}
        className="sticky left-[var(--diff-gutter)] z-[1] w-5 shrink-0 select-none bg-card py-1 text-center"
      >
        {mark !== ' ' && (
          <>
            <span aria-hidden="true">{mark}</span>
            <span className="sr-only">{mark === '+' ? 'Added' : 'Removed'}</span>
          </>
        )}
      </span>
      <code data-code-index={index} className="whitespace-pre py-1 pr-3 text-foreground">
        {syntax(text, path)}
      </code>
    </>
  )
}

export function DiffReplacement({
  path,
  line,
  before,
  after,
}: {
  path: string
  line: number
  before: string
  after: string
}) {
  return (
    <div className="min-w-0 overflow-hidden rounded-md border">
      <DiffScroll label={'Replacement at line ' + line} compact>
        <ol className="grid w-max min-w-full">
          <li className={diffRow('-')}>
            <span className={diffGutter}>{line}</span>
            <DiffCode path={path} mark="-" text={before} />
          </li>
          <li className={diffRow('+')}>
            <span className={diffGutter}>{line}</span>
            <DiffCode path={path} mark="+" text={after} />
          </li>
        </ol>
      </DiffScroll>
    </div>
  )
}
