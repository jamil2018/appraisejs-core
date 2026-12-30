'use client'

import dynamic from 'next/dynamic'
import { useTheme } from 'next-themes'
import { useEffect, useEffectEvent, useState } from 'react'
import type { BeforeMount, OnMount } from '@monaco-editor/react'
import type * as Monaco from 'monaco-editor'

import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

const MonacoEditor = dynamic(
  () =>
    import('@monaco-editor/react').then(({ default: Editor, loader }) => {
      // The installed copy, so the editor works offline.
      loader.config({ paths: { vs: '/api/actions/code-editor' } })
      return Editor
    }),
  { ssr: false },
)
const handlerUri = 'file:///handler.ts'
const contractUri = 'file:///contract.ts'
const markerOwner = 'appraise-server'
const editorLabel = 'Action code'

/** A problem AppraiseJS found when it checked or ran the code. */
export type CodeProblem = { line: number; message: string }

let playwrightTypes: Promise<void> | undefined

/** Gives the editor Playwright's types once, so it suggests and checks calls on the page. */
function loadPlaywrightTypes(monaco: typeof Monaco) {
  playwrightTypes ??= fetch('/api/actions/code-types')
    .then(async response => {
      if (!response.ok) throw new Error('Types are unavailable.')
      const files = (await response.json()) as Record<string, string>
      const { typescriptDefaults } = monaco.typescript
      for (const [file, content] of Object.entries(files))
        typescriptDefaults.addExtraLib(content, `file:///node_modules/${file}`)
      typescriptDefaults.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false })
    })
    .catch(() => {
      // The code can still be written and tried. Only suggestions are missing, so try again next time.
      playwrightTypes = undefined
    })
}

function configureTypeScript(monaco: typeof Monaco) {
  const { typescriptDefaults } = monaco.typescript
  // The same rules as the check on the server.
  typescriptDefaults.setCompilerOptions({
    allowNonTsExtensions: true,
    module: 99,
    moduleResolution: 2,
    noEmit: true,
    noImplicitAny: false,
    skipLibCheck: true,
    strict: true,
    target: monaco.typescript.ScriptTarget.ESNext,
  })
  // Until Playwright's types arrive, an import of them isn't a mistake.
  if (!playwrightTypes) typescriptDefaults.setDiagnosticsOptions({ diagnosticCodesToIgnore: [2307] })
  loadPlaywrightTypes(monaco)
}

function defineThemes(monaco: typeof Monaco) {
  monaco.editor.defineTheme('appraise-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#11151d',
      'editorGutter.background': '#11151d',
      'editorLineNumber.foreground': '#8b93a3',
      'editorLineNumber.activeForeground': '#d5d5d9',
    },
  })
  monaco.editor.defineTheme('appraise-light', {
    base: 'vs',
    inherit: true,
    rules: [],
    colors: { 'editorLineNumber.foreground': '#5f6368' },
  })
}

function updateContractModel(monaco: typeof Monaco, source: string) {
  const uri = monaco.Uri.parse(contractUri)
  const model = monaco.editor.getModel(uri)
  if (model) {
    if (model.getValue() !== source) model.setValue(source)
    return
  }
  monaco.editor.createModel(source, 'typescript', uri)
}

function showProblems(monaco: typeof Monaco, model: Monaco.editor.ITextModel, problems: CodeProblem[]) {
  const markers = problems.map(({ line, message }) => {
    const startLineNumber = Math.min(line, model.getLineCount())
    return {
      startLineNumber,
      endLineNumber: startLineNumber,
      startColumn: model.getLineFirstNonWhitespaceColumn(startLineNumber) || 1,
      endColumn: model.getLineMaxColumn(startLineNumber),
      message,
      severity: monaco.MarkerSeverity.Error,
      source: 'AppraiseJS',
    }
  })
  monaco.editor.setModelMarkers(model, markerOwner, markers)
}

export function StepDefinitionCodeEditor({
  contractSource,
  onChange,
  onSave,
  problems,
  readOnly = false,
  value,
}: {
  contractSource: string
  onChange: (value: string) => void
  /** Runs on Ctrl+S or Cmd+S. */
  onSave: () => void
  problems: CodeProblem[]
  readOnly?: boolean
  value: string
}) {
  const { resolvedTheme } = useTheme()
  const [plainText, setPlainText] = useState(false)
  const [mounted, setMounted] = useState<{ monaco: typeof Monaco; editor: Monaco.editor.IStandaloneCodeEditor }>()
  const save = useEffectEvent(onSave)

  const beforeMount: BeforeMount = monaco => {
    const loaded = monaco as unknown as typeof Monaco
    defineThemes(loaded)
    configureTypeScript(loaded)
    updateContractModel(loaded, contractSource)
  }
  const onMount: OnMount = (editor, monaco) => {
    setMounted({
      editor: editor as unknown as Monaco.editor.IStandaloneCodeEditor,
      monaco: monaco as unknown as typeof Monaco,
    })
  }

  useEffect(() => {
    if (mounted) updateContractModel(mounted.monaco, contractSource)
  }, [contractSource, mounted])

  useEffect(() => {
    const model = mounted?.editor.getModel()
    if (mounted && model) showProblems(mounted.monaco, model, problems)
  }, [mounted, problems])

  useEffect(() => {
    if (!mounted) return
    const { KeyCode, KeyMod } = mounted.monaco
    const action = mounted.editor.addAction({
      id: 'appraise-save',
      label: 'Save draft',
      keybindings: [KeyMod.CtrlCmd | KeyCode.KeyS],
      run: () => save(),
    })
    return () => action.dispose()
  }, [mounted])

  if (plainText)
    return (
      <Textarea
        autoFocus
        aria-label={editorLabel}
        className="h-[26rem] font-mono text-sm"
        readOnly={readOnly}
        spellCheck={false}
        value={value}
        onChange={event => onChange(event.target.value)}
      />
    )
  return (
    <div className="h-[clamp(18rem,calc(100dvh-32rem),44rem)] overflow-hidden rounded-xl border border-border bg-card">
      <MonacoEditor
        loading={
          <div className="space-y-3 p-4 text-center text-sm">
            <p>Loading the code editor…</p>
            <Button type="button" variant="outline" onClick={() => setPlainText(true)}>
              Use plain text editor
            </Button>
          </div>
        }
        beforeMount={beforeMount}
        height="100%"
        language="typescript"
        onChange={nextValue => onChange(nextValue ?? '')}
        onMount={onMount}
        options={{
          ariaLabel: editorLabel,
          automaticLayout: true,
          bracketPairColorization: { enabled: true },
          fixedOverflowWidgets: true,
          folding: true,
          fontSize: 13,
          formatOnPaste: true,
          lineNumbersMinChars: 3,
          minimap: { enabled: false },
          padding: { top: 12, bottom: 12 },
          quickSuggestions: { comments: false, other: true, strings: true },
          readOnly,
          scrollBeyondLastLine: false,
          tabSize: 2,
          wordWrap: 'on',
        }}
        path={handlerUri}
        theme={resolvedTheme === 'light' ? 'appraise-light' : 'appraise-dark'}
        value={value}
      />
    </div>
  )
}
