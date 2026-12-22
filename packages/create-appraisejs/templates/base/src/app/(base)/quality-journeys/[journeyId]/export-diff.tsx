import type { ProjectDiff } from '@/services/coordinator/project-export-diff'

const syntax = {
  hidden: '[content withheld]',
  expected: 'const expected = [value withheld]',
  base: 'const baseUrl = [URL withheld]',
  report: 'const report = [metadata withheld]',
  step: 'await step(…, async () => {',
  title: 'const actual = await page.title()',
  location: 'const actual = await currentUrl()',
  navigate: 'await page.goto(baseUrl, …)',
  finish: '})',
}
export function Counts({ diff }: { diff: ProjectDiff }) {
  return (
    <span className="inline-flex gap-2 font-mono text-xs tabular-nums">
      <span className="text-success" aria-label={diff.added + ' lines added'}>
        +{diff.added}
      </span>
      <span className="text-danger" aria-label={diff.removed + ' lines removed'}>
        −{diff.removed}
      </span>
    </span>
  )
}
export function ExportDiff({ diff }: { diff: ProjectDiff }) {
  const total = diff.added + diff.removed
  if (!total) return <p className="py-2 text-xs">Identical bytes. No write needed.</p>
  return (
    <div className="space-y-2 text-xs">
      <p className="text-muted-foreground">
        Redacted changes · {diff.edits.length} of {total} changed lines shown. Values and custom code withheld.
      </p>
      <div
        role="region"
        tabIndex={0}
        aria-label="Redacted file changes"
        className="app-focus max-h-72 overflow-auto rounded-lg border font-mono leading-6"
      >
        {diff.edits.map(edit => (
          <div
            key={edit.side + edit.line}
            className={'flex gap-2 pr-2 ' + (edit.side === '+' ? 'bg-success-surface' : 'bg-danger-surface')}
          >
            <span className="w-9 shrink-0 select-none border-r pr-2 text-right text-muted-foreground">
              {edit.side === '-' && edit.line}
            </span>
            <span className="w-9 shrink-0 select-none border-r pr-2 text-right text-muted-foreground">
              {edit.side === '+' && edit.line}
            </span>
            <span className={edit.side === '+' ? 'text-success' : 'text-danger'}>{edit.side}</span>
            <code className="min-w-0 [overflow-wrap:anywhere]">{syntax[edit.kind]}</code>
          </div>
        ))}
      </div>
    </div>
  )
}
