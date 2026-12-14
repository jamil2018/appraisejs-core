'use client'

import CodeMirror, { EditorView } from '@uiw/react-codemirror'
import { langs } from '@uiw/codemirror-extensions-langs'
import { githubDark } from '@uiw/codemirror-theme-github'

export function ScenarioGherkinEditor({ value }: { value: string }) {
  return (
    <CodeMirror
      editable={false}
      value={value}
      onChange={() => {}}
      height="200px"
      extensions={[langs.feature(), EditorView.lineWrapping]}
      theme={githubDark}
    />
  )
}
