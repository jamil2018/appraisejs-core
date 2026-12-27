'use client'

import dynamic from 'next/dynamic'
import { prepareLocalEditor } from './local-step-editor'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useEffect, useRef, useState } from 'react'
import type { BeforeMount, OnMount } from '@monaco-editor/react'
import type * as Monaco from 'monaco-editor'

const MonacoEditor = dynamic(() => import('@monaco-editor/react'), { ssr: false })
const handlerUri = 'file:///handler.ts'
const contractUri = 'file:///contract.ts'
const markerOwner = 'appraise-server'

function configureTypeScript(monaco: typeof Monaco) {
  const defaults = monaco.typescript.typescriptDefaults
  defaults.setCompilerOptions({
    allowNonTsExtensions: true,
    module: 99,
    moduleResolution: 2,
    noEmit: true,
    strict: true,
    target: 99,
  })
  defaults.setDiagnosticsOptions({
    noSemanticValidation: false,
    noSyntaxValidation: false,
  })
  monaco.editor.defineTheme('appraise-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#1d1d20',
      'editorGutter.background': '#1d1d20',
      'editorLineNumber.foreground': '#a6a6b0',
      'editorLineNumber.activeForeground': '#d5d5d9',
    },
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

function serverMarkers(monaco: typeof Monaco, diagnostics: string[]): Monaco.editor.IMarkerData[] {
  return diagnostics.map(message => ({
    endColumn: 1,
    endLineNumber: 1,
    message,
    severity: monaco.MarkerSeverity.Error,
    source: 'Appraise compilation',
    startColumn: 1,
    startLineNumber: 1,
  }))
}

export function StepDefinitionCodeEditor({
  contractSource,
  diagnostics,
  onChange,
  value,
}: {
  contractSource: string
  diagnostics: string[]
  onChange: (value: string) => void
  value: string
}) {
  const [editorMode, setEditorMode] = useState<'loading' | 'monaco' | 'plain'>('loading')
  const monacoRef = useRef<typeof Monaco | null>(null)
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null)

  useEffect(() => {
    let active = true
    void prepareLocalEditor().then(
      () => {
        if (active) setEditorMode(current => (current === 'loading' ? 'monaco' : current))
      },
      () => {
        if (active) setEditorMode(current => (current === 'loading' ? 'plain' : current))
      },
    )
    return () => {
      active = false
    }
  }, [])

  const beforeMount: BeforeMount = monaco => {
    monacoRef.current = monaco
    configureTypeScript(monaco)
    updateContractModel(monaco, contractSource)
  }
  const onMount: OnMount = (editor, monaco) => {
    editorRef.current = editor
    monaco.editor.setModelMarkers(editor.getModel()!, markerOwner, serverMarkers(monaco, diagnostics))
  }

  useEffect(() => {
    if (monacoRef.current) updateContractModel(monacoRef.current, contractSource)
  }, [contractSource])

  useEffect(() => {
    const monaco = monacoRef.current
    const model = editorRef.current?.getModel()
    if (monaco && model) monaco.editor.setModelMarkers(model, markerOwner, serverMarkers(monaco, diagnostics))
  }, [diagnostics])

  if (editorMode === 'plain')
    return (
      <Textarea
        autoFocus
        aria-label="User-owned handler source"
        className="h-96 font-mono text-sm"
        spellCheck={false}
        value={value}
        onChange={event => onChange(event.target.value)}
      />
    )
  if (editorMode === 'loading')
    return (
      <div className="space-y-3 rounded-lg border border-border bg-card p-4 text-center text-sm">
        <p>Waiting for the code editor. You can edit offline in plain text.</p>
        <Button type="button" variant="outline" onClick={() => setEditorMode('plain')}>
          Use plain text editor
        </Button>
      </div>
    )
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex justify-end border-b border-border px-2 py-1">
        <Button type="button" size="sm" variant="ghost" onClick={() => setEditorMode('plain')}>
          Use plain text editor
        </Button>
      </div>
      <MonacoEditor
        loading="Opening code editor…"
        beforeMount={beforeMount}
        height="24rem"
        language="typescript"
        onChange={nextValue => onChange(nextValue ?? '')}
        onMount={onMount}
        options={{
          ariaLabel: 'User-owned handler source',
          automaticLayout: true,
          bracketPairColorization: { enabled: true },
          folding: true,
          fontSize: 13,
          formatOnPaste: true,
          lineNumbersMinChars: 3,
          minimap: { enabled: false },
          padding: { top: 12, bottom: 12 },
          quickSuggestions: { comments: false, other: true, strings: true },
          scrollBeyondLastLine: false,
          tabSize: 2,
          wordWrap: 'on',
        }}
        path={handlerUri}
        theme="appraise-dark"
        value={value}
      />
    </div>
  )
}
