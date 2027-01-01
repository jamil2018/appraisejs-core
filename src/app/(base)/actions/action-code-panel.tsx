import { BookOpen, ExternalLink } from 'lucide-react'

import { Button } from '@/components/ui/button'
import type { ActionEditor } from '@/types/action-editor'
import { actionTemplates } from './action-templates'
import { StepDefinitionCodeEditor, type CodeProblem } from './step-definition-code-editor'
import { draftContractSource } from '@/lib/step-definition/action-draft-definition'
import type { ActionDraft } from './use-action-draft'

function codeProblems({ diagnostics, tries }: ActionDraft['checks']): CodeProblem[] {
  const found = diagnostics.flatMap(diagnostic => {
    const match = /^Line (\d+): ([\s\S]*)$/.exec(diagnostic)
    return match ? [{ line: Number(match[1]), message: match[2]! }] : []
  })
  const failed = tries.flatMap(item =>
    item.line && item.error ? [{ line: item.line, message: `${item.name}: ${item.error}` }] : [],
  )
  return [...found, ...failed]
}

/** Buttons for the editors found on this computer. */
export function OpenInEditorButtons({ draft, editors }: { draft: ActionDraft; editors: ActionEditor[] }) {
  if (!draft.ownCode) return null
  return editors
    .filter(editor => editor.id !== draft.editor?.id)
    .map(editor => (
      <Button
        key={editor.id}
        type="button"
        size="sm"
        variant="outline"
        disabled={Boolean(draft.work) || !draft.canSave}
        title={draft.canSave ? undefined : 'Complete the function definition first'}
        onClick={() => void draft.openIn(editor)}
      >
        <ExternalLink aria-hidden="true" /> Open in {editor.name}
      </Button>
    ))
}

function LinkedEditorNotice({ draft, editor }: { draft: ActionDraft; editor: ActionEditor }) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-selection-border bg-selection-surface px-3.5 py-2.5 text-sm text-selection"
    >
      <p className="min-w-0 flex-1 basis-72">
        <strong className="font-semibold">Open in {editor.name}.</strong>{' '}
        {draft.broughtIn
          ? 'Your last save there is shown here. Try it again before you publish.'
          : 'When you save there, your changes show up here.'}
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={Boolean(draft.work)}
        onClick={() => void draft.editHere()}
      >
        Edit here instead
      </Button>
    </div>
  )
}

function Templates({ draft }: { draft: ActionDraft }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-muted-foreground">Start from an example</span>
      {actionTemplates.map(template => (
        <Button
          key={template.label}
          type="button"
          size="sm"
          variant="outline"
          disabled={Boolean(draft.work)}
          onClick={() => draft.startFrom(template)}
        >
          {template.label}
        </Button>
      ))}
    </div>
  )
}

function Problems({ diagnostics }: { diagnostics: string[] }) {
  if (!diagnostics.length) return null
  return (
    <ul role="alert" className="space-y-1 text-sm text-danger">
      {diagnostics.map(diagnostic => (
        <li key={diagnostic} className="whitespace-pre-wrap break-words">
          {diagnostic}
        </li>
      ))}
    </ul>
  )
}

function ImportHelp({ draft }: { draft: ActionDraft }) {
  return (
    <details className="rounded-lg border border-border bg-background/40 px-3 text-xs text-muted-foreground">
      <summary className="app-focus flex cursor-pointer list-none flex-wrap items-center gap-2 py-2.5">
        <BookOpen className="size-4 text-info" aria-hidden="true" />
        <span className="font-medium text-foreground">Allowed imports</span>
        <span>
          {draft.usesPage
            ? draft.playwright
              ? 'Contract types · Playwright expect and types'
              : 'Contract types · Selenium types · Node assertions'
            : 'Contract types only'}
        </span>
        <kbd className="ml-auto rounded border border-border px-1.5 py-0.5">Ctrl + Space</kbd>
        Suggestions
      </summary>
      <div className="space-y-2 border-t border-border py-3 leading-5 [overflow-wrap:anywhere]">
        <p>
          Import types such as <code>ActionHandler</code> from <code>./contract.js</code>. Type <code>input.</code> for
          your parameters, or use your handler’s parameter name.
        </p>
        {draft.usesPage &&
          (draft.playwright ? (
            <p>
              Use the supplied <code>page</code>. For assertions, use{' '}
              <code>{"import { expect } from '@playwright/test'"}</code>. Other Playwright imports must be types.
            </p>
          ) : (
            <p>
              Use the supplied driver. For trials, import assertions from <code>node:assert/strict</code> and types from{' '}
              <code>selenium-webdriver</code>.
            </p>
          ))}
        <p>
          Define helpers in this file. Other project files and arbitrary packages are unavailable. Suggestions can
          include unsupported imports. Choose <strong>Try it</strong> to check your code.
        </p>
      </div>
    </details>
  )
}

export function ActionCodePanel({ draft }: { draft: ActionDraft }) {
  if (!draft.ownCode)
    return (
      <div className="space-y-2.5">
        <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">
          This action has no code of its own, because it reuses something that already exists. To change what it runs,
          open <strong className="font-medium text-foreground">Advanced settings</strong> in Function details.
        </p>
        <Problems diagnostics={draft.checks.diagnostics} />
      </div>
    )
  return (
    <div className="space-y-2.5">
      {draft.editor && <LinkedEditorNotice draft={draft} editor={draft.editor} />}
      {draft.isNew && draft.playwright && <Templates draft={draft} />}
      <ImportHelp draft={draft} />
      <StepDefinitionCodeEditor
        contractSource={draftContractSource(draft.definition)}
        problems={codeProblems(draft.checks)}
        readOnly={Boolean(draft.editor ?? draft.work)}
        value={draft.source}
        onChange={draft.changeSource}
        onSave={() => {
          if (draft.canSave && draft.dirty) void draft.save()
        }}
      />
      <Problems diagnostics={draft.checks.diagnostics} />
    </div>
  )
}
